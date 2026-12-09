package client

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/spf13/viper"
	"golang.org/x/oauth2"

	"github.com/wso2/dcctl/internal/auth"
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
	creds := &dcconfig.Credentials{AccessToken: "access-0", RefreshToken: "refresh-0", TokenType: "Bearer", Expiry: expiry, Sub: "user-1"}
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

// countingTokens hands out a different token on every call.
type countingTokens struct {
	mu sync.Mutex
	n  int
}

func (c *countingTokens) Token() (*oauth2.Token, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n++
	return &oauth2.Token{AccessToken: fmt.Sprintf("token-%d", c.n)}, nil
}

type failingTokens struct{ err error }

func (f failingTokens) Token() (*oauth2.Token, error) { return nil, f.err }

// A command keeps one client for its whole run (cluster create --wait polls
// for up to 20 minutes), so every request must ask the token source again
// rather than reuse the token it started with.
func TestClient_AsksForATokenOnEveryRequest(t *testing.T) {
	api := &apiRecorder{}
	testapi.Serve(t, api)
	c := newClient(&countingTokens{})
	ctx := context.Background()

	for _, want := range []string{"Bearer token-1", "Bearer token-2"} {
		if _, err := c.Typed.ListTenantsWithResponse(ctx); err != nil {
			t.Fatalf("typed call: %v", err)
		}
		if got := api.last(); got != want {
			t.Fatalf("sent %q, want %q", got, want)
		}
	}
	if _, _, err := c.doJSON(ctx, http.MethodGet, viper.GetString("dcapi_url")+"/v1/clusters", nil); err != nil {
		t.Fatalf("doJSON: %v", err)
	}
	if got := api.last(); got != "Bearer token-3" {
		t.Fatalf("doJSON sent %q, want token-3", got)
	}
}

func TestClient_ExpiredSessionStopsTheRequest(t *testing.T) {
	api := &apiRecorder{}
	testapi.Serve(t, api)
	c := newClient(failingTokens{auth.ErrSessionExpired})

	_, err := c.Typed.ListTenantsWithResponse(context.Background())
	if !errors.Is(err, auth.ErrSessionExpired) {
		t.Fatalf("err = %v, want ErrSessionExpired", err)
	}
	if len(api.auth) != 0 {
		t.Fatalf("a request reached dc-api without a valid token")
	}
}
