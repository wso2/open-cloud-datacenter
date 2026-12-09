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
// process has usually just renewed it.

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	dcconfig "github.com/wso2/dcctl/internal/config"
)

// ErrSessionExpired means the stored refresh token can no longer be used: it
// expired, was revoked, or is missing. Only a new login helps.
var ErrSessionExpired = errors.New("your dcctl session has expired: run `dcctl login`")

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
// saved there for later commands.
func NewTokenSource(creds *dcconfig.Credentials, issuer, clientID string) oauth2.TokenSource {
	return oauth2.ReuseTokenSourceWithExpiry(
		tokenOf(creds),
		&storedTokenSource{issuer: issuer, clientID: clientID},
		renewBefore,
	)
}

// storedTokenSource renews the tokens kept in ~/.dcctl/credentials.json.
type storedTokenSource struct {
	issuer   string
	clientID string
}

// Token returns a token that is valid for longer than renewBefore, renewing
// the stored tokens if needed.
func (s *storedTokenSource) Token() (*oauth2.Token, error) {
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
	if t := tokenOf(creds); fresh(t) {
		return t, nil // another dcctl process renewed it while we waited
	}
	if creds.RefreshToken == "" {
		return nil, ErrSessionExpired
	}

	t, err := renew(ctx, s.issuer, s.clientID, creds.RefreshToken)
	if err != nil {
		return nil, err
	}
	creds.AccessToken = t.AccessToken
	creds.TokenType = t.TokenType
	creds.Expiry = t.Expiry
	if t.RefreshToken != "" {
		creds.RefreshToken = t.RefreshToken
	}
	if err := dcconfig.SaveCredentials(creds); err != nil {
		return nil, fmt.Errorf("save renewed credentials: %w", err)
	}
	return tokenOf(creds), nil
}

// renew trades a refresh token for new tokens at the provider's token
// endpoint. dcctl is a public client, so it sends its client ID and no secret.
func renew(ctx context.Context, issuer, clientID, refreshToken string) (*oauth2.Token, error) {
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

// fresh reports whether t can be sent without renewing it. A token without
// an expiry never expires, as in package oauth2.
func fresh(t *oauth2.Token) bool {
	return t.AccessToken != "" && (t.Expiry.IsZero() || time.Until(t.Expiry) > renewBefore)
}

func tokenOf(c *dcconfig.Credentials) *oauth2.Token {
	return &oauth2.Token{
		AccessToken:  c.AccessToken,
		TokenType:    c.TokenType,
		RefreshToken: c.RefreshToken,
		Expiry:       c.Expiry,
	}
}
