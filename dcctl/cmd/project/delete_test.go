package project

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wso2/dcctl/internal/testapi"
)

const projectPath = "/v1/tenants/acme/projects/web"

func shortPolls(t *testing.T) {
	t.Helper()
	poll, timeout := projectDeletePoll, projectDeleteTimeout
	projectDeletePoll, projectDeleteTimeout = time.Millisecond, 2*time.Second
	t.Cleanup(func() { projectDeletePoll, projectDeleteTimeout = poll, timeout })
}

func TestProjectDeleteRefusedNamesWhatIsLeft(t *testing.T) {
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		testapi.JSON(w, http.StatusConflict,
			`{"error":"project is not empty; delete these first: VNet web-vnet"}`)
	}))
	err := runProjectDelete(context.Background(), "acme", "web", true, false)
	if err == nil || !strings.Contains(err.Error(), "VNet web-vnet") {
		t.Fatalf("got %v, want an error naming VNet web-vnet", err)
	}
}

func TestProjectDeleteWaitsUntilGone(t *testing.T) {
	shortPolls(t)
	var gets atomic.Int32
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodDelete && r.URL.Path == projectPath:
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodGet && r.URL.Path == projectPath:
			if gets.Add(1) < 3 {
				testapi.JSON(w, http.StatusOK, `{"id":"web","tenant_id":"acme","status":"DELETING"}`)
				return
			}
			testapi.JSON(w, http.StatusNotFound, `{"error":"project not found"}`)
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
	}))
	if err := runProjectDelete(context.Background(), "acme", "web", true, false); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if n := gets.Load(); n != 3 {
		t.Errorf("polled %d times, want 3 (two DELETING, then 404)", n)
	}
}

func TestProjectDeleteNoWait(t *testing.T) {
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			t.Errorf("--no-wait must not poll; got %s %s", r.Method, r.URL.Path)
		}
		w.WriteHeader(http.StatusAccepted)
	}))
	if err := runProjectDelete(context.Background(), "acme", "web", true, true); err != nil {
		t.Fatalf("delete: %v", err)
	}
}

func TestProjectDeleteTimesOut(t *testing.T) {
	shortPolls(t)
	projectDeleteTimeout = 20 * time.Millisecond
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		testapi.JSON(w, http.StatusOK, `{"id":"web","tenant_id":"acme","status":"DELETING"}`)
	}))
	err := runProjectDelete(context.Background(), "acme", "web", true, false)
	if err == nil || !strings.Contains(err.Error(), "still being deleted") {
		t.Fatalf("got %v, want a still-being-deleted error", err)
	}
}

func TestProjectDeleteStopsOnAuthFailure(t *testing.T) {
	shortPolls(t)
	testapi.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		testapi.JSON(w, http.StatusUnauthorized, `{"error":"token expired"}`)
	}))
	start := time.Now()
	err := runProjectDelete(context.Background(), "acme", "web", true, false)
	if err == nil || !strings.Contains(err.Error(), "dcctl login") {
		t.Fatalf("got %v, want an error telling the user to log in", err)
	}
	if time.Since(start) > time.Second {
		t.Errorf("took %v; an auth failure should stop the wait at once", time.Since(start))
	}
}
