package openbao

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/rest"
)

func newKVTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	const prefix = "/api/v1/namespaces/ns/pods/pod-0:8200/proxy"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.URL.Path = strings.TrimPrefix(r.URL.Path, prefix)
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	c, err := NewClient(&rest.Config{Host: srv.URL}, "ns", "pod-0", 8200)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	return c
}

// The mount must never be configured to expire versions on a timer.
func TestConfigureKVv2TurnsOffVersionExpiry(t *testing.T) {
	var got map[string]any
	c := newKVTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/tenants/t/v/config" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusNoContent)
	})
	if err := c.ConfigureKVv2(context.Background(), "tenants/t/v"); err != nil {
		t.Fatalf("ConfigureKVv2: %v", err)
	}
	if got["delete_version_after"] != "0s" {
		t.Fatalf("delete_version_after = %v, want \"0s\"", got["delete_version_after"])
	}
}

// list=true must arrive as a query parameter, not as part of the path.
func TestListKVKeysSendsListQuery(t *testing.T) {
	c := newKVTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/tenants/t/v/metadata/app/" || r.URL.Query().Get("list") != "true" {
			t.Errorf("got path %q query %q, want metadata/app/ with list=true", r.URL.Path, r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"keys":["a","b/"]}}`))
	})
	keys, err := c.ListKVKeys(context.Background(), "tenants/t/v", "app/")
	if err != nil {
		t.Fatalf("ListKVKeys: %v", err)
	}
	if strings.Join(keys, ",") != "a,b/" {
		t.Fatalf("keys = %v", keys)
	}
}

func TestListKVKeysEmptyMount(t *testing.T) {
	c := newKVTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"errors":[]}`))
	})
	keys, err := c.ListKVKeys(context.Background(), "tenants/t/v", "")
	if err != nil || keys != nil {
		t.Fatalf("empty mount: keys %v, err %v", keys, err)
	}
}
