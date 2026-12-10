package controller

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/go-logr/logr"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	keyvaultv1alpha1 "github.com/wso2/keyvault-operator/api/v1alpha1"
	"github.com/wso2/keyvault-operator/internal/controller/openbao"
)

const (
	testBackendNS   = "dc-tenant-test"
	testBackendName = "kvb-test"
	testRootToken   = "s.root"
)

// fakeTokenAPI is the slice of OpenBao's token API that ensureDCAPIToken
// uses, served behind the kube pod-proxy path for pod-0.
type fakeTokenAPI struct {
	t *testing.T

	mu           sync.Mutex
	ttl          map[string]int64 // live tokens → seconds left
	lookupStatus int              // non-zero: lookups fail with this status
	minted       int
	calls        []string
	createPeriod string
}

func (f *fakeTokenAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()

	prefix := fmt.Sprintf("/api/v1/namespaces/%s/pods/%s-0:%d/proxy", testBackendNS, testBackendName, openbaoAPIPort)
	path := strings.TrimPrefix(r.URL.Path, prefix)
	f.calls = append(f.calls, path)
	if got := r.Header.Get("X-Vault-Token"); got != testRootToken {
		f.t.Errorf("%s called with token %q, want the root token", path, got)
	}
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	token, _ := body["token"].(string)

	reply := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	switch path {
	case "/v1/sys/policies/acl/" + dcAPIPolicyName:
		w.WriteHeader(http.StatusNoContent)
	case "/v1/auth/token/lookup":
		if f.lookupStatus != 0 {
			reply(f.lookupStatus, map[string]any{"errors": []string{"internal error"}})
			return
		}
		ttl, ok := f.ttl[token]
		if !ok {
			reply(http.StatusForbidden, map[string]any{"errors": []string{"bad token"}})
			return
		}
		reply(http.StatusOK, map[string]any{"data": map[string]any{"ttl": ttl}})
	case "/v1/auth/token/renew":
		if _, ok := f.ttl[token]; !ok {
			reply(http.StatusBadRequest, map[string]any{"errors": []string{"token not found"}})
			return
		}
		f.ttl[token] = int64(dcAPITokenPeriod.Seconds())
		reply(http.StatusOK, map[string]any{"auth": map[string]any{"client_token": token}})
	case "/v1/auth/token/create":
		f.minted++
		f.createPeriod, _ = body["period"].(string)
		tok := fmt.Sprintf("s.minted-%d", f.minted)
		f.ttl[tok] = int64(dcAPITokenPeriod.Seconds())
		reply(http.StatusOK, map[string]any{"auth": map[string]any{"client_token": tok}})
	default:
		f.t.Errorf("unexpected OpenBao call %s %s", r.Method, path)
		http.NotFound(w, r)
	}
}

func (f *fakeTokenAPI) called(path string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Contains(f.calls, path)
}

func dcAPITokenSecret(token string) *corev1.Secret {
	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Namespace: testBackendNS, Name: openbao.DCAPITokenSecretName(testBackendName)},
		Data:       map[string][]byte{openbao.SecretKeyDCAPIToken: []byte(token)},
	}
}

func TestEnsureDCAPIToken(t *testing.T) {
	const day = int64(24 * 60 * 60)

	tests := []struct {
		name         string
		secret       *corev1.Secret   // stored Secret; nil = none
		live         map[string]int64 // tokens OpenBao knows, with seconds left
		lookupStatus int
		wantErr      bool
		wantRenew    bool
		wantMint     bool
		wantToken    string // token in the Secret afterwards
	}{
		{
			name:      "no secret yet: mints and stores a token",
			wantMint:  true,
			wantToken: "s.minted-1",
		},
		{
			name:      "plenty of time left: leaves the token alone",
			secret:    dcAPITokenSecret("s.live"),
			live:      map[string]int64{"s.live": 25 * day},
			wantToken: "s.live",
		},
		{
			name:      "under half the period left: renews in place",
			secret:    dcAPITokenSecret("s.live"),
			live:      map[string]int64{"s.live": 10 * day},
			wantRenew: true,
			wantToken: "s.live",
		},
		{
			name:      "token expired: mints a new one and overwrites the secret",
			secret:    dcAPITokenSecret("s.expired"),
			wantMint:  true,
			wantToken: "s.minted-1",
		},
		{
			name:      "secret without a token: mints and fills it",
			secret:    dcAPITokenSecret(""),
			wantMint:  true,
			wantToken: "s.minted-1",
		},
		{
			name:         "lookup fails for another reason: errors and keeps the token",
			secret:       dcAPITokenSecret("s.live"),
			live:         map[string]int64{"s.live": 25 * day},
			lookupStatus: http.StatusInternalServerError,
			wantErr:      true,
			wantToken:    "s.live",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			bao := &fakeTokenAPI{t: t, ttl: map[string]int64{}, lookupStatus: tt.lookupStatus}
			maps.Copy(bao.ttl, tt.live)
			srv := httptest.NewServer(bao)
			defer srv.Close()

			s := runtime.NewScheme()
			if err := clientgoscheme.AddToScheme(s); err != nil {
				t.Fatal(err)
			}
			if err := keyvaultv1alpha1.AddToScheme(s); err != nil {
				t.Fatal(err)
			}
			builder := fake.NewClientBuilder().WithScheme(s)
			if tt.secret != nil {
				builder = builder.WithObjects(tt.secret)
			}
			k8s := builder.Build()

			cfg := &rest.Config{Host: srv.URL}
			r := &KeyVaultBackendReconciler{Client: k8s, Scheme: s, RESTConfig: cfg}
			cr := &keyvaultv1alpha1.KeyVaultBackend{
				ObjectMeta: metav1.ObjectMeta{Namespace: testBackendNS, Name: testBackendName, UID: "uid-1"},
			}
			cli, err := openbao.NewClient(cfg, testBackendNS, testBackendName+"-0", openbaoAPIPort)
			if err != nil {
				t.Fatal(err)
			}
			cli.SetToken(testRootToken)

			ctx := logf.IntoContext(context.Background(), logr.Discard())
			err = r.ensureDCAPIToken(ctx, cr, cli)
			if (err != nil) != tt.wantErr {
				t.Fatalf("ensureDCAPIToken err = %v, wantErr %v", err, tt.wantErr)
			}

			if got := bao.called("/v1/auth/token/renew"); got != tt.wantRenew {
				t.Errorf("renewed = %v, want %v", got, tt.wantRenew)
			}
			if got := bao.called("/v1/auth/token/create"); got != tt.wantMint {
				t.Errorf("minted = %v, want %v", got, tt.wantMint)
			}
			if tt.wantMint && bao.createPeriod != "2592000s" {
				t.Errorf("minted with period %q, want 2592000s (720h)", bao.createPeriod)
			}

			var sec corev1.Secret
			key := client.ObjectKey{Namespace: testBackendNS, Name: openbao.DCAPITokenSecretName(testBackendName)}
			if err := k8s.Get(ctx, key, &sec); err != nil {
				t.Fatalf("get token secret: %v", err)
			}
			if got := string(sec.Data[openbao.SecretKeyDCAPIToken]); got != tt.wantToken {
				t.Errorf("stored token = %q, want %q", got, tt.wantToken)
			}
		})
	}
}
