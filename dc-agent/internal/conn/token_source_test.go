package conn

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/rs/zerolog"
)

// TestDialUsesTokenSourceEachTime asserts that a TokenSource is consulted on
// every dial, so a rotated credential is sent on the next reconnect, and that
// it takes precedence over the static Token.
func TestDialUsesTokenSourceEachTime(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		got = append(got, req.Header.Get("Authorization"))
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}))
	defer srv.Close()

	tokens := []string{"dcagent_old", "dcagent_new"}
	calls := 0
	r := NewRunner(Config{
		Endpoint: "ws" + strings.TrimPrefix(srv.URL, "http"),
		Token:    "dcagent_static",
		TokenSource: func() string {
			tok := tokens[calls]
			calls++
			return tok
		},
		Logger: zerolog.Nop(),
	})

	for range tokens {
		if _, err := r.dial(context.Background()); err == nil {
			t.Fatal("dial against a 401 server must fail")
		}
	}

	want := []string{"Bearer dcagent_old", "Bearer dcagent_new"}
	if len(got) != len(want) {
		t.Fatalf("server saw %d dials, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("dial %d Authorization = %q, want %q", i, got[i], want[i])
		}
	}
}

// TestDialFallsBackToStaticToken asserts the existing behaviour is unchanged
// when no TokenSource is configured.
func TestDialFallsBackToStaticToken(t *testing.T) {
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		got = req.Header.Get("Authorization")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}))
	defer srv.Close()

	r := NewRunner(Config{
		Endpoint: "ws" + strings.TrimPrefix(srv.URL, "http"),
		Token:    "dcagent_static",
		Logger:   zerolog.Nop(),
	})
	if _, err := r.dial(context.Background()); err == nil {
		t.Fatal("dial against a 401 server must fail")
	}
	if got != "Bearer dcagent_static" {
		t.Errorf("Authorization = %q, want %q", got, "Bearer dcagent_static")
	}
}
