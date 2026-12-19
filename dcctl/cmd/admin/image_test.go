package admin

import (
	"testing"

	dcapi "github.com/wso2/dcctl/internal/client/generated"
)

func TestZoneSummary(t *testing.T) {
	got := zoneSummary([]dcapi.ImageZoneStatus{
		{Region: "lk", Zone: "zone-1", Status: dcapi.ImageStatusReady, Progress: 100},
		{Region: "lk", Zone: "zone-2", Status: dcapi.ImageStatusImporting, Progress: 40},
		{Region: "us", Zone: "zone-1", Status: dcapi.ImageStatusUnknown},
	})
	want := "lk/zone-1 ready, lk/zone-2 importing 40%, us/zone-1 unknown"
	if got != want {
		t.Errorf("zoneSummary = %q, want %q", got, want)
	}
	if zoneSummary(nil) != "-" {
		t.Errorf("zoneSummary(nil) = %q, want -", zoneSummary(nil))
	}
}
