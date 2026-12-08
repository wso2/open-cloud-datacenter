package kubeovn

import (
	"context"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/wso2/dc-api/internal/providers/clusteraccess"
)

// natSim is a fake cluster that deletes NAT objects the way Kube-OVN does:
//   - its admission webhook refuses to delete an EIP while its SNAT rule
//     exists, and a gateway while its EIP exists, even if that object is
//     already being deleted;
//   - SNAT rules and EIPs carry a finalizer, so a delete only marks them, and
//     they disappear after `linger` further reads.
type natSim struct {
	dyn     *dynamicfake.FakeDynamicClient
	linger  int
	pending map[string]int // "<resource>/<name>" → reads left before it goes
	refused []string       // "<resource>/<name>" of each refused delete
}

func newNATSim(t *testing.T, linger int) (*Client, *natSim) {
	t.Helper()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{
			vpcGVR:              "VpcList",
			vpcNatGatewayGVR:    "VpcNatGatewayList",
			iptablesEIPGVR:      "IptablesEIPList",
			iptablesSnatRuleGVR: "IptablesSnatRuleList",
		})
	sim := &natSim{dyn: dyn, linger: linger, pending: map[string]int{}}

	dyn.PrependReactor("delete", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		gvr, name := a.GetResource(), a.(k8stesting.DeleteAction).GetName()
		key := gvr.Resource + "/" + name
		var blocker string
		switch gvr.Resource {
		case iptablesEIPGVR.Resource:
			if sim.exists(iptablesSnatRuleGVR, "snat-"+strings.TrimPrefix(name, "eip-")) {
				blocker = "the snat of the eip still exists"
			}
		case vpcNatGatewayGVR.Resource:
			if sim.exists(iptablesEIPGVR, "eip-"+strings.TrimPrefix(name, "natgw-")) {
				blocker = "an eip is in use"
			}
		}
		if blocker != "" {
			sim.refused = append(sim.refused, key)
			return true, nil, k8serrors.NewBadRequest(
				`admission webhook "pod-ip-validating.kube-ovn.io" denied the request: ` + blocker)
		}
		if gvr != iptablesEIPGVR && gvr != iptablesSnatRuleGVR {
			return false, nil, nil // no finalizer: the default reactor removes it
		}
		obj, err := dyn.Tracker().Get(gvr, "", name)
		if err != nil {
			return true, nil, err
		}
		u := obj.(*unstructured.Unstructured).DeepCopy()
		if u.GetDeletionTimestamp() == nil {
			now := metav1.Now()
			u.SetDeletionTimestamp(&now)
			if err := dyn.Tracker().Update(gvr, u, ""); err != nil {
				return true, nil, err
			}
			sim.pending[key] = sim.linger
		}
		return true, nil, nil
	})
	dyn.PrependReactor("get", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		gvr, name := a.GetResource(), a.(k8stesting.GetAction).GetName()
		key := gvr.Resource + "/" + name
		left, ok := sim.pending[key]
		if !ok {
			return false, nil, nil
		}
		if left > 0 {
			sim.pending[key] = left - 1
			return false, nil, nil
		}
		delete(sim.pending, key)
		if err := dyn.Tracker().Delete(gvr, "", name); err != nil {
			return true, nil, err
		}
		return true, nil, k8serrors.NewNotFound(gvr.GroupResource(), name)
	})
	return &Client{dynamic: dyn}, sim
}

func (s *natSim) exists(gvr schema.GroupVersionResource, name string) bool {
	_, err := s.dyn.Tracker().Get(gvr, "", name)
	return err == nil
}

func (s *natSim) seed(t *testing.T, gvr schema.GroupVersionResource, kind, name string, labels map[string]string, spec map[string]interface{}) {
	t.Helper()
	u := unstruct("kubeovn.io/v1", kind, name, spec)
	u.SetLabels(labels)
	_, err := s.dyn.Resource(gvr).Create(context.Background(), u, metav1.CreateOptions{})
	require.NoError(t, err)
}

// seedNAT creates the gateway, EIP and SNAT rule EnsureVpcNAT makes for vpc.
func (s *natSim) seedNAT(t *testing.T, vpc string) {
	t.Helper()
	l := map[string]string{"dc-api/managed": "true", "dc-api/vpc-name": vpc}
	s.seed(t, vpcNatGatewayGVR, "VpcNatGateway", natGWName(vpc), l, map[string]interface{}{"vpc": vpc})
	s.seed(t, iptablesEIPGVR, "IptablesEIP", natEIPName(vpc), l, map[string]interface{}{"natGwDp": natGWName(vpc)})
	s.seed(t, iptablesSnatRuleGVR, "IptablesSnatRule", natSnatName(vpc), l, map[string]interface{}{"eip": natEIPName(vpc)})
}

func fastNATDelete(t *testing.T, step time.Duration) {
	t.Helper()
	prevStep, prevPoll := natDeleteStepTimeout, natDeletePoll
	natDeleteStepTimeout, natDeletePoll = step, time.Millisecond
	t.Cleanup(func() { natDeleteStepTimeout, natDeletePoll = prevStep, prevPoll })
}

// The leak: deleting the three objects back to back hits the webhook and
// leaves the gateway. Each must be gone before the next is deleted.
func TestDeleteVpcNAT_WaitsForEachObjectToGo(t *testing.T) {
	fastNATDelete(t, 2*time.Second)
	c, sim := newNATSim(t, 3)
	sim.seedNAT(t, "vnet-a")

	require.NoError(t, c.DeleteVpcNAT(context.Background(), "vnet-a"))

	assert.False(t, sim.exists(iptablesSnatRuleGVR, natSnatName("vnet-a")), "SNAT rule left")
	assert.False(t, sim.exists(iptablesEIPGVR, natEIPName("vnet-a")), "EIP left")
	assert.False(t, sim.exists(vpcNatGatewayGVR, natGWName("vnet-a")), "gateway left")
	assert.Empty(t, sim.refused, "no delete should reach the webhook out of order")
}

func TestDeleteVpcNAT_AlreadyGone(t *testing.T) {
	fastNATDelete(t, 2*time.Second)
	c, _ := newNATSim(t, 0)
	require.NoError(t, c.DeleteVpcNAT(context.Background(), "vnet-none"))
}

// An object that never goes fails the delete and leaves the rest alone, so the
// caller doesn't report the NAT as removed.
func TestDeleteVpcNAT_StuckObjectFails(t *testing.T) {
	fastNATDelete(t, 50*time.Millisecond)
	c, sim := newNATSim(t, 1<<30)
	sim.seedNAT(t, "vnet-a")

	err := c.DeleteVpcNAT(context.Background(), "vnet-a")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "IptablesSnatRule")
	assert.True(t, sim.exists(iptablesEIPGVR, natEIPName("vnet-a")))
	assert.True(t, sim.exists(vpcNatGatewayGVR, natGWName("vnet-a")))
}

// The sweep removes dc-api's NAT objects whose VPC is gone, keeps those whose
// VPC exists, and never touches NAT objects without dc-api's labels.
func TestSweepOrphanedVpcNAT(t *testing.T) {
	fastNATDelete(t, 2*time.Second)
	c, sim := newNATSim(t, 2)
	sim.seed(t, vpcGVR, "Vpc", "vnet-live", nil, map[string]interface{}{})
	sim.seedNAT(t, "vnet-live")
	sim.seedNAT(t, "vnet-gone")
	// What the leak left: the gateway alone.
	sim.seed(t, vpcNatGatewayGVR, "VpcNatGateway", natGWName("vnet-leaked"),
		map[string]string{"dc-api/managed": "true", "dc-api/vpc-name": "vnet-leaked"},
		map[string]interface{}{"vpc": "vnet-leaked"})
	// Someone else's gateway, also without a VPC.
	sim.seed(t, vpcNatGatewayGVR, "VpcNatGateway", "other-nat-gw", nil,
		map[string]interface{}{"vpc": "other-vpc"})

	swept, err := c.SweepOrphanedVpcNAT(context.Background())
	require.NoError(t, err)
	assert.Equal(t, []string{"vnet-gone", "vnet-leaked"}, swept)

	for _, vpc := range []string{"vnet-gone", "vnet-leaked"} {
		assert.False(t, sim.exists(vpcNatGatewayGVR, natGWName(vpc)), vpc)
		assert.False(t, sim.exists(iptablesEIPGVR, natEIPName(vpc)), vpc)
		assert.False(t, sim.exists(iptablesSnatRuleGVR, natSnatName(vpc)), vpc)
	}
	assert.True(t, sim.exists(vpcNatGatewayGVR, natGWName("vnet-live")))
	assert.True(t, sim.exists(iptablesEIPGVR, natEIPName("vnet-live")))
	assert.True(t, sim.exists(iptablesSnatRuleGVR, natSnatName("vnet-live")))
	assert.True(t, sim.exists(vpcNatGatewayGVR, "other-nat-gw"))
}

// A VNet of the same name created during the sweep gets its VPC back; the
// sweep must stop instead of deleting the NAT the new VNet is about to use.
func TestSweepOrphanedVpcNAT_StopsWhenVPCReturns(t *testing.T) {
	fastNATDelete(t, 2*time.Second)
	c, sim := newNATSim(t, 0)
	sim.seedNAT(t, "vnet-back")
	// Reactors run under the fake client's lock, so write to its tracker.
	sim.dyn.PrependReactor("delete", iptablesSnatRuleGVR.Resource, func(k8stesting.Action) (bool, runtime.Object, error) {
		if !sim.exists(vpcGVR, "vnet-back") {
			vpc := unstruct("kubeovn.io/v1", "Vpc", "vnet-back", map[string]interface{}{})
			if err := sim.dyn.Tracker().Create(vpcGVR, vpc, ""); err != nil {
				return true, nil, err
			}
		}
		return false, nil, nil
	})

	swept, err := c.SweepOrphanedVpcNAT(context.Background())
	require.NoError(t, err)
	assert.Empty(t, swept)
	assert.True(t, sim.exists(iptablesEIPGVR, natEIPName("vnet-back")))
	assert.True(t, sim.exists(vpcNatGatewayGVR, natGWName("vnet-back")))

	// The SNAT rule went before the VPC came back. The chain must not count
	// as present, so the new VNet's first subnet re-creates the rule.
	assert.False(t, sim.exists(iptablesSnatRuleGVR, natSnatName("vnet-back")))
	present, err := c.IsVpcNATPresent(context.Background(), "vnet-back")
	require.NoError(t, err)
	assert.False(t, present)
}

// A VPC that comes back before the sweep starts on its NAT must be left
// alone: its default route is not touched and no NAT object is deleted.
func TestSweepOrphanedVpcNAT_ChecksVPCBeforeRoute(t *testing.T) {
	fastNATDelete(t, 2*time.Second)
	c, sim := newNATSim(t, 0)
	sim.seedNAT(t, "vnet-back")
	// The sweep's first check finds no VPC; it exists by the next one.
	gets := 0
	sim.dyn.PrependReactor("get", vpcGVR.Resource, func(a k8stesting.Action) (bool, runtime.Object, error) {
		gets++
		if gets > 1 {
			return false, nil, nil
		}
		vpc := unstruct("kubeovn.io/v1", "Vpc", "vnet-back", map[string]interface{}{})
		if err := sim.dyn.Tracker().Create(vpcGVR, vpc, ""); err != nil {
			return true, nil, err
		}
		return true, nil, k8serrors.NewNotFound(vpcGVR.GroupResource(), "vnet-back")
	})

	swept, err := c.SweepOrphanedVpcNAT(context.Background())
	require.NoError(t, err)
	assert.Empty(t, swept)
	assert.True(t, sim.exists(iptablesSnatRuleGVR, natSnatName("vnet-back")))
	assert.True(t, sim.exists(iptablesEIPGVR, natEIPName("vnet-back")))
	assert.True(t, sim.exists(vpcNatGatewayGVR, natGWName("vnet-back")))
}

func TestIsVpcNATPresent_RequiresSNATRule(t *testing.T) {
	c, sim := newNATSim(t, 0)
	sim.seedNAT(t, "vnet-a")
	present, err := c.IsVpcNATPresent(context.Background(), "vnet-a")
	require.NoError(t, err)
	assert.True(t, present)

	require.NoError(t, sim.dyn.Tracker().Delete(iptablesSnatRuleGVR, "", natSnatName("vnet-a")))
	present, err = c.IsVpcNATPresent(context.Background(), "vnet-a")
	require.NoError(t, err)
	assert.False(t, present)
}

// An unlabelled object at a name dc-api would use is not dc-api's: the sweep
// deletes the labelled ones beside it and reports the one it left.
func TestSweepOrphanedVpcNAT_LeavesUnlabelledObjects(t *testing.T) {
	fastNATDelete(t, 2*time.Second)
	c, sim := newNATSim(t, 0)
	l := map[string]string{"dc-api/managed": "true", "dc-api/vpc-name": "vnet-gone"}
	sim.seed(t, iptablesSnatRuleGVR, "IptablesSnatRule", natSnatName("vnet-gone"), l, map[string]interface{}{})
	sim.seed(t, iptablesEIPGVR, "IptablesEIP", natEIPName("vnet-gone"), l, map[string]interface{}{})
	sim.seed(t, vpcNatGatewayGVR, "VpcNatGateway", natGWName("vnet-gone"), nil, map[string]interface{}{})

	swept, err := c.SweepOrphanedVpcNAT(context.Background())
	require.Error(t, err)
	assert.Contains(t, err.Error(), "without dc-api's labels")
	assert.Empty(t, swept)
	assert.False(t, sim.exists(iptablesSnatRuleGVR, natSnatName("vnet-gone")))
	assert.False(t, sim.exists(iptablesEIPGVR, natEIPName("vnet-gone")))
	assert.True(t, sim.exists(vpcNatGatewayGVR, natGWName("vnet-gone")), "unlabelled gateway must stay")
}

// routeRecorder is a cluster accessor that records the VPC route patches.
type routeRecorder struct {
	mu     sync.Mutex
	routes []interface{}
}

var _ clusteraccess.Accessor = (*routeRecorder)(nil)

func (r *routeRecorder) Apply(_ context.Context, _ schema.GroupVersionResource, _ string, obj *unstructured.Unstructured, _ string, _ bool) (*unstructured.Unstructured, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.routes, _, _ = unstructured.NestedSlice(obj.Object, "spec", "staticRoutes")
	return obj, nil
}
func (r *routeRecorder) Get(context.Context, schema.GroupVersionResource, string, string, metav1.GetOptions) (*unstructured.Unstructured, error) {
	return nil, errUnused
}
func (r *routeRecorder) List(context.Context, schema.GroupVersionResource, string, metav1.ListOptions) (*unstructured.UnstructuredList, error) {
	return nil, errUnused
}
func (r *routeRecorder) Create(context.Context, schema.GroupVersionResource, string, *unstructured.Unstructured, metav1.CreateOptions) (*unstructured.Unstructured, error) {
	return nil, errUnused
}
func (r *routeRecorder) Update(context.Context, schema.GroupVersionResource, string, *unstructured.Unstructured, metav1.UpdateOptions) (*unstructured.Unstructured, error) {
	return nil, errUnused
}
func (r *routeRecorder) Delete(context.Context, schema.GroupVersionResource, string, string, metav1.DeleteOptions) error {
	return errUnused
}

var errUnused = k8serrors.NewBadRequest("routeRecorder: not used by this test")

// Completing a partial chain from another subnet keeps the existing gateway,
// so the default route must point at that gateway's LAN IP, not the new one.
func TestEnsureVpcNAT_RepairRoutesThroughExistingGateway(t *testing.T) {
	c, sim := newNATSim(t, 0)
	routes := &routeRecorder{}
	c.access = routes
	l := map[string]string{"dc-api/managed": "true", "dc-api/vpc-name": "vnet-a"}
	sim.seed(t, vpcGVR, "Vpc", "vnet-a", nil, map[string]interface{}{})
	sim.seed(t, vpcNatGatewayGVR, "VpcNatGateway", natGWName("vnet-a"), l,
		map[string]interface{}{"vpc": "vnet-a", "subnet": "subnet-a-app", "lanIp": "10.10.1.254"})
	eip := unstruct("kubeovn.io/v1", "IptablesEIP", natEIPName("vnet-a"), map[string]interface{}{})
	eip.SetLabels(l)
	eip.Object["status"] = map[string]interface{}{"ready": true, "ip": "172.22.101.70"}
	require.NoError(t, sim.dyn.Tracker().Create(iptablesEIPGVR, eip, ""))
	pod := &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "v1", "kind": "Pod",
		"metadata": map[string]interface{}{"name": "vpc-nat-gw-" + natGWName("vnet-a") + "-0", "namespace": "kube-system"},
		"status":   map[string]interface{}{"phase": "Running"},
	}}
	require.NoError(t, sim.dyn.Tracker().Create(podGVR, pod, "kube-system"))
	// Kube-OVN marks a new SNAT rule ready.
	sim.dyn.PrependReactor("create", iptablesSnatRuleGVR.Resource, func(a k8stesting.Action) (bool, runtime.Object, error) {
		obj := a.(k8stesting.CreateAction).GetObject().(*unstructured.Unstructured).DeepCopy()
		obj.Object["status"] = map[string]interface{}{"ready": true}
		return true, obj, sim.dyn.Tracker().Create(iptablesSnatRuleGVR, obj, "")
	})

	ip, err := c.EnsureVpcNAT(context.Background(), "vnet-a", "10.10.2.0/24", "subnet-a-db", net.ParseIP("10.10.2.254"))
	require.NoError(t, err)
	assert.Equal(t, "172.22.101.70", ip.String())
	assert.True(t, sim.exists(iptablesSnatRuleGVR, natSnatName("vnet-a")))

	routes.mu.Lock()
	defer routes.mu.Unlock()
	require.Len(t, routes.routes, 1)
	assert.Equal(t, "10.10.1.254", routes.routes[0].(map[string]interface{})["nextHopIP"])
}
