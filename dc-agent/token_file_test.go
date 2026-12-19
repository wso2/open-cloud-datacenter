package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rs/zerolog"
)

func writeToken(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write token file: %v", err)
	}
}

func setBaseEnv(t *testing.T) {
	t.Helper()
	t.Setenv("DCAGENT_ENDPOINT", "wss://cp.example.com/v1/agent/ws")
	t.Setenv("DCAGENT_REGION", "")
	t.Setenv("DCAGENT_ZONE", "")
	t.Setenv("DCAGENT_LOG_LEVEL", "")
}

// TestLoadConfig_TokenFileWins asserts DCAGENT_TOKEN_FILE takes precedence over
// DCAGENT_TOKEN and that surrounding whitespace in the file is ignored.
func TestLoadConfig_TokenFileWins(t *testing.T) {
	setBaseEnv(t)
	path := filepath.Join(t.TempDir(), "token")
	writeToken(t, path, "dcagent_fromfile\n")
	t.Setenv("DCAGENT_TOKEN", "dcagent_fromenv")
	t.Setenv("DCAGENT_TOKEN_FILE", path)

	cfg, err := loadConfig()
	if err != nil {
		t.Fatalf("loadConfig: %v", err)
	}
	if cfg.token != "dcagent_fromfile" {
		t.Errorf("token = %q, want the file's token", cfg.token)
	}
	if cfg.tokenFile != path {
		t.Errorf("tokenFile = %q, want %q", cfg.tokenFile, path)
	}
}

// TestLoadConfig_TokenFileProblems asserts a bad token file fails at startup,
// even when DCAGENT_TOKEN holds a good token, and that the error names the
// variable to fix.
func TestLoadConfig_TokenFileProblems(t *testing.T) {
	setBaseEnv(t)
	t.Setenv("DCAGENT_TOKEN", "dcagent_fromenv")
	dir := t.TempDir()

	cases := map[string]func() string{
		"missing file": func() string { return filepath.Join(dir, "absent") },
		"empty file": func() string {
			p := filepath.Join(dir, "empty")
			writeToken(t, p, "  \n")
			return p
		},
		"wrong prefix": func() string {
			p := filepath.Join(dir, "wrong")
			writeToken(t, p, "notanagenttoken")
			return p
		},
	}
	for name, mk := range cases {
		t.Run(name, func(t *testing.T) {
			t.Setenv("DCAGENT_TOKEN_FILE", mk())
			_, err := loadConfig()
			if err == nil {
				t.Fatal("a bad DCAGENT_TOKEN_FILE must be a config error")
			}
			if !strings.Contains(err.Error(), "DCAGENT_TOKEN_FILE") {
				t.Errorf("error should name DCAGENT_TOKEN_FILE, got: %v", err)
			}
		})
	}
}

// TestFileToken_PicksUpRotation asserts the token file is re-read on every
// call, so a Secret the kubelet refreshed is used on the next dial, and that a
// missing or malformed file keeps the last good token instead of sending it.
func TestFileToken_PicksUpRotation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "token")
	writeToken(t, path, "dcagent_first")
	ft := &fileToken{path: path, last: "dcagent_first", log: zerolog.Nop()}

	steps := []struct {
		name  string
		setup func()
		want  string
	}{
		{"unchanged", func() {}, "dcagent_first"},
		{"rotated", func() { writeToken(t, path, "dcagent_second\n") }, "dcagent_second"},
		{"file removed", func() { _ = os.Remove(path) }, "dcagent_second"},
		{"malformed", func() { writeToken(t, path, "garbage") }, "dcagent_second"},
		{"empty", func() { writeToken(t, path, "") }, "dcagent_second"},
		{"rotated again", func() { writeToken(t, path, "dcagent_third") }, "dcagent_third"},
	}
	for _, s := range steps {
		s.setup()
		if got := ft.Token(); got != s.want {
			t.Errorf("%s: Token() = %q, want %q", s.name, got, s.want)
		}
	}
}
