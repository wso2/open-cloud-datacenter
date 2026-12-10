package openbao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// ── Token operations ────────────────────────────────────────────────────────
//
// dc-api needs to talk to OpenBao for human-driven secret CRUD. The naive
// path is to hand it the root token, but that's god-mode (rekey, sys/init,
// arbitrary mount creation, …). Instead we mint a token bound to a scoped
// "dc-api-admin" policy that only grants what dc-api actually needs.
//
// Reference:
//   https://openbao.org/api-docs/auth/token/#create-token

// CreateTokenRequest mirrors the subset of POST /v1/auth/token/create that
// this controller uses. Many fields exist; we only set what we depend on.
//
// A periodic token (Period != "") has no maximum lifetime, but it expires
// unless it is renewed within each period. Using the token does NOT renew
// it: something must call RenewToken. Preferred over a long TTL because a
// leaked token stops working once renewal stops.
type CreateTokenRequest struct {
	Policies        []string `json:"policies,omitempty"`
	TTL             string   `json:"ttl,omitempty"`    // explicit TTL; usually empty when Period is set
	Period          string   `json:"period,omitempty"` // periodic token: must be renewed within each period
	Renewable       bool     `json:"renewable"`
	NoDefaultPolicy bool     `json:"no_default_policy"` // true → only `policies` apply, no `default` policy
	DisplayName     string   `json:"display_name,omitempty"`
}

// CreateTokenResponse is what OpenBao returns. We only consume the
// client_token.
type CreateTokenResponse struct {
	Auth struct {
		ClientToken string   `json:"client_token"`
		Policies    []string `json:"policies"`
	} `json:"auth"`
}

// CreateToken calls POST /v1/auth/token/create with the given options and
// returns the new token's client_token. Caller must have a token with
// sys/auth/token/create capability (root, by definition, at this stage of
// the Backend bootstrap).
func (c *Client) CreateToken(ctx context.Context, req CreateTokenRequest) (string, error) {
	var resp CreateTokenResponse
	if _, err := c.do(ctx, http.MethodPost, "/v1/auth/token/create", req, &resp); err != nil {
		return "", fmt.Errorf("create token: %w", err)
	}
	if resp.Auth.ClientToken == "" {
		return "", fmt.Errorf("create token: empty client_token in response")
	}
	return resp.Auth.ClientToken, nil
}

// ErrTokenNotFound is returned by LookupToken when OpenBao does not know
// the token: it expired, was revoked, or never existed.
var ErrTokenNotFound = errors.New("token not found")

// TokenInfo is the subset of POST /v1/auth/token/lookup's response data
// that this controller reads.
type TokenInfo struct {
	// TTL is the number of seconds left before the token expires. Zero
	// means the token never expires (root tokens).
	TTL int64 `json:"ttl"`
}

// LookupToken calls POST /v1/auth/token/lookup for token. The client's own
// token must be allowed to look up other tokens (root is). Returns
// ErrTokenNotFound when OpenBao answers 403 "bad token", its reply for an
// expired, revoked or unknown token.
func (c *Client) LookupToken(ctx context.Context, token string) (*TokenInfo, error) {
	var resp struct {
		Data TokenInfo `json:"data"`
	}
	status, err := c.do(ctx, http.MethodPost, "/v1/auth/token/lookup", map[string]string{"token": token}, &resp)
	if err != nil {
		if status == http.StatusForbidden && strings.Contains(err.Error(), "bad token") {
			return nil, ErrTokenNotFound
		}
		return nil, fmt.Errorf("lookup token: %w", err)
	}
	return &resp.Data, nil
}

// RenewToken calls POST /v1/auth/token/renew for token. A periodic token's
// TTL is reset to its period.
func (c *Client) RenewToken(ctx context.Context, token string) error {
	if _, err := c.do(ctx, http.MethodPost, "/v1/auth/token/renew", map[string]string{"token": token}, nil); err != nil {
		return fmt.Errorf("renew token: %w", err)
	}
	return nil
}
