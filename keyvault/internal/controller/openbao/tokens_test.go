package openbao

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/rest"
)

// newTestClient returns a Client whose pod-proxy requests reach handler,
// with the pod-proxy prefix stripped so handler sees /v1/... paths.
func newTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	const prefix = "/api/v1/namespaces/ns/pods/pod-0:8200/proxy"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, prefix) {
			t.Errorf("request outside the pod proxy: %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		r.URL.Path = strings.TrimPrefix(r.URL.Path, prefix)
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	c, err := NewClient(&rest.Config{Host: srv.URL}, "ns", "pod-0", 8200)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	c.SetToken("root")
	return c
}

func writeJSON(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

func TestLookupToken(t *testing.T) {
	tests := []struct {
		name     string
		status   int
		body     string
		wantTTL  int64
		wantGone bool
		wantErr  bool
	}{
		{name: "valid token", status: 200, body: `{"data":{"ttl":3600,"period":2592000}}`, wantTTL: 3600},
		{name: "expired or revoked token", status: 403, body: `{"errors":["bad token"]}`, wantGone: true, wantErr: true},
		{name: "caller not allowed", status: 403, body: `{"errors":["permission denied"]}`, wantErr: true},
		{name: "server error", status: 500, body: `{"errors":["internal error"]}`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != "/v1/auth/token/lookup" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
				}
				writeJSON(w, tt.status, tt.body)
			})
			info, err := c.LookupToken(context.Background(), "s.some-token")
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if got := errors.Is(err, ErrTokenNotFound); got != tt.wantGone {
				t.Fatalf("errors.Is(err, ErrTokenNotFound) = %v, want %v (err: %v)", got, tt.wantGone, err)
			}
			if err == nil && info.TTL != tt.wantTTL {
				t.Fatalf("TTL = %d, want %d", info.TTL, tt.wantTTL)
			}
		})
	}
}

func TestRenewTokenSendsToken(t *testing.T) {
	var gotBody string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		writeJSON(w, 200, `{"auth":{"client_token":"s.renewed"}}`)
	})
	if err := c.RenewToken(context.Background(), "s.renew-me"); err != nil {
		t.Fatalf("RenewToken: %v", err)
	}
	if !strings.Contains(gotBody, `"token":"s.renew-me"`) {
		t.Fatalf("renew body = %s, want the token to renew", gotBody)
	}
}

// A response that fails to decode must not end up, secrets and all, in the
// error: those errors reach logs and the CR status.
func TestDecodeErrorOmitsResponseBody(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, `{"root_token":"s.top-secret","keys":"not-a-list"}`)
	})
	_, err := c.Init(context.Background(), 5, 3)
	if err == nil {
		t.Fatal("Init succeeded on a malformed response")
	}
	if strings.Contains(err.Error(), "s.top-secret") {
		t.Fatalf("error leaks the response body: %v", err)
	}
}
