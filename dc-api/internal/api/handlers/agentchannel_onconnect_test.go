package handlers

import (
	"testing"
	"time"

	"github.com/rs/zerolog"
)

// An OnConnect hook runs when an agent session registers, with its zone.
// dc-api uses it to sync a zone's images as soon as its agent comes up.
func TestRegistry_OnConnect(t *testing.T) {
	r := NewRegistry()
	got := make(chan string, 1)
	r.OnConnect(func(region, zone string) { got <- region + "/" + zone })

	r.register(newSession(nil, "lk", "zone-2", zerolog.Nop()))

	select {
	case z := <-got:
		if z != "lk/zone-2" {
			t.Errorf("hook got %q, want lk/zone-2", z)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("OnConnect hook did not run")
	}
}
