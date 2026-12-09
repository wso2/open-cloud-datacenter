// Package client provides the DC-API HTTP client used by all CLI commands.
//
// The runtime surface is a thin wrapper around the oapi-codegen-generated
// dcapi.ClientWithResponses. All command code in dcctl/cmd/ calls
// apiClient.Typed.<Operation>WithResponse(...) and gets typed structs back
// from the spec. There is no longer a legacy untyped Get/Post/Delete surface;
// the generated client owns the wire format.
package client

import (
	"context"
	"crypto/tls"
	"net/http"
	"time"

	"github.com/spf13/viper"
	"golang.org/x/oauth2"

	"github.com/wso2/dcctl/internal/auth"
	dcapi "github.com/wso2/dcctl/internal/client/generated"
	dcconfig "github.com/wso2/dcctl/internal/config"
)

// Version is the dcctl build version, surfaced in the User-Agent header on
// every outbound DC-API request so the platform can identify CLI traffic.
// dcctl has no release-versioning pipeline yet, so this is a single
// package-level constant; wire it to a real build var here if one is added.
const Version = "dev"

// userAgent is the value sent in the User-Agent header on every API request.
const userAgent = "dcctl/" + Version

// Client carries the typed DC-API client plus the small bit of
// dcctl-specific state needed to build it (base URL, token source,
// TLS preference). The typed client is exposed directly as Typed.
//
// tokens and httpClient are stored so that hand-written methods in cluster.go
// (and future non-generated helpers) can make raw HTTP calls with the same
// auth header and TLS settings as the generated client.
type Client struct {
	Typed      *dcapi.ClientWithResponses
	tokens     oauth2.TokenSource
	httpClient *http.Client
}

// New creates a Client for the logged-in user, from the credentials stored by
// `dcctl login`. Every request takes its token from a source that renews an
// expired access token with the refresh token, so a session outlives the
// one-hour access token, and a long --wait keeps working past the expiry.
// The base URL is read from Viper (config file or DCCTL_DCAPI_URL env var).
// If `insecure_skip_verify` is true in config (or DCCTL_INSECURE_SKIP_VERIFY
// env var), TLS certificate validation is disabled — useful in dev when the
// cluster is serving a self-signed ingress-nginx default cert.
func New(creds *dcconfig.Credentials) *Client {
	return newClient(auth.NewTokenSource(creds, viper.GetString("oidc_issuer"), viper.GetString("client_id")))
}

func newClient(tokens oauth2.TokenSource) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if viper.GetBool("insecure_skip_verify") {
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // dev/self-signed support
	}
	httpClient := &http.Client{
		Timeout: 30 * time.Second,
		// guardTransport wraps the real transport so an edge bot-protection
		// challenge (HTML, not JSON) is turned into an actionable error before
		// the generated client tries to decode it. This covers both the typed
		// client and the hand-written doJSON calls, which share this httpClient.
		Transport: &guardTransport{next: transport},
	}

	typed, err := dcapi.NewClientWithResponses(
		viper.GetString("dcapi_url"),
		dcapi.WithHTTPClient(httpClient),
		dcapi.WithRequestEditorFn(func(_ context.Context, req *http.Request) error {
			if err := setAuthorization(req, tokens); err != nil {
				return err
			}
			req.Header.Set("Accept", "application/json")
			req.Header.Set("User-Agent", userAgent)
			return nil
		}),
	)
	if err != nil {
		// Construction only fails on a malformed base URL — which Viper would
		// have caught upstream. Returning a nil-typed Client makes the first
		// call NPE clearly rather than silently issuing requests without auth.
		return &Client{}
	}
	return &Client{Typed: typed, tokens: tokens, httpClient: httpClient}
}

// setAuthorization sets the bearer token on req, renewing it first if it has
// expired.
func setAuthorization(req *http.Request, tokens oauth2.TokenSource) error {
	t, err := tokens.Token()
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+t.AccessToken)
	return nil
}
