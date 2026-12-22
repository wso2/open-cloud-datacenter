package controller

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-logr/logr"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	keyvaultv1alpha1 "github.com/wso2/keyvault-operator/api/v1alpha1"
	"github.com/wso2/keyvault-operator/internal/controller/openbao"
)

const sweepMount = "tenants/t1/v1"

// fakeKV serves the KV-v2 metadata endpoints the sweep uses, behind the
// kube pod-proxy path for pod-0.
type fakeKV struct {
	t *testing.T

	mu        sync.Mutex
	secrets   map[string]openbao.KVMetadata // full key → metadata
	failRead  map[string]bool               // keys whose metadata read fails
	lists     int
	purged    []string
	undeleted map[string][]int
}

func newFakeKV(t *testing.T, secrets map[string]openbao.KVMetadata) *fakeKV {
	return &fakeKV{t: t, secrets: secrets, failRead: map[string]bool{}, undeleted: map[string][]int{}}
}

func (f *fakeKV) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()

	path := strings.TrimPrefix(r.URL.Path, "/api/v1/namespaces/ns/pods/pod-0:8200/proxy/v1/"+sweepMount+"/")
	reply := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	switch {
	case r.Method == http.MethodGet && strings.HasPrefix(path, "metadata") && r.URL.Query().Get("list") == "true":
		f.lists++
		prefix := strings.TrimPrefix(strings.TrimPrefix(path, "metadata"), "/")
		if prefix != "" && !strings.HasSuffix(prefix, "/") {
			prefix += "/"
		}
		var keys []string
		for k := range f.secrets {
			child, ok := strings.CutPrefix(k, prefix)
			if !ok {
				continue
			}
			if i := strings.Index(child, "/"); i >= 0 {
				child = child[:i+1]
			}
			if !slices.Contains(keys, child) {
				keys = append(keys, child)
			}
		}
		if len(keys) == 0 {
			reply(http.StatusNotFound, map[string]any{"errors": []string{}})
			return
		}
		slices.Sort(keys)
		reply(http.StatusOK, map[string]any{"data": map[string]any{"keys": keys}})
	case r.Method == http.MethodGet && strings.HasPrefix(path, "metadata/"):
		key := strings.TrimPrefix(path, "metadata/")
		if f.failRead[key] {
			reply(http.StatusInternalServerError, map[string]any{"errors": []string{"internal error"}})
			return
		}
		md, ok := f.secrets[key]
		if !ok {
			reply(http.StatusNotFound, map[string]any{"errors": []string{}})
			return
		}
		reply(http.StatusOK, map[string]any{"data": md})
	case r.Method == http.MethodPost && strings.HasPrefix(path, "undelete/"):
		key := strings.TrimPrefix(path, "undelete/")
		var body struct {
			Versions []int `json:"versions"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.undeleted[key] = body.Versions
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodDelete && strings.HasPrefix(path, "metadata/"):
		key := strings.TrimPrefix(path, "metadata/")
		f.purged = append(f.purged, key)
		delete(f.secrets, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		f.t.Errorf("unexpected OpenBao call %s %s", r.Method, r.URL.String())
		http.NotFound(w, r)
	}
}

func (f *fakeKV) client(t *testing.T) *openbao.Client {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	cli, err := openbao.NewClient(&rest.Config{Host: srv.URL}, "ns", "pod-0", openbaoAPIPort)
	if err != nil {
		t.Fatal(err)
	}
	cli.SetToken("s.root")
	return cli
}

// md builds metadata whose current version is the highest one given.
// Each version is "" (live), an RFC 3339 deletion time, or "destroyed".
func md(versions ...string) openbao.KVMetadata {
	m := openbao.KVMetadata{CurrentVersion: len(versions), Versions: map[string]openbao.KVVersion{}}
	for i, v := range versions {
		var kv openbao.KVVersion
		switch v {
		case "":
		case "destroyed":
			kv.Destroyed = true
		default:
			kv.DeletionTime = v
		}
		m.Versions[fmt.Sprint(i+1)] = kv
	}
	return m
}

func TestSweepDeletedSecrets(t *testing.T) {
	now := time.Date(2026, 12, 14, 0, 0, 0, 0, time.UTC)
	const (
		longAgo  = "2026-11-01T00:00:00Z" // more than 30 days before now
		recently = "2026-12-10T00:00:00Z" // within 30 days
		future   = "2027-01-05T00:00:00Z" // scheduled by the old expiry setting
	)
	kv := newFakeKV(t, map[string]openbao.KVMetadata{
		"live":               md("", ""),
		"deleted-long-ago":   md("", "", longAgo),
		"deleted-recently":   md(recently),
		"scheduled":          md(future, future, "destroyed"),
		"app/nested-old":     md(longAgo),
		"app/deeper/live":    md(""),
		"latest-destroyed":   md("", "destroyed"),
		"older-deleted-only": md(longAgo, ""),
	})

	res, err := sweepDeletedSecrets(context.Background(), kv.client(t), sweepMount, 30*24*time.Hour, now)
	if err != nil {
		t.Fatalf("sweep: %v", err)
	}

	slices.Sort(kv.purged)
	if want := []string{"app/nested-old", "deleted-long-ago"}; !slices.Equal(kv.purged, want) {
		t.Errorf("purged %v, want %v", kv.purged, want)
	}
	if got := kv.undeleted["scheduled"]; !slices.Equal(got, []int{1, 2}) {
		t.Errorf("undeleted versions of scheduled = %v, want [1 2]", got)
	}
	if len(kv.undeleted) != 1 {
		t.Errorf("undeleted %v, want only the scheduled secret", kv.undeleted)
	}
	if res.Purged != 2 || res.Unscheduled != 1 {
		t.Errorf("result = %+v, want 2 purged, 1 unscheduled", res)
	}
}

func TestSweepContinuesPastFailures(t *testing.T) {
	now := time.Date(2026, 12, 14, 0, 0, 0, 0, time.UTC)
	kv := newFakeKV(t, map[string]openbao.KVMetadata{
		"a-broken": md(""),
		"b-old":    md("2026-10-01T00:00:00Z"),
	})
	kv.failRead["a-broken"] = true

	res, err := sweepDeletedSecrets(context.Background(), kv.client(t), sweepMount, 30*24*time.Hour, now)
	if err == nil {
		t.Fatal("sweep reported no error for a failed metadata read")
	}
	if res.Purged != 1 || !slices.Equal(kv.purged, []string{"b-old"}) {
		t.Errorf("purged %v (result %+v), want b-old despite the earlier failure", kv.purged, res)
	}
}

func TestSweepEmptyMount(t *testing.T) {
	kv := newFakeKV(t, map[string]openbao.KVMetadata{})
	res, err := sweepDeletedSecrets(context.Background(), kv.client(t), sweepMount, 30*24*time.Hour, time.Now())
	if err != nil || res != (sweepResult{}) {
		t.Fatalf("empty mount: result %+v, err %v", res, err)
	}
}

func TestMaybeSweepRunsAtMostHourly(t *testing.T) {
	kv := newFakeKV(t, map[string]openbao.KVMetadata{"live": md("")})
	cli := kv.client(t)
	r := &KeyVaultInstanceReconciler{}
	cr := &keyvaultv1alpha1.KeyVaultInstance{ObjectMeta: metav1.ObjectMeta{UID: "uid-1"}}
	ctx := logf.IntoContext(context.Background(), logr.Discard())

	r.maybeSweep(ctx, cr, cli, sweepMount, 30)
	r.maybeSweep(ctx, cr, cli, sweepMount, 30)
	if kv.lists != 1 {
		t.Fatalf("swept %d times in a row, want 1", kv.lists)
	}

	// Pretend the last sweep was over an hour ago.
	r.lastSweep.Store(cr.UID, time.Now().Add(-sweepInterval-time.Minute))
	r.maybeSweep(ctx, cr, cli, sweepMount, 30)
	if kv.lists != 2 {
		t.Fatalf("swept %d times after the interval, want 2", kv.lists)
	}
}

func TestMaybeSweepRetriesAfterFailure(t *testing.T) {
	kv := newFakeKV(t, map[string]openbao.KVMetadata{"x": md("")})
	kv.failRead["x"] = true
	cli := kv.client(t)
	r := &KeyVaultInstanceReconciler{}
	cr := &keyvaultv1alpha1.KeyVaultInstance{ObjectMeta: metav1.ObjectMeta{UID: "uid-2"}}
	ctx := logf.IntoContext(context.Background(), logr.Discard())

	r.maybeSweep(ctx, cr, cli, sweepMount, 30)
	r.maybeSweep(ctx, cr, cli, sweepMount, 30)
	if kv.lists != 2 {
		t.Fatalf("swept %d times, want a retry after the failed sweep", kv.lists)
	}
}
