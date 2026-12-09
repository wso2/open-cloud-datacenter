package client

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/spf13/viper"

	dcconfig "github.com/wso2/dcctl/internal/config"
	"github.com/wso2/dcctl/internal/testapi"
)

// apiRecorder is a fake dc-api that records the Authorization header of each
// request.
type apiRecorder struct {
	mu   sync.Mutex
	auth []string
}

func (a *apiRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	a.auth = append(a.auth, r.Header.Get("Authorization"))
	a.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (a *apiRecorder) last() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.auth[len(a.auth)-1]
}

// loggedIn points dcctl at a fake dc-api and identity provider, and stores
// credentials whose access token expires at expiry.
func loggedIn(t *testing.T, expiry time.Time) (*apiRecorder, *testapi.IdP, *dcconfig.Credentials) {
	t.Helper()
	api := &apiRecorder{}
	testapi.Serve(t, api)
	idp := testapi.ServeIdP(t, "refresh-0")
	creds := &dcconfig.Credentials{AccessToken: "access-0", RefreshToken: "refresh-0", TokenType: "Bearer", Expiry: expiry}
	if err := dcconfig.SaveCredentials(creds); err != nil {
		t.Fatalf("save credentials: %v", err)
	}
	return api, idp, creds
}

func TestClient_SendsRenewedTokenWhenStoredOneExpired(t *testing.T) {
	api, idp, creds := loggedIn(t, time.Now().Add(-time.Minute))
	c := New(creds)
	ctx := context.Background()

	if _, err := c.Typed.ListTenantsWithResponse(ctx); err != nil {
		t.Fatalf("typed call: %v", err)
	}
	if got := api.last(); got != "Bearer access-1" {
		t.Fatalf("typed call sent %q, want the renewed token", got)
	}
	if _, _, err := c.doJSON(ctx, http.MethodGet, viper.GetString("dcapi_url")+"/v1/clusters", nil); err != nil {
		t.Fatalf("doJSON: %v", err)
	}
	if got := api.last(); got != "Bearer access-1" {
		t.Fatalf("doJSON sent %q, want the renewed token", got)
	}
	if idp.Renewals() != 1 {
		t.Fatalf("renewals = %d, want 1", idp.Renewals())
	}
}

// A command that waits (cluster create --wait polls for up to 20 minutes)
// keeps one client; when the access token expires mid-wait, the next request
// must carry a renewed one.
func TestClient_RenewsWhenTokenExpiresMidCommand(t *testing.T) {
	// Renewal starts a minute before expiry, so this token is fresh for 1s.
	api, idp, creds := loggedIn(t, time.Now().Add(time.Minute+time.Second))
	c := New(creds)
	ctx := context.Background()

	if _, err := c.Typed.ListTenantsWithResponse(ctx); err != nil {
		t.Fatalf("first call: %v", err)
	}
	if got := api.last(); got != "Bearer access-0" {
		t.Fatalf("first call sent %q, want the stored token", got)
	}
	time.Sleep(1200 * time.Millisecond)
	if _, err := c.Typed.ListTenantsWithResponse(ctx); err != nil {
		t.Fatalf("second call: %v", err)
	}
	if got := api.last(); got != "Bearer access-1" || idp.Renewals() != 1 {
		t.Fatalf("second call sent %q after %d renewals, want access-1 after 1", got, idp.Renewals())
	}
}
