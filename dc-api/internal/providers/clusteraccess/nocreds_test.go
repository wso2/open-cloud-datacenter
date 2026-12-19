package clusteraccess

import (
	"context"
	"errors"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/wso2/dc-api/internal/agentgw"
)

// A remote zone with no agent fails like a zone whose agent dropped, so
// callers retry and the API answers 503, and the message names the zone.
func TestNoCreds_ErrorIsAgentUnavailable(t *testing.T) {
	_, err := NewNoCreds("lk", "zone-2").List(context.Background(), schema.GroupVersionResource{Group: "harvesterhci.io", Version: "v1beta1", Resource: "virtualmachineimages"}, "dc-images", metav1.ListOptions{})
	if !errors.Is(err, agentgw.ErrAgentUnavailable) {
		t.Errorf("err = %v, want it to wrap agentgw.ErrAgentUnavailable", err)
	}
	if err == nil || !strings.Contains(err.Error(), "no agent connected for zone lk/zone-2") {
		t.Errorf("err = %v, want it to name the zone", err)
	}
}
