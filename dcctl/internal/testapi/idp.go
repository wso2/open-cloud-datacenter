package testapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/spf13/viper"
)

// IdP is a fake OIDC provider that serves discovery and the refresh_token
// grant. Like a provider that rotates refresh tokens, it accepts each
// refresh token once and returns a new one with every access token.
type IdP struct {
	URL      string
	ClientID string

	// BeforeIssue, if set, runs when a valid refresh request arrives and
	// before the new tokens are issued, so a test can hold a renewal open.
	BeforeIssue func()

	// ExpiresIn is the lifetime, in seconds, of the access tokens it
	// issues; 0 means an hour.
	ExpiresIn int

	mu       sync.Mutex
	usable   map[string]bool
	renewals int
}

// ServeIdP starts a fake provider that accepts refreshToken, and points
// dcctl's oidc_issuer and client_id at it for the duration of the test.
func ServeIdP(t *testing.T, refreshToken string) *IdP {
	t.Helper()
	idp := &IdP{ClientID: "dcctl-test", usable: map[string]bool{refreshToken: true}}
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	idp.URL = srv.URL

	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"issuer":                 srv.URL,
			"authorization_endpoint": srv.URL + "/authorize",
			"token_endpoint":         srv.URL + "/token",
			"jwks_uri":               srv.URL + "/jwks",
		})
	})
	mux.HandleFunc("/token", idp.token)

	for key, val := range map[string]string{"oidc_issuer": idp.URL, "client_id": idp.ClientID} {
		prev := viper.GetString(key)
		viper.Set(key, val)
		t.Cleanup(func() { viper.Set(key, prev) })
	}
	return idp
}

// RevokeAll makes every refresh token issued so far unusable, as when a
// session ends at the provider.
func (p *IdP) RevokeAll() {
	p.mu.Lock()
	defer p.mu.Unlock()
	clear(p.usable)
}

// Renewals is how many refresh tokens the provider has accepted.
func (p *IdP) Renewals() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.renewals
}

func (p *IdP) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request"})
		return
	}
	if r.PostForm.Get("grant_type") != "refresh_token" || r.PostForm.Get("client_id") != p.ClientID {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_client"})
		return
	}
	if p.BeforeIssue != nil {
		p.BeforeIssue()
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	rt := r.PostForm.Get("refresh_token")
	if !p.usable[rt] {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	delete(p.usable, rt)
	p.renewals++
	next := fmt.Sprintf("refresh-%d", p.renewals)
	p.usable[next] = true
	expiresIn := p.ExpiresIn
	if expiresIn == 0 {
		expiresIn = 3600
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  fmt.Sprintf("access-%d", p.renewals),
		"token_type":    "Bearer",
		"expires_in":    expiresIn,
		"refresh_token": next,
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v) //nolint:errcheck
}
