package auth

// ── How dcctl stays logged in ─────────────────────────────────────────────────
//
// The access token from `dcctl login` lasts about an hour. The refresh token
// saved with it lasts much longer (the identity provider decides how long).
// Nothing runs in the background: when a command needs a token and the stored
// one has expired, or is about to, dcctl sends the refresh token to the token
// endpoint, saves the new tokens and carries on. Each request asks for a
// token, so a long --wait renews mid-command too.
//
// The identity provider may invalidate a refresh token once it is used. Two
// dcctl processes renewing at the same moment would then leave one with a
// dead token, so renewal happens under a lock shared by all dcctl processes,
// and a process that waited for the lock first re-reads the file: another
// process has usually just renewed it. Login and logout take the same lock,
// so a renewal never brings back a session that was logged out or replaced.
//
// A command keeps the user it started as: if someone logs in as a different
// user while it runs, its next renewal fails instead of switching users.

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	dcconfig "github.com/wso2/dcctl/internal/config"
)

// ErrSessionExpired means the stored refresh token can no longer be used: it
// expired, was revoked, or is missing. Only a new login helps.
var ErrSessionExpired = errors.New("your dcctl session has expired: run `dcctl login`")

// ErrLoginChanged means someone logged in as a different user while the
// command ran. The command stops rather than carry on as the other user.
var ErrLoginChanged = errors.New("dcctl was logged in as a different user while this command ran: run it again")

// IsSessionError reports whether err means the command can no longer act as
// the user it started as: the session expired, another user logged in, or
// the user logged out. Polling loops stop on it instead of retrying.
func IsSessionError(err error) bool {
	return errors.Is(err, ErrSessionExpired) || errors.Is(err, ErrLoginChanged) || errors.Is(err, dcconfig.ErrNotLoggedIn)
}

var (
	// renewBefore is how long before its expiry a token is renewed, so a
	// request never leaves with a token that expires on the way.
	renewBefore = time.Minute

	// renewTimeout bounds waiting for the lock plus the call to the token
	// endpoint.
	renewTimeout = 30 * time.Second
)

// NewTokenSource returns the token source for the logged-in user, starting
// from creds as loaded from ~/.dcctl/credentials.json. Tokens it renews are
// saved there for later commands. It is safe for concurrent use.
func NewTokenSource(creds *dcconfig.Credentials, issuer, clientID string) oauth2.TokenSource {
	return newStoredTokenSource(creds, issuer, clientID)
}

func newStoredTokenSource(creds *dcconfig.Credentials, issuer, clientID string) *storedTokenSource {
	return &storedTokenSource{
		issuer:   issuer,
		clientID: clientID,
		sub:      creds.Sub,
		now:      time.Now,
		current:  tokenOf(creds),
	}
}

// storedTokenSource hands out the token kept in ~/.dcctl/credentials.json,
// renewing it when it is about to expire.
type storedTokenSource struct {
	issuer   string
	clientID string
	sub      string // the user the command started as
	now      func() time.Time

	mu      sync.Mutex
	current *oauth2.Token
}

// Token returns a token that is valid for longer than renewBefore.
func (s *storedTokenSource) Token() (*oauth2.Token, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fresh(s.current) {
		return s.current, nil
	}
	t, err := s.renew()
	if err != nil {
		return nil, err
	}
	s.current = t
	return t, nil
}

// renew returns a fresh token from the credentials file, renewing the stored
// tokens if they are stale. It holds the credentials lock from reading the
// file to saving it, so login, logout and other renewals wait for it.
func (s *storedTokenSource) renew() (*oauth2.Token, error) {
	ctx, cancel := context.WithTimeout(context.Background(), renewTimeout)
	defer cancel()

	unlock, err := dcconfig.LockCredentials(ctx)
	if err != nil {
		return nil, err
	}
	defer unlock()

	creds, err := dcconfig.LoadCredentials()
	if err != nil {
		return nil, err
	}
	if s.sub == "" {
		// Without the user the command started as, a renewal could carry on
		// as whoever is logged in now. Every login stores it; ask for one.
		return nil, ErrSessionExpired
	}
	if creds.Sub != s.sub {
		return nil, ErrLoginChanged
	}
	if t := tokenOf(creds); s.fresh(t) {
		return t, nil // another dcctl process renewed it while we waited
	}
	if creds.RefreshToken == "" {
		return nil, ErrSessionExpired
	}

	t, err := exchange(ctx, s.issuer, s.clientID, creds.RefreshToken)
	if err != nil {
		return nil, err
	}
	creds.AccessToken = t.AccessToken
	creds.TokenType = t.TokenType
	creds.Expiry = t.Expiry
	if t.RefreshToken != "" {
		creds.RefreshToken = t.RefreshToken
	}
	// Already holding the lock: save directly.
	if err := dcconfig.SaveCredentials(creds); err != nil {
		return nil, fmt.Errorf("save renewed credentials: %w", err)
	}
	return tokenOf(creds), nil
}

// fresh reports whether t can be sent without renewing it. A token without
// an expiry never expires, as in package oauth2.
func (s *storedTokenSource) fresh(t *oauth2.Token) bool {
	return t.AccessToken != "" && (t.Expiry.IsZero() || t.Expiry.Sub(s.now()) > renewBefore)
}

// exchange trades a refresh token for new tokens at the provider's token
// endpoint. dcctl is a public client, so it sends its client ID and no secret.
func exchange(ctx context.Context, issuer, clientID, refreshToken string) (*oauth2.Token, error) {
	provider, err := oidc.NewProvider(ctx, issuer)
	if err != nil {
		return nil, fmt.Errorf("renew access token: discover OIDC provider at %s: %w", issuer, err)
	}
	endpoint := provider.Endpoint()
	endpoint.AuthStyle = oauth2.AuthStyleInParams
	conf := &oauth2.Config{ClientID: clientID, Endpoint: endpoint}

	t, err := conf.TokenSource(ctx, &oauth2.Token{RefreshToken: refreshToken}).Token()
	if err != nil {
		var re *oauth2.RetrieveError
		if errors.As(err, &re) && re.ErrorCode == "invalid_grant" {
			return nil, ErrSessionExpired
		}
		return nil, fmt.Errorf("renew access token: %w", err)
	}
	return t, nil
}

func tokenOf(c *dcconfig.Credentials) *oauth2.Token {
	return &oauth2.Token{
		AccessToken:  c.AccessToken,
		TokenType:    c.TokenType,
		RefreshToken: c.RefreshToken,
		Expiry:       c.Expiry,
	}
}
