package admin

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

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
