package kubeovn

import (
	"context"
	"net"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	k8stesting "k8s.io/client-go/testing"
)

// An operator can supply the external network as an underlay Subnet - the
// external IP pool - instead of letting dc-api create "ovn-vpc-external-network".
// dc-api must then create nothing, check that the Subnet's chain (Vlan,
// ProviderNetwork, NAD) is whole, and name that Subnet on every NAT gateway and
// EIP. Otherwise kube-ovn falls back to "ovn-vpc-external-network", and a
// second Subnet on the same VLAN would hand out addresses the pool already owns.

const (
	poolSubnet   = "public-pool"
	poolNAD      = "public-pool-nad"
	poolProvider = poolNAD + ".kube-system.ovn"
)

// poolObjects is an operator-managed external network: ProviderNetwork, Vlan,
// NAD and the underlay Subnet that uses them.
func poolObjects() []seeded {
	nad := unstruct("k8s.cni.cncf.io/v1", "NetworkAttachmentDefinition", poolNAD, nil)
	nad.SetNamespace("kube-system")
	return []seeded{
		{providerNetworkGVR, unstruct("kubeovn.io/v1", "ProviderNetwork", "provider-net",
			map[string]interface{}{"defaultInterface": "eth9"})},
		{vlanGVR, unstruct("kubeovn.io/v1", "Vlan", "vlan100",
			map[string]interface{}{"id": int64(100), "provider": "provider-net"})},
		{nadGVR, nad},
		{subnetGVR, unstruct("kubeovn.io/v1", "Subnet", poolSubnet, map[string]interface{}{
			"cidrBlock":  "198.51.100.0/25",
			"gateway":    "198.51.100.126",
			"vlan":       "vlan100",
			"provider":   poolProvider,
			"excludeIps": []interface{}{"198.51.100.126"},
		})},
	}
}

func poolCfg() ExternalNetworkConfig {
	return ExternalNetworkConfig{
		ProviderNetwork: "provider-net",
		VlanName:        "vlan100",
		Subnet:          poolSubnet,
	}
}

func TestBootstrap_AdoptsExternalSubnet(t *testing.T) {
	c, dyn := newFakeClient(poolObjects()...)
	c.WithExternalNetwork(poolCfg())

	require.NoError(t, c.EnsureExternalNetworkBootstrap(context.Background()))

	subs, err := dyn.Resource(subnetGVR).List(context.Background(), listAll())
	require.NoError(t, err)
	require.Len(t, subs.Items, 1, "no second Subnet may be created on the pool's VLAN")
	excl, _, _ := unstructured.NestedStringSlice(subs.Items[0].Object, "spec", "excludeIps")
	assert.Equal(t, []string{"198.51.100.126"}, excl, "the operator's excludeIps must be left alone")

	nads, err := dyn.Resource(nadGVR).Namespace("kube-system").List(context.Background(), listAll())
	require.NoError(t, err)
	require.Len(t, nads.Items, 1, "no dc-api NAD may be created")

	pns, err := dyn.Resource(providerNetworkGVR).List(context.Background(), listAll())
	require.NoError(t, err)
	assert.Len(t, pns.Items, 1)
	vlans, err := dyn.Resource(vlanGVR).List(context.Background(), listAll())
	require.NoError(t, err)
	assert.Len(t, vlans.Items, 1)
}

// The ProviderNetwork and Vlan names are optional with an adopted Subnet: the
// Subnet already says which Vlan it rides.
func TestBootstrap_AdoptsExternalSubnetByNameAlone(t *testing.T) {
	c, _ := newFakeClient(poolObjects()...)
	c.WithExternalNetwork(ExternalNetworkConfig{Subnet: poolSubnet})
	require.NoError(t, c.EnsureExternalNetworkBootstrap(context.Background()))
}

func TestBootstrap_AdoptExternalSubnetFailures(t *testing.T) {
	without := func(drop string) []seeded {
		var out []seeded
		for _, s := range poolObjects() {
			if s.obj.GetKind() != drop {
				out = append(out, s)
			}
		}
		return out
	}
	withSubnet := func(mut func(spec map[string]interface{})) []seeded {
		objs := poolObjects()
		for _, s := range objs {
			if s.obj.GetKind() == "Subnet" {
				spec := s.obj.Object["spec"].(map[string]interface{})
				mut(spec)
			}
		}
		return objs
	}

	cases := []struct {
		name  string
		objs  []seeded
		cfg   func(*ExternalNetworkConfig)
		wants []string
	}{
		{"subnet missing", without("Subnet"), nil, []string{poolSubnet, "must already exist"}},
		{"subnet not on a vlan", withSubnet(func(s map[string]interface{}) { delete(s, "vlan") }), nil,
			[]string{poolSubnet, "spec.vlan"}},
		{"vlan name differs from config", poolObjects(), func(c *ExternalNetworkConfig) { c.VlanName = "vlan200" },
			[]string{"vlan100", "vlan200"}},
		{"vlan missing", without("Vlan"), nil, []string{"vlan100"}},
		{"provider network differs from config", poolObjects(), func(c *ExternalNetworkConfig) { c.ProviderNetwork = "other-net" },
			[]string{"provider-net", "other-net"}},
		{"provider network missing", without("ProviderNetwork"), nil, []string{"provider-net", "must already exist"}},
		{"provider names no NAD", withSubnet(func(s map[string]interface{}) { s["provider"] = "ovn" }), nil,
			[]string{`"ovn"`, "names no NAD"}},
		{"NAD missing", without("NetworkAttachmentDefinition"), nil, []string{"kube-system/" + poolNAD}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, _ := newFakeClient(tc.objs...)
			cfg := poolCfg()
			if tc.cfg != nil {
				tc.cfg(&cfg)
			}
			c.WithExternalNetwork(cfg)

			err := c.EnsureExternalNetworkBootstrap(context.Background())
			require.Error(t, err)
			for _, want := range tc.wants {
				assert.Contains(t, err.Error(), want)
			}
		})
	}
}

func TestNadFromProvider(t *testing.T) {
	for provider, want := range map[string][3]string{
		"pool.kube-system.ovn": {"pool", "kube-system", "ok"},
		"pool.kube-system":     {"pool", "kube-system", "ok"},
		"ovn":                  {"", "", ""},
		"pool.kube-system.x":   {"", "", ""},
		"":                     {"", "", ""},
	} {
		name, ns, ok := nadFromProvider(provider)
		assert.Equal(t, want[0], name, provider)
		assert.Equal(t, want[1], ns, provider)
		assert.Equal(t, want[2] == "ok", ok, provider)
	}
}

// New NAT gateways and EIPs must name the external subnet in use, adopted or
// dc-api's own, so kube-ovn allocates from it rather than its default.
// natChainSim returns a client whose fake cluster runs a NAT gateway pod for
// vnet-a and lets kube-ovn allocate and ready the EIP and SNAT rule.
func natChainSim(t *testing.T, cfg *ExternalNetworkConfig) (*Client, *natSim) {
	t.Helper()
	c, sim := newNATSim(t, 0)
	c.access = &routeRecorder{}
	if cfg != nil {
		c.WithExternalNetwork(*cfg)
	}
	sim.seed(t, vpcGVR, "Vpc", "vnet-a", nil, map[string]interface{}{})
	pod := &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "v1", "kind": "Pod",
		"metadata": map[string]interface{}{"name": "vpc-nat-gw-" + natGWName("vnet-a") + "-0", "namespace": "kube-system"},
		"status":   map[string]interface{}{"phase": "Running"},
	}}
	require.NoError(t, sim.dyn.Tracker().Create(podGVR, pod, "kube-system"))
	sim.dyn.PrependReactor("create", iptablesEIPGVR.Resource, func(a k8stesting.Action) (bool, runtime.Object, error) {
		obj := a.(k8stesting.CreateAction).GetObject().(*unstructured.Unstructured).DeepCopy()
		obj.Object["status"] = map[string]interface{}{"ready": true, "ip": "198.51.100.5"}
		return true, obj, sim.dyn.Tracker().Create(iptablesEIPGVR, obj, "")
	})
	sim.dyn.PrependReactor("create", iptablesSnatRuleGVR.Resource, func(a k8stesting.Action) (bool, runtime.Object, error) {
		obj := a.(k8stesting.CreateAction).GetObject().(*unstructured.Unstructured).DeepCopy()
		obj.Object["status"] = map[string]interface{}{"ready": true}
		return true, obj, sim.dyn.Tracker().Create(iptablesSnatRuleGVR, obj, "")
	})
	return c, sim
}

func externalSubnetsOf(t *testing.T, sim *natSim) (gateway []string, eip string) {
	t.Helper()
	gw, err := sim.dyn.Tracker().Get(vpcNatGatewayGVR, "", natGWName("vnet-a"))
	require.NoError(t, err)
	gateway, _, _ = unstructured.NestedStringSlice(gw.(*unstructured.Unstructured).Object, "spec", "externalSubnets")
	e, err := sim.dyn.Tracker().Get(iptablesEIPGVR, "", natEIPName("vnet-a"))
	require.NoError(t, err)
	eip, _, _ = unstructured.NestedString(e.(*unstructured.Unstructured).Object, "spec", "externalSubnet")
	return gateway, eip
}

func TestEnsureVpcNAT_NamesExternalSubnet(t *testing.T) {
	for _, tc := range []struct {
		name string
		cfg  *ExternalNetworkConfig
		want string
	}{
		{"adopted", &ExternalNetworkConfig{Subnet: poolSubnet}, poolSubnet},
		{"dc-api's own", &ExternalNetworkConfig{}, defaultExternalSubnet},
		{"no external config", nil, defaultExternalSubnet},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, sim := natChainSim(t, tc.cfg)

			ip, err := c.EnsureVpcNAT(context.Background(), "vnet-a", "10.10.1.0/24", "subnet-a-app", net.ParseIP("10.10.1.254"))
			require.NoError(t, err)
			assert.Equal(t, "198.51.100.5", ip.String())

			gw, eip := externalSubnetsOf(t, sim)
			assert.Equal(t, []string{tc.want}, gw)
			assert.Equal(t, tc.want, eip)
		})
	}
}

// A gateway left without its EIP (a partial chain) is completed with an EIP
// from the subnet the gateway pod is attached to, not the configured one: an
// EIP from another subnet would never become ready on that pod.
func TestEnsureVpcNAT_ExistingGatewayKeepsExternalSubnet(t *testing.T) {
	for _, tc := range []struct {
		name     string
		existing []interface{} // the gateway's spec.externalSubnets; nil = field unset
		want     string
	}{
		{"created before the field was set", nil, defaultExternalSubnet},
		{"created on another subnet", []interface{}{"older-pool"}, "older-pool"},
		{"created on the adopted subnet", []interface{}{poolSubnet}, poolSubnet},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, sim := natChainSim(t, &ExternalNetworkConfig{Subnet: poolSubnet})
			spec := map[string]interface{}{"vpc": "vnet-a", "lanIp": "10.10.1.254"}
			if tc.existing != nil {
				spec["externalSubnets"] = tc.existing
			}
			sim.seed(t, vpcNatGatewayGVR, "VpcNatGateway", natGWName("vnet-a"),
				map[string]string{"dc-api/managed": "true", "dc-api/vpc-name": "vnet-a"}, spec)

			_, err := c.EnsureVpcNAT(context.Background(), "vnet-a", "10.10.1.0/24", "subnet-a-app", net.ParseIP("10.10.1.254"))
			require.NoError(t, err)

			gw, eip := externalSubnetsOf(t, sim)
			assert.Equal(t, tc.want, eip)
			if tc.existing == nil {
				assert.Empty(t, gw, "the existing gateway must not be rewritten")
			} else {
				assert.Equal(t, []string{tc.existing[0].(string)}, gw, "the existing gateway must not be rewritten")
			}
		})
	}
}
