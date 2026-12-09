package auth

import (
	"errors"
	"sync"
	"testing"
	"time"

	dcconfig "github.com/wso2/dcctl/internal/config"
	"github.com/wso2/dcctl/internal/testapi"
)

// login stores credentials as `dcctl login` would, under a temporary HOME.
func login(t *testing.T, expiry time.Time, refreshToken string) *dcconfig.Credentials {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	creds := &dcconfig.Credentials{
		AccessToken:  "access-0",
		RefreshToken: refreshToken,
		TokenType:    "Bearer",
		Expiry:       expiry,
		TenantID:     "acme",
		Sub:          "user-1",
	}
	if err := dcconfig.SaveCredentials(creds); err != nil {
		t.Fatalf("save credentials: %v", err)
	}
	return creds
}

func TestTokenSource_ValidTokenIsNotRenewed(t *testing.T) {
	idp := testapi.ServeIdP(t, "refresh-0")
	creds := login(t, time.Now().Add(time.Hour), "refresh-0")

	tok, err := NewTokenSource(creds, idp.URL, idp.ClientID).Token()
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	if tok.AccessToken != "access-0" || idp.Renewals() != 0 {
		t.Fatalf("got %q after %d renewals, want the stored token and no renewal", tok.AccessToken, idp.Renewals())
	}
}

func TestTokenSource_ExpiredTokenIsRenewedAndSaved(t *testing.T) {
	idp := testapi.ServeIdP(t, "refresh-0")
	creds := login(t, time.Now().Add(-time.Minute), "refresh-0")
	ts := NewTokenSource(creds, idp.URL, idp.ClientID)

	tok, err := ts.Token()
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	if tok.AccessToken != "access-1" {
		t.Fatalf("access token = %q, want the renewed access-1", tok.AccessToken)
	}
	if _, err := ts.Token(); err != nil || idp.Renewals() != 1 {
		t.Fatalf("second Token: err=%v renewals=%d, want the cached token and one renewal", err, idp.Renewals())
	}

	saved, err := dcconfig.LoadCredentials()
	if err != nil {
		t.Fatalf("load credentials: %v", err)
	}
	if saved.AccessToken != "access-1" || saved.RefreshToken != "refresh-1" {
		t.Fatalf("saved tokens = %q/%q, want access-1/refresh-1", saved.AccessToken, saved.RefreshToken)
	}
	if time.Until(saved.Expiry) < 50*time.Minute {
		t.Fatalf("saved expiry %v, want about an hour ahead", saved.Expiry)
	}
	if saved.TenantID != "acme" || saved.Sub != "user-1" {
		t.Fatalf("renewal lost the login's tenant/user: %+v", saved)
	}
}

func TestTokenSource_TokenAboutToExpireIsRenewed(t *testing.T) {
	idp := testapi.ServeIdP(t, "refresh-0")
	// 30s left: still valid, but inside the minute before expiry when dcctl renews.
	creds := login(t, time.Now().Add(30*time.Second), "refresh-0")

	tok, err := NewTokenSource(creds, idp.URL, idp.ClientID).Token()
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	if tok.AccessToken != "access-1" {
		t.Fatalf("access token = %q, want it renewed before it expires", tok.AccessToken)
	}
}

func TestTokenSource_RejectedRefreshTokenAsksForLogin(t *testing.T) {
	idp := testapi.ServeIdP(t, "refresh-0")
	creds := login(t, time.Now().Add(-time.Minute), "revoked")

	_, err := NewTokenSource(creds, idp.URL, idp.ClientID).Token()
	if !errors.Is(err, ErrSessionExpired) {
		t.Fatalf("err = %v, want ErrSessionExpired", err)
	}
}

func TestTokenSource_NoRefreshTokenAsksForLogin(t *testing.T) {
	idp := testapi.ServeIdP(t, "refresh-0")
	creds := login(t, time.Now().Add(-time.Minute), "")

	_, err := NewTokenSource(creds, idp.URL, idp.ClientID).Token()
	if !errors.Is(err, ErrSessionExpired) || idp.Renewals() != 0 {
		t.Fatalf("err = %v after %d renewals, want ErrSessionExpired and no renewal", err, idp.Renewals())
	}
}

// Commands started together all hold the same expired token. The provider
// accepts the refresh token once, so only one of them may renew it; the rest
// must pick up what that one saved.
func TestTokenSource_ConcurrentCommandsRenewOnce(t *testing.T) {
	idp := testapi.ServeIdP(t, "refresh-0")
	creds := login(t, time.Now().Add(-time.Minute), "refresh-0")

	const commands = 8
	var wg sync.WaitGroup
	errs := make(chan error, commands)
	for range commands {
		stale := *creds // each command loaded the file before anyone renewed
		wg.Add(1)
		go func() {
			defer wg.Done()
			tok, err := NewTokenSource(&stale, idp.URL, idp.ClientID).Token()
			if err == nil && tok.AccessToken != "access-1" {
				err = errors.New("got " + tok.AccessToken + ", want access-1")
			}
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Errorf("command: %v", err)
		}
	}
	if idp.Renewals() != 1 {
		t.Fatalf("renewals = %d, want 1", idp.Renewals())
	}
}
