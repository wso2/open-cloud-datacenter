package admin

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/wso2/dcctl/internal/auth"
	dcconfig "github.com/wso2/dcctl/internal/config"
	"github.com/wso2/dcctl/internal/testapi"
)

func TestTenantDeleteRefusedNamesProjects(t *testing.T) {
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		testapi.JSON(w, http.StatusConflict,
			`{"error":"tenant is not empty; delete these first: project dev"}`)
	}))
	err := runAdminTenantDelete(context.Background(), "acme", true, false)
	if err == nil || !strings.Contains(err.Error(), "project dev") {
		t.Fatalf("got %v, want an error naming project dev", err)
	}
}

func TestTenantDeleteWaitsUntilGone(t *testing.T) {
	poll := tenantDeletePoll
	tenantDeletePoll = time.Millisecond
	t.Cleanup(func() { tenantDeletePoll = poll })

	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/admin/tenants/acme":
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodGet && r.URL.Path == "/v1/tenants/acme/cap-usage":
			testapi.JSON(w, http.StatusNotFound, `{"error":"tenant not found"}`)
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
	}))
	if err := runAdminTenantDelete(context.Background(), "acme", true, false); err != nil {
		t.Fatalf("delete: %v", err)
	}
}

// When the session ends after the delete is accepted, the wait stops with
// the login instruction instead of polling until the timeout.
func TestTenantDeleteStopsWaitingWhenSessionEnds(t *testing.T) {
	poll, timeout := tenantDeletePoll, tenantDeleteTimeout
	tenantDeletePoll, tenantDeleteTimeout = time.Millisecond, 2*time.Second
	t.Cleanup(func() { tenantDeletePoll, tenantDeleteTimeout = poll, timeout })

	var idp *testapi.IdP
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/admin/tenants/acme":
			idp.RevokeAll() // the session ends right after the delete is accepted
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodGet && r.URL.Path == "/v1/tenants/acme/cap-usage":
			testapi.JSON(w, http.StatusOK, `{}`)
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
	}))
	idp = testapi.ServeIdP(t, "refresh-0")
	idp.ExpiresIn = 30 // shorter than the renewal margin: every request renews
	if err := dcconfig.SaveCredentials(&dcconfig.Credentials{
		AccessToken: "expired", RefreshToken: "refresh-0", Expiry: time.Now().Add(-time.Minute), Sub: "user-1",
	}); err != nil {
		t.Fatalf("save credentials: %v", err)
	}

	err := runAdminTenantDelete(context.Background(), "acme", true, false)
	if !errors.Is(err, auth.ErrSessionExpired) {
		t.Fatalf("err = %v, want the session-expired error", err)
	}
}
