// Package testapi points dcctl at a fake dc-api for command tests: it serves
// a handler on an httptest server, sets dcapi_url to it, and stores a token
// under a temporary HOME so dcconfig.LoadCredentials succeeds.
package testapi

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/spf13/viper"

	dcconfig "github.com/wso2/dcctl/internal/config"
)

// Serve starts h as dc-api for the duration of the test.
func Serve(t *testing.T, h http.Handler) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	t.Setenv("HOME", t.TempDir())
	if err := dcconfig.SaveCredentials(&dcconfig.Credentials{AccessToken: "test-token"}); err != nil {
		t.Fatalf("save credentials: %v", err)
	}
	prev := viper.GetString("dcapi_url")
	viper.Set("dcapi_url", srv.URL)
	t.Cleanup(func() { viper.Set("dcapi_url", prev) })
}

// JSON writes status and body as an application/json response.
func JSON(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}
