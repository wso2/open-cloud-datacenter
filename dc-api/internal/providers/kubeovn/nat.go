// Package kubeovn — nat.go
//
// F15 SNAT implementation: EnsureExternalNetworkBootstrap (one-time cluster
// setup) and per-VPC EnsureVpcNAT / DeleteVpcNAT / IsVpcNATPresent.
//
// IMPORTANT — cluster-CNI compatibility note:
// This SNAT operates strictly at the VPC router boundary. Traffic from RKE2
// cluster pods (Cilium, Calico, or any user-provided CNI) is VXLAN-encapped by
// the cluster CNI before it reaches the VM's KubeOVN NIC. The outer source IP
// that the SNAT rule sees is always the VM's KubeOVN IP, never a pod IP. This
// means whatever CNI a tenant chooses is completely opaque to F15 — swapping
// cluster CNIs does not affect SNAT behaviour and this code must never reference
// or depend on any cluster CNI configuration.
//
// Recipe reference: memory/project_f15_recipe.md (proven 2026-05-11).
// Three hard-coded gotchas from the recipe are called out inline:
//  1. The external subnet dc-api creates is named "ovn-vpc-external-network",
//     the name kube-ovn assumes when a gateway or EIP names none. An adopted
//     subnet (ExternalNetworkConfig.Subnet) keeps its own name, and dc-api
//     names it on every gateway and EIP instead.
//  2. Subnet provider must be 3-dot-segment: <name>.<ns>.ovn.
//  3. VPC 0.0.0.0/0 route is YOUR responsibility; merge, don't overwrite.
package kubeovn

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sort"
	"strings"
	"time"

	"github.com/rs/zerolog/log"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

// ── GVRs for the VPC NAT resources ────────────────────────────────────────────
//
// All verified against KubeOVN v1.15 on a development cluster (2026-05-11):
//
//	kubectl get crd | grep -E 'iptables|vpcnatgw|providernetwork|vlan'
var (
	providerNetworkGVR  = schema.GroupVersionResource{Group: "kubeovn.io", Version: "v1", Resource: "provider-networks"}
	vlanGVR             = schema.GroupVersionResource{Group: "kubeovn.io", Version: "v1", Resource: "vlans"}
	vpcNatGatewayGVR    = schema.GroupVersionResource{Group: "kubeovn.io", Version: "v1", Resource: "vpc-nat-gateways"}
	iptablesEIPGVR      = schema.GroupVersionResource{Group: "kubeovn.io", Version: "v1", Resource: "iptables-eips"}
	iptablesSnatRuleGVR = schema.GroupVersionResource{Group: "kubeovn.io", Version: "v1", Resource: "iptables-snat-rules"}
	podGVR              = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
)

// ExternalNetworkConfig holds the external network parameters passed from
// config.Config into the kubeovn client. Set via WithExternalNetwork().
//
// KubeOVN's IPAM owns IP allocation on the external subnet — we don't manage
// a pool ourselves. ReservedIPs lists IPs already in use by infra (host NICs,
// ingress LB, etc.) that KubeOVN must NOT hand out.
type ExternalNetworkConfig struct {
	Bridge      string   // host bridge name, e.g. "mgmt-br"
	CIDR        string   // e.g. "192.168.10.0/24"
	Gateway     string   // e.g. "192.168.10.254"
	ReservedIPs []string // IPs/ranges to exclude from KubeOVN's IPAM (host nodes, LBs, etc.)
	VLANID      int

	// ProviderNetwork and VlanName adopt an SDN that dc-api does not own —
	// e.g. Harvester's bundled kubeovn-operator Addon, which ships its own
	// ProviderNetwork bound to a dedicated NIC. When either is set, dc-api
	// REFERENCES that object and does not create it, leaving its spec alone.
	// Empty keeps the original behaviour: derive the name and create it.
	ProviderNetwork string // existing ProviderNetwork, e.g. "provider-net"
	VlanName        string // existing Vlan, e.g. "vlan100"

	// ClusterNetwork sets the external NAD's Harvester clusternetwork label
	// explicitly. Empty keeps the legacy derive-from-Bridge behaviour.
	ClusterNetwork string

	// Subnet adopts an existing external Subnet - an underlay on a Vlan, with
	// its NAD - that the operator manages as the external IP pool. When set,
	// dc-api creates no ProviderNetwork, Vlan, NAD or Subnet: it verifies the
	// existing ones and names this Subnet on every VpcNatGateway and
	// IptablesEIP. Bridge, CIDR, Gateway, ReservedIPs, VLANID and
	// ClusterNetwork are then unused; the Subnet's own spec is the source of
	// truth. Empty keeps the create-our-own behaviour.
	Subnet string
}

// defaultExternalSubnet is the external subnet dc-api creates when it does not
// adopt one, and the name kube-ovn falls back to when a VpcNatGateway or
// IptablesEIP names no external subnet.
const defaultExternalSubnet = "ovn-vpc-external-network"

// externalSubnetName returns the Subnet NAT gateways and EIPs attach to.
func (c *Client) externalSubnetName() string {
	if c.extNet != nil && c.extNet.Subnet != "" {
		return c.extNet.Subnet
	}
	return defaultExternalSubnet
}

// externalNet is stored on the Client after WithExternalNetwork() is called.
// nil means F15 bootstrap has not been configured (old code path / non-kubeovn
// provider tests).
var _ = (*ExternalNetworkConfig)(nil) // ensure type is exported

// WithExternalNetwork attaches the F15 network config to the client.
// Must be called before EnsureExternalNetworkBootstrap or EnsureVpcNAT.
func (c *Client) WithExternalNetwork(cfg ExternalNetworkConfig) {
	c.extNet = &cfg
}

// EnsureExternalNetworkBootstrap creates the one-time cluster-level resources
// needed for VpcNatGateway to function. Safe to call on every startup —
// AlreadyExists on any resource is treated as success.
//
// Objects created (all in kube-system unless noted):
//  1. ProviderNetwork — binds host bridge to KubeOVN SDN.
//  2. Vlan            — references the ProviderNetwork; id = externalVLANID.
//  3. Subnet "ovn-vpc-external-network" (cluster-scoped, no namespace) —
//     gotcha 1: name is hardcoded in kube-ovn-controller's vpc_nat_gw_eip.go.
//  4. NetworkAttachmentDefinition "ovn-vpc-external-network" in kube-system —
//     used by VpcNatGateway pods to acquire their external NIC.
//
// With ExternalNetworkConfig.Subnet set, none of these are created: the
// operator's Subnet and the Vlan, ProviderNetwork and NAD behind it are
// verified instead (adoptExternalSubnet).
func (c *Client) EnsureExternalNetworkBootstrap(ctx context.Context) error {
	if c.extNet == nil {
		return fmt.Errorf("EnsureExternalNetworkBootstrap: external network config not set — call WithExternalNetwork first")
	}
	cfg := c.extNet

	if cfg.Subnet != "" {
		return c.adoptExternalSubnet(ctx)
	}

	// 1. ProviderNetwork — adopted when the operator named an existing one,
	// otherwise derived from the bridge and created.
	providerName := cfg.ProviderNetwork
	if providerName == "" {
		providerName = bridgeToProviderName(cfg.Bridge)
		if err := c.ensureProviderNetwork(ctx, providerName, cfg.Bridge); err != nil {
			return fmt.Errorf("ensure external network bootstrap: provider network: %w", err)
		}
	} else {
		if err := c.assertExists(ctx, providerNetworkGVR, providerName); err != nil {
			return fmt.Errorf("ensure external network bootstrap: adopt provider network: %w", err)
		}
		log.Info().Str("providerNetwork", providerName).Msg("kubeovn: adopting externally-managed ProviderNetwork")
	}

	// 2. Vlan — same rule.
	vlanName := cfg.VlanName
	if vlanName == "" {
		vlanName = fmt.Sprintf("ext-vlan-%d", cfg.VLANID)
		if err := c.ensureVlan(ctx, vlanName, providerName, cfg.VLANID); err != nil {
			return fmt.Errorf("ensure external network bootstrap: vlan: %w", err)
		}
	} else {
		// Verify spec.provider, NOT spec.id. With an adopted Vlan, KubeOVN uses
		// that Vlan's own id, so requiring it to equal cfg.VLANID would reject
		// valid setups. spec.provider does matter: KubeOVN binds the Vlan to
		// the ProviderNetwork it names, and Subnet validation does not catch a
		// mismatch - traffic would ride the wrong uplink with nothing to show
		// for it.
		vlan, err := c.dynamic.Resource(vlanGVR).Get(ctx, vlanName, metav1.GetOptions{})
		if err != nil {
			if k8serrors.IsNotFound(err) {
				return fmt.Errorf("ensure external network bootstrap: adopt vlan: vlans %q not found — it must already exist when configured for adoption", vlanName)
			}
			return fmt.Errorf("ensure external network bootstrap: adopt vlan: get %q: %w", vlanName, err)
		}
		gotProvider, _, _ := unstructured.NestedString(vlan.Object, "spec", "provider")
		if gotProvider != providerName {
			return fmt.Errorf(
				"ensure external network bootstrap: adopted Vlan %q has spec.provider %q but the provider network in use is %q — point DCAPI_VPC_EXTERNAL_VLAN_NAME at a Vlan on that provider network",
				vlanName, gotProvider, providerName)
		}
		vlanID, _, _ := unstructured.NestedInt64(vlan.Object, "spec", "id")
		log.Info().Str("vlan", vlanName).Int64("id", vlanID).Str("providerNetwork", providerName).
			Msg("kubeovn: adopting externally-managed Vlan")
	}

	// 3. NAD in kube-system — MUST exist before the Subnet because Harvester's
	// network webhook validates that the NAD exists when a kube-ovn Subnet with
	// the same name is created. Without this ordering the Subnet create fails
	// with "nad ovn-vpc-external-network not created in namespace kube-system".
	// gotcha 2: provider must be 3-dot-segment "<name>.kube-system.ovn"
	nadProvider := "ovn-vpc-external-network.kube-system.ovn"
	if err := c.ensureExternalNAD(ctx, nadProvider); err != nil {
		return fmt.Errorf("ensure external network bootstrap: NAD: %w", err)
	}

	// 4. Subnet "ovn-vpc-external-network" (HARDCODED — gotcha 1)
	// excludeIps covers the gateway IP plus any operator-reserved IPs (host
	// nodes, ingress LB, etc.) — everything else in the CIDR is free for
	// KubeOVN's IPAM to allocate to gateway pod NICs and IptablesEIPs.
	exclIPs := buildExcludeIPs(cfg.Gateway, cfg.ReservedIPs)
	if err := c.ensureExternalSubnet(ctx, providerName, cfg.CIDR, cfg.Gateway, vlanName, exclIPs); err != nil {
		return fmt.Errorf("ensure external network bootstrap: external subnet: %w", err)
	}

	log.Info().Str("bridge", cfg.Bridge).Str("cidr", cfg.CIDR).Msg("kubeovn: external network bootstrap complete")
	return nil
}

// EnsureVpcNAT idempotently provisions the per-VPC SNAT chain:
// VpcNatGateway → IptablesEIP (auto-allocated by KubeOVN) → IptablesSnatRule
// → VPC default route. Returns the EIP address that KubeOVN assigned, so the
// caller can persist it on the VNet row for display.
//
// Parameters:
//   - vpcName         : KubeOVN Vpc CRD name (the BackendUID from the DB row)
//   - tenantSubnetCIDR: tenant subnet CIDR, e.g. "192.168.1.0/24"
//   - tenantSubnetName: KubeOVN Subnet CRD name (the subnet BackendUID)
//   - lanIP           : unused IP inside the tenant subnet for the gateway's LAN NIC
//
// We deliberately do NOT pass an EIP IP — IptablesEIP.spec.v4ip is omitted so
// KubeOVN's IPAM picks one from the external subnet (avoiding the collision
// we'd have if we picked one in parallel with the gateway pod NIC allocation).
func (c *Client) EnsureVpcNAT(
	ctx context.Context,
	vpcName string,
	tenantSubnetCIDR string,
	tenantSubnetName string,
	lanIP net.IP,
) (net.IP, error) {
	gwName := natGWName(vpcName)
	eipName := natEIPName(vpcName)
	snatName := natSnatName(vpcName)

	// ── 1. VpcNatGateway ─────────────────────────────────────────────────────
	gw := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "kubeovn.io/v1",
			"kind":       "VpcNatGateway",
			"metadata": map[string]interface{}{
				"name": gwName,
				"labels": map[string]interface{}{
					"dc-api/managed":  "true",
					"dc-api/vpc-name": vpcName,
				},
			},
			"spec": map[string]interface{}{
				"vpc":    vpcName,
				"subnet": tenantSubnetName,
				"lanIp":  lanIP.String(),
				// Named explicitly so an adopted external subnet is used; kube-ovn
				// derives the gateway's external NAD from this Subnet's provider.
				"externalSubnets": []interface{}{c.externalSubnetName()},
			},
		},
	}
	// The default route must point at the LAN IP the gateway actually holds.
	// An existing gateway keeps the one it was created with, which differs
	// from lanIP when a partial chain is completed from another subnet.
	routeIP := lanIP
	// Likewise the EIP must come from the external subnet the gateway pod has
	// a NIC on, which for an existing gateway is the one it was created with.
	extSubnet := c.externalSubnetName()
	if _, err := c.dynamic.Resource(vpcNatGatewayGVR).Create(ctx, gw, metav1.CreateOptions{}); err != nil {
		if !k8serrors.IsAlreadyExists(err) {
			return nil, fmt.Errorf("ensure vpc nat: create VpcNatGateway %q: %w", gwName, err)
		}
		log.Debug().Str("gw", gwName).Msg("kubeovn: VpcNatGateway already exists — skipping create")
		existingIP, existingExt, err := c.gatewayLanIPAndExternalSubnet(ctx, gwName)
		if err != nil {
			return nil, fmt.Errorf("ensure vpc nat: read VpcNatGateway %q: %w", gwName, err)
		}
		if existingIP != nil && !existingIP.Equal(lanIP) {
			log.Info().Str("gw", gwName).Stringer("lan_ip", existingIP).Stringer("requested_lan_ip", lanIP).
				Msg("kubeovn: existing VpcNatGateway keeps its LAN IP; routing through it")
			routeIP = existingIP
		}
		if existingExt != extSubnet {
			log.Warn().Str("gw", gwName).Str("external_subnet", existingExt).Str("configured_external_subnet", extSubnet).
				Msg("kubeovn: existing VpcNatGateway keeps its external subnet; its EIP comes from that subnet")
			extSubnet = existingExt
		}
	}

	// ── 2. Wait for NatGateway pod to be Running ──────────────────────────────
	podName := "vpc-nat-gw-" + gwName + "-0"
	if err := c.waitForPodRunning(ctx, "kube-system", podName, 90*time.Second); err != nil {
		return nil, fmt.Errorf("ensure vpc nat: wait for gateway pod %q: %w", podName, err)
	}

	// ── 3. IptablesEIP (spec.v4ip omitted — KubeOVN auto-allocates) ──────────
	eipObj := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "kubeovn.io/v1",
			"kind":       "IptablesEIP",
			"metadata": map[string]interface{}{
				"name": eipName,
				"labels": map[string]interface{}{
					"dc-api/managed":  "true",
					"dc-api/vpc-name": vpcName,
				},
			},
			"spec": map[string]interface{}{
				"natGwDp": gwName,
				// Must match the gateway's external subnet: kube-ovn allocates the
				// EIP from this Subnet, not from the gateway's.
				"externalSubnet": extSubnet,
				// v4ip intentionally omitted — KubeOVN picks an unused IP from the
				// external subnet (status.ip after ready). Removes the parallel-
				// allocator collision we'd hit if dc-api picked too.
			},
		},
	}
	if _, err := c.dynamic.Resource(iptablesEIPGVR).Create(ctx, eipObj, metav1.CreateOptions{}); err != nil {
		if !k8serrors.IsAlreadyExists(err) {
			return nil, fmt.Errorf("ensure vpc nat: create IptablesEIP %q: %w", eipName, err)
		}
		log.Debug().Str("eip", eipName).Msg("kubeovn: IptablesEIP already exists — skipping create")
	}

	// ── 4. Wait for EIP ready and read the assigned IP ───────────────────────
	if err := c.waitForEIPReady(ctx, eipName, 2*time.Minute); err != nil {
		return nil, fmt.Errorf("ensure vpc nat: wait for IptablesEIP %q ready: %w", eipName, err)
	}
	assignedIP, err := c.readEIPAssignedIP(ctx, eipName)
	if err != nil {
		return nil, fmt.Errorf("ensure vpc nat: read assigned IP for %q: %w", eipName, err)
	}

	// ── 5. IptablesSnatRule ───────────────────────────────────────────────────
	snat := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "kubeovn.io/v1",
			"kind":       "IptablesSnatRule",
			"metadata": map[string]interface{}{
				"name": snatName,
				"labels": map[string]interface{}{
					"dc-api/managed":  "true",
					"dc-api/vpc-name": vpcName,
				},
			},
			"spec": map[string]interface{}{
				"eip":          eipName,
				"internalCIDR": tenantSubnetCIDR,
			},
		},
	}
	if _, err := c.dynamic.Resource(iptablesSnatRuleGVR).Create(ctx, snat, metav1.CreateOptions{}); err != nil {
		if !k8serrors.IsAlreadyExists(err) {
			return nil, fmt.Errorf("ensure vpc nat: create IptablesSnatRule %q: %w", snatName, err)
		}
		log.Debug().Str("snat", snatName).Msg("kubeovn: IptablesSnatRule already exists — skipping create")
	}

	// ── 6. Wait for SNAT rule ready ───────────────────────────────────────────
	if err := c.waitForSnatReady(ctx, snatName, 2*time.Minute); err != nil {
		return nil, fmt.Errorf("ensure vpc nat: wait for IptablesSnatRule %q ready: %w", snatName, err)
	}

	// ── 7. Patch VPC default route (gotcha 3: merge, don't overwrite) ─────────
	// KubeOVN does NOT auto-add 0.0.0.0/0 when a VpcNatGateway is created.
	// Without this route, packets from the tenant subnet cannot reach the gateway.
	if err := c.ensureVPCDefaultRoute(ctx, vpcName, routeIP.String()); err != nil {
		return nil, fmt.Errorf("ensure vpc nat: patch VPC default route for %q: %w", vpcName, err)
	}

	log.Info().
		Str("vpc", vpcName).
		Str("eip", assignedIP.String()).
		Str("lan_ip", routeIP.String()).
		Msg("kubeovn: VPC NAT provisioned")
	return assignedIP, nil
}

// How long DeleteVpcNAT waits for each NAT object to go, and how often it
// checks. Vars so tests can shorten them.
var (
	natDeleteStepTimeout = 60 * time.Second
	natDeletePoll        = 2 * time.Second
)

// errVPCRecreated stops an orphan sweep whose VPC came back mid-sweep.
var errVPCRecreated = errors.New("the VPC exists again")

// DeleteVpcNAT removes all per-VPC NAT resources in reverse order and strips
// the 0.0.0.0/0 default route from the VPC's staticRoutes.
//
// Each object is gone before the next is deleted. Kube-OVN's admission webhook
// refuses to delete an EIP while a SNAT rule uses it, and a gateway while an
// EIP uses it, and both rules and EIPs leave through a finalizer. Deleting
// them back to back leaked the gateway and its external address.
//
// Idempotent: objects that are already gone are skipped. Returns an error if
// an object is still there after natDeleteStepTimeout; the caller must not
// treat the NAT as removed.
func (c *Client) DeleteVpcNAT(ctx context.Context, vpcName string) error {
	return c.deleteVpcNAT(ctx, vpcName, nil, false)
}

// deleteVpcNAT is DeleteVpcNAT with a check that runs before each object is
// deleted; a non-nil result stops the delete. With ownedOnly, an object that
// lacks dc-api's labels for vpcName is left in place and reported.
func (c *Client) deleteVpcNAT(ctx context.Context, vpcName string, beforeEach func(context.Context) error, ownedOnly bool) error {
	// ── 1. Remove VPC default route FIRST (gotcha 3) ─────────────────────────
	// Remove before deleting the gateway so the controller doesn't enter a
	// confused state where the route target disappears before the route does.
	// The check also runs here, so a sweep never edits a recreated VPC.
	if beforeEach != nil {
		if err := beforeEach(ctx); err != nil {
			return fmt.Errorf("delete vpc nat: %w", err)
		}
	}
	if err := c.removeVPCDefaultRoute(ctx, vpcName); err != nil {
		log.Warn().Err(err).Str("vpc", vpcName).Msg("kubeovn: failed to remove VPC default route during NAT delete; continuing")
	}

	// ── 2-4. SNAT rule, then EIP, then gateway ───────────────────────────────
	steps := []struct {
		gvr  schema.GroupVersionResource
		kind string
		name string
	}{
		{iptablesSnatRuleGVR, "IptablesSnatRule", natSnatName(vpcName)},
		{iptablesEIPGVR, "IptablesEIP", natEIPName(vpcName)},
		{vpcNatGatewayGVR, "VpcNatGateway", natGWName(vpcName)},
	}
	owner := ""
	if ownedOnly {
		owner = vpcName
	}
	var notOwned []string
	for _, st := range steps {
		if beforeEach != nil {
			if err := beforeEach(ctx); err != nil {
				return fmt.Errorf("delete vpc nat: %w", err)
			}
		}
		err := c.deleteAndWaitGone(ctx, st.gvr, st.name, owner)
		if errors.Is(err, errNotOwned) {
			notOwned = append(notOwned, fmt.Sprintf("%s %q", st.kind, st.name))
			continue
		}
		if err != nil {
			return fmt.Errorf("delete vpc nat: %s %q: %w", st.kind, st.name, err)
		}
	}
	if len(notOwned) > 0 {
		return fmt.Errorf("delete vpc nat: left in place, without dc-api's labels: %s", strings.Join(notOwned, ", "))
	}

	log.Info().Str("vpc", vpcName).Msg("kubeovn: VPC NAT resources deleted")
	return nil
}

// errNotOwned marks an object deleteAndWaitGone left because it lacks
// dc-api's labels for the VPC being swept.
var errNotOwned = errors.New("not labelled as dc-api's")

// ownsNAT reports whether obj carries the labels EnsureVpcNAT sets for vpc.
func ownsNAT(obj *unstructured.Unstructured, vpc string) bool {
	l := obj.GetLabels()
	return l["dc-api/managed"] == "true" && l["dc-api/vpc-name"] == vpc
}

// deleteAndWaitGone deletes a cluster-scoped object and returns once it no
// longer exists. A refused delete is retried until the deadline, since
// Kube-OVN's webhook can still see an object that was removed a moment ago.
// If owner is set, an object without dc-api's labels for that VPC is not
// deleted and errNotOwned is returned. Each delete is pinned to the UID just
// read, so an object replaced in between is checked again first.
func (c *Client) deleteAndWaitGone(ctx context.Context, gvr schema.GroupVersionResource, name, owner string) error {
	ri := c.dynamic.Resource(gvr)
	deadline := time.Now().Add(natDeleteStepTimeout)
	var lastErr error
	for {
		obj, err := ri.Get(ctx, name, metav1.GetOptions{})
		switch {
		case k8serrors.IsNotFound(err):
			return nil
		case err != nil:
			lastErr = err
		case owner != "" && !ownsNAT(obj, owner):
			return errNotOwned
		case obj.GetDeletionTimestamp() == nil:
			uid := obj.GetUID()
			opts := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}}
			if err := ri.Delete(ctx, name, opts); err != nil && !k8serrors.IsNotFound(err) {
				lastErr = err
			}
		}
		if time.Now().After(deadline) {
			if lastErr != nil {
				return fmt.Errorf("still present after %s: %w", natDeleteStepTimeout, lastErr)
			}
			return fmt.Errorf("still present after %s", natDeleteStepTimeout)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(natDeletePoll):
		}
	}
}

// SweepOrphanedVpcNAT removes the NAT objects dc-api created for VPCs that no
// longer exist, and returns the names of those VPCs. Only objects labelled
// dc-api/managed with a matching dc-api/vpc-name are deleted, so NAT objects
// made by anyone else are never touched, even at a name dc-api would use.
//
// A NAT chain is created after its VPC and deleted before it, so one whose VPC
// is gone is left over from a failed or interrupted delete. The VPC is checked
// again before each object is deleted, in case a VNet of the same name is
// being created.
func (c *Client) SweepOrphanedVpcNAT(ctx context.Context) ([]string, error) {
	vpcs := map[string]struct{}{}
	for _, gvr := range []schema.GroupVersionResource{vpcNatGatewayGVR, iptablesEIPGVR, iptablesSnatRuleGVR} {
		list, err := c.dynamic.Resource(gvr).List(ctx, metav1.ListOptions{
			LabelSelector: "dc-api/managed=true,dc-api/vpc-name",
		})
		if err != nil {
			return nil, fmt.Errorf("sweep vpc nat: list %s: %w", gvr.Resource, err)
		}
		for _, it := range list.Items {
			if v := it.GetLabels()["dc-api/vpc-name"]; v != "" {
				vpcs[v] = struct{}{}
			}
		}
	}
	names := make([]string, 0, len(vpcs))
	for v := range vpcs {
		names = append(names, v)
	}
	sort.Strings(names)

	var swept []string
	var errs []error
	for _, vpc := range names {
		vpcGone := func(ctx context.Context) error {
			_, err := c.dynamic.Resource(vpcGVR).Get(ctx, vpc, metav1.GetOptions{})
			switch {
			case k8serrors.IsNotFound(err):
				return nil
			case err != nil:
				return fmt.Errorf("get vpc %q: %w", vpc, err)
			default:
				return errVPCRecreated
			}
		}
		if err := vpcGone(ctx); err != nil {
			if !errors.Is(err, errVPCRecreated) {
				errs = append(errs, err)
			}
			continue
		}
		if err := c.deleteVpcNAT(ctx, vpc, vpcGone, true); err != nil {
			if !errors.Is(err, errVPCRecreated) {
				errs = append(errs, fmt.Errorf("vpc %q: %w", vpc, err))
			}
			continue
		}
		swept = append(swept, vpc)
	}
	return swept, errors.Join(errs...)
}

// RunNATSweep runs SweepOrphanedVpcNAT now and then every interval until ctx
// ends.
func (c *Client) RunNATSweep(ctx context.Context, interval time.Duration) {
	for {
		swept, err := c.SweepOrphanedVpcNAT(ctx)
		if len(swept) > 0 {
			log.Info().Strs("vpcs", swept).Msg("kubeovn: removed NAT objects left by deleted VPCs")
		}
		if err != nil && ctx.Err() == nil {
			log.Warn().Err(err).Msg("kubeovn: NAT sweep incomplete; will retry")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}

// gatewayLanIPAndExternalSubnet returns the LAN IP an existing VpcNatGateway
// was created with (nil if its spec has none) and the external subnet its pod
// is attached to.
func (c *Client) gatewayLanIPAndExternalSubnet(ctx context.Context, gwName string) (net.IP, string, error) {
	obj, err := c.dynamic.Resource(vpcNatGatewayGVR).Get(ctx, gwName, metav1.GetOptions{})
	if err != nil {
		return nil, "", err
	}
	s, _, _ := unstructured.NestedString(obj.Object, "spec", "lanIp")
	// kube-ovn uses the first entry and falls back to its default name when
	// the list is empty, as gateways created before it was set have it.
	ext := defaultExternalSubnet
	if subnets, _, _ := unstructured.NestedStringSlice(obj.Object, "spec", "externalSubnets"); len(subnets) > 0 && subnets[0] != "" {
		ext = subnets[0]
	}
	return net.ParseIP(s), ext, nil
}

// WaitVpcNATPodsGone polls kube-system until all StatefulSet pods for the VPC's
// NAT gateway are gone, or until timeout expires.
//
// KubeOVN's VpcNatGateway controller creates a StatefulSet named
// "vpc-nat-gw-<gwName>". The pods carry the label "app=vpc-nat-gw-<gwName>".
// We use this label selector rather than a pod-name prefix match so that the
// function is not confused by pod restarts (a new pod after a crash would still
// match the selector, correctly blocking the subnet delete until it too is gone).
//
// Called by the subnet-delete goroutine after DeleteVpcNAT to ensure the
// gateway pod's Multus secondary NIC (which holds a KubeOVN LSP on the tenant
// subnet) is released before the subnet CRD delete. Idempotent: returns nil
// immediately if no matching pods exist.
func (c *Client) WaitVpcNATPodsGone(ctx context.Context, vpcUID string, timeout time.Duration) error {
	gwName := natGWName(vpcUID)
	selector := fmt.Sprintf("app=vpc-nat-gw-%s", gwName)
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		list, err := c.dynamic.Resource(podGVR).Namespace("kube-system").List(ctx, metav1.ListOptions{
			LabelSelector: selector,
		})
		if err == nil && len(list.Items) == 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
	return fmt.Errorf("wait vpc nat pods gone: pods matching %q in kube-system still present after %s", selector, timeout)
}

// IsVpcNATPresent returns true if the VpcNatGateway, IptablesEIP and
// IptablesSnatRule all exist. Used by the startup backfill and the subnet
// handler to skip VPCs that are already fully provisioned; a partial chain,
// such as one an interrupted delete left, reports false so EnsureVpcNAT
// completes it.
func (c *Client) IsVpcNATPresent(ctx context.Context, vpcName string) (bool, error) {
	gwName := natGWName(vpcName)
	_, err := c.dynamic.Resource(vpcNatGatewayGVR).Get(ctx, gwName, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check vpc nat present (%s): get VpcNatGateway: %w", gwName, err)
	}

	eipName := natEIPName(vpcName)
	_, err = c.dynamic.Resource(iptablesEIPGVR).Get(ctx, eipName, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check vpc nat present (%s): get IptablesEIP: %w", eipName, err)
	}

	snatName := natSnatName(vpcName)
	_, err = c.dynamic.Resource(iptablesSnatRuleGVR).Get(ctx, snatName, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check vpc nat present (%s): get IptablesSnatRule: %w", snatName, err)
	}

	return true, nil
}

// ── Bootstrap helpers ─────────────────────────────────────────────────────────

// assertExists fails fast when an adopted object is missing. Adoption is a
// deliberate operator choice, so a typo'd or not-yet-created name must surface
// as a startup error rather than silently leaving the external network
// half-wired — the Subnet create that follows would fail with a far less
// obvious message.
func (c *Client) assertExists(ctx context.Context, gvr schema.GroupVersionResource, name string) error {
	if _, err := c.dynamic.Resource(gvr).Get(ctx, name, metav1.GetOptions{}); err != nil {
		if k8serrors.IsNotFound(err) {
			return fmt.Errorf("%s %q not found — it must already exist when configured for adoption", gvr.Resource, name)
		}
		return fmt.Errorf("get %s %q: %w", gvr.Resource, name, err)
	}
	return nil
}

func (c *Client) ensureProviderNetwork(ctx context.Context, name, bridge string) error {
	obj := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "kubeovn.io/v1",
			"kind":       "ProviderNetwork",
			"metadata": map[string]interface{}{
				"name": name,
				"labels": map[string]interface{}{
					"dc-api/managed": "true",
				},
			},
			"spec": map[string]interface{}{
				"defaultInterface": bridge,
			},
		},
	}
	_, err := c.dynamic.Resource(providerNetworkGVR).Create(ctx, obj, metav1.CreateOptions{})
	if err != nil && !k8serrors.IsAlreadyExists(err) {
		return fmt.Errorf("create ProviderNetwork %q: %w", name, err)
	}
	return nil
}

func (c *Client) ensureVlan(ctx context.Context, name, providerName string, vlanID int) error {
	obj := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "kubeovn.io/v1",
			"kind":       "Vlan",
			"metadata": map[string]interface{}{
				"name": name,
				"labels": map[string]interface{}{
					"dc-api/managed": "true",
				},
			},
			"spec": map[string]interface{}{
				// int64, NOT int. Unstructured content is restricted to the
				// JSON-compatible set, and runtime.DeepCopyJSON panics on a
				// plain int ("cannot deep copy int") — which DeepCopyObject
				// calls on every client-side copy of this object.
				"id":       int64(vlanID),
				"provider": providerName,
			},
		},
	}
	_, err := c.dynamic.Resource(vlanGVR).Create(ctx, obj, metav1.CreateOptions{})
	if err != nil && !k8serrors.IsAlreadyExists(err) {
		return fmt.Errorf("create Vlan %q: %w", name, err)
	}
	return nil
}

// adoptExternalSubnet verifies an operator-managed external Subnet instead of
// creating one. It must be an underlay: on a Vlan, whose ProviderNetwork
// exists, with a provider that names an existing NAD - kube-ovn attaches each
// NAT gateway's external NIC through that NAD. Any configured ProviderNetwork
// or Vlan name must match what the Subnet actually uses, so a typo fails here
// rather than as a gateway pod that never gets its external NIC.
//
// It changes nothing: the Subnet's CIDR, gateway and excludeIps stay the
// operator's.
func (c *Client) adoptExternalSubnet(ctx context.Context) error {
	cfg := c.extNet
	name := cfg.Subnet

	sub, err := c.dynamic.Resource(subnetGVR).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		if k8serrors.IsNotFound(err) {
			return fmt.Errorf("adopt external subnet: subnets %q not found — it must already exist when configured for adoption", name)
		}
		return fmt.Errorf("adopt external subnet: get %q: %w", name, err)
	}

	vlanName, _, _ := unstructured.NestedString(sub.Object, "spec", "vlan")
	if vlanName == "" {
		return fmt.Errorf("adopt external subnet: Subnet %q has no spec.vlan — the external network must be an underlay on a Vlan", name)
	}
	if cfg.VlanName != "" && cfg.VlanName != vlanName {
		return fmt.Errorf("adopt external subnet: Subnet %q is on Vlan %q but DCAPI_VPC_EXTERNAL_VLAN_NAME is %q", name, vlanName, cfg.VlanName)
	}

	vlan, err := c.dynamic.Resource(vlanGVR).Get(ctx, vlanName, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("adopt external subnet: Subnet %q is on Vlan %q, which could not be read: %w", name, vlanName, err)
	}
	providerName, _, _ := unstructured.NestedString(vlan.Object, "spec", "provider")
	if cfg.ProviderNetwork != "" && cfg.ProviderNetwork != providerName {
		return fmt.Errorf("adopt external subnet: Vlan %q is on ProviderNetwork %q but DCAPI_VPC_EXTERNAL_PROVIDER_NETWORK is %q", vlanName, providerName, cfg.ProviderNetwork)
	}
	if err := c.assertExists(ctx, providerNetworkGVR, providerName); err != nil {
		return fmt.Errorf("adopt external subnet: Vlan %q names ProviderNetwork %q: %w", vlanName, providerName, err)
	}

	provider, _, _ := unstructured.NestedString(sub.Object, "spec", "provider")
	nadName, nadNS, ok := nadFromProvider(provider)
	if !ok {
		return fmt.Errorf("adopt external subnet: Subnet %q has provider %q, which names no NAD — want <nad>.<namespace>.ovn", name, provider)
	}
	if _, err := c.dynamic.Resource(nadGVR).Namespace(nadNS).Get(ctx, nadName, metav1.GetOptions{}); err != nil {
		return fmt.Errorf("adopt external subnet: Subnet %q needs NAD %s/%s, which could not be read: %w", name, nadNS, nadName, err)
	}

	cidr, _, _ := unstructured.NestedString(sub.Object, "spec", "cidrBlock")
	gateway, _, _ := unstructured.NestedString(sub.Object, "spec", "gateway")
	log.Info().Str("subnet", name).Str("cidr", cidr).Str("gateway", gateway).
		Str("vlan", vlanName).Str("providerNetwork", providerName).Str("nad", nadNS+"/"+nadName).
		Msg("kubeovn: adopting externally-managed external subnet")

	// Switching an existing install to adoption moves no VPC: gateways and EIPs
	// made on dc-api's own subnet stay there. Say so, since that subnet keeps
	// handing out addresses on its VLAN alongside the adopted one.
	if name != defaultExternalSubnet {
		if _, err := c.dynamic.Resource(subnetGVR).Get(ctx, defaultExternalSubnet, metav1.GetOptions{}); err == nil {
			log.Warn().Str("subnet", defaultExternalSubnet).Str("adopted", name).
				Msg("kubeovn: dc-api's own external subnet still exists; NAT gateways created on it keep using it")
		}
	}
	return nil
}

// nadFromProvider parses a kube-ovn Subnet provider into the NAD it names,
// the same way kube-ovn does: "<name>.<namespace>.ovn" or "<name>.<namespace>".
func nadFromProvider(provider string) (name, namespace string, ok bool) {
	fields := strings.Split(provider, ".")
	switch {
	case len(fields) == 3 && fields[2] == "ovn":
		return fields[0], fields[1], true
	case len(fields) == 2:
		return fields[0], fields[1], true
	}
	return "", "", false
}

// ensureExternalSubnet creates (or verifies existence of) the cluster-scoped
// Subnet named "ovn-vpc-external-network".
//
// Gotcha 1: name is HARDCODED — kube-ovn-controller's vpc_nat_gw_eip.go reads
// this exact name to attach NatGateway pods to the external network.
// Gotcha 2: provider must be "ovn-vpc-external-network.kube-system.ovn"
// (3 dot-segments). Harvester's webhook rejects 2-segment providers.
func (c *Client) ensureExternalSubnet(ctx context.Context, providerName, cidr, gateway, vlanName string, excludeIPs []string) error {
	const subnetName = "ovn-vpc-external-network"                  // HARDCODED — gotcha 1
	const nadProvider = "ovn-vpc-external-network.kube-system.ovn" // HARDCODED — gotcha 2

	excl := make([]interface{}, len(excludeIPs))
	for i, ip := range excludeIPs {
		excl[i] = ip
	}

	obj := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "kubeovn.io/v1",
			"kind":       "Subnet",
			"metadata": map[string]interface{}{
				"name": subnetName,
				"labels": map[string]interface{}{
					"dc-api/managed": "true",
				},
			},
			"spec": map[string]interface{}{
				"protocol":   "IPv4",
				"provider":   nadProvider,
				"cidrBlock":  cidr,
				"gateway":    gateway,
				"vlan":       vlanName,
				"excludeIps": excl,
				// This subnet is used ONLY by VpcNatGateway pods in kube-system.
				// No tenant namespaces are listed here.
				"namespaces": []interface{}{"kube-system"},
			},
		},
	}
	// Check existence by Get first — Harvester's network webhook returns a
	// non-AlreadyExists error ("subnet is using the provider already") when the
	// Subnet exists, which our IsAlreadyExists check below cannot catch.
	if existing, getErr := c.dynamic.Resource(subnetGVR).Get(ctx, subnetName, metav1.GetOptions{}); getErr == nil {
		// Idempotent, but NOT unconditionally. Switching a cluster from
		// self-managed to adopted leaves this Subnet bound to the Vlan dc-api
		// made earlier (ext-vlan-<id>), and returning early here would ignore
		// the new configuration while still logging success - leaving the old
		// ProviderNetwork contending for the same physical port, which is the
		// exact conflict adoption exists to prevent. Refuse instead: changing a
		// live Subnet's vlan re-homes every EIP on it, so an operator has to
		// decide, not us.
		gotVlan, _, _ := unstructured.NestedString(existing.Object, "spec", "vlan")
		if gotVlan != vlanName {
			return fmt.Errorf(
				"external Subnet %q already exists on vlan %q but the configuration asks for %q — delete the Subnet (and any EIPs on it) to let it be recreated, or point the configuration back at %q",
				subnetName, gotVlan, vlanName, gotVlan)
		}
		return nil
	}
	_, err := c.dynamic.Resource(subnetGVR).Create(ctx, obj, metav1.CreateOptions{})
	if err != nil && !k8serrors.IsAlreadyExists(err) {
		return fmt.Errorf("create external Subnet %q: %w", subnetName, err)
	}
	return nil
}

// ensureExternalNAD creates the NetworkAttachmentDefinition for the external
// network in kube-system. VpcNatGateway pods reference this NAD to acquire
// their external-facing NIC.
func (c *Client) ensureExternalNAD(ctx context.Context, provider string) error {
	const nadName = "ovn-vpc-external-network"
	const ns = "kube-system"

	// Derive the Harvester clusternetwork from the bridge name. Harvester's
	// convention is "<clusternetwork>-br" (e.g. mgmt-br → mgmt). If the bridge
	// doesn't follow the convention we fall back to "mgmt" — operators can
	// override by editing the label post-create if needed.
	// Explicit beats derived. The derivation only works when the bridge name
	// ends in "-br"; anything else silently falls back to "mgmt", which is a
	// coin-flip once the bridge is no longer a datapath name (adopted provider
	// network). The label must name a real Harvester ClusterNetwork.
	clusterNetwork := "mgmt"
	if c.extNet != nil && c.extNet.ClusterNetwork != "" {
		clusterNetwork = c.extNet.ClusterNetwork
	} else if c.extNet != nil && strings.HasSuffix(c.extNet.Bridge, "-br") {
		clusterNetwork = strings.TrimSuffix(c.extNet.Bridge, "-br")
	}

	nadConfig := fmt.Sprintf(
		`{"cniVersion":"0.3.1","type":"kube-ovn","server_socket":"/run/openvswitch/kube-ovn-daemon.sock","provider":%q}`,
		provider,
	)
	obj := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "k8s.cni.cncf.io/v1",
			"kind":       "NetworkAttachmentDefinition",
			"metadata": map[string]interface{}{
				"name":      nadName,
				"namespace": ns,
				"labels": map[string]interface{}{
					// Harvester's network webhook reads these BEFORE its own controller
					// labels the NAD, so they must be set at create-time. Without them,
					// the SUBNET create that follows fails with
					// "network type of nad is not kubeovn instead".
					"dc-api/managed":                         "true",
					"network.harvesterhci.io/type":           "OverlayNetwork",
					"network.harvesterhci.io/clusternetwork": clusterNetwork,
				},
			},
			"spec": map[string]interface{}{
				"config": nadConfig,
			},
		},
	}
	_, err := c.dynamic.Resource(nadGVR).Namespace(ns).Create(ctx, obj, metav1.CreateOptions{})
	if err == nil {
		return nil
	}
	if !k8serrors.IsAlreadyExists(err) {
		return fmt.Errorf("create external NAD %s/%s: %w", ns, nadName, err)
	}

	// Already present: the create was a no-op, so a changed clusternetwork
	// would otherwise be ignored in silence. Unlike the Subnet's vlan this is
	// Harvester bookkeeping rather than a datapath binding - the path is
	// Vlan -> ProviderNetwork -> NIC - so say so loudly and carry on instead of
	// refusing to start over a label.
	existing, getErr := c.dynamic.Resource(nadGVR).Namespace(ns).Get(ctx, nadName, metav1.GetOptions{})
	if getErr != nil {
		return nil // cannot compare; the NAD exists, which is what we needed
	}
	if got := existing.GetLabels()["network.harvesterhci.io/clusternetwork"]; got != clusterNetwork {
		log.Warn().
			Str("nad", ns+"/"+nadName).
			Str("existing", got).
			Str("configured", clusterNetwork).
			Msg("kubeovn: external NAD already exists with a different Harvester clusternetwork label; " +
				"the configured value is NOT applied — delete the NAD to have it recreated")
	}
	return nil
}

// ── VPC default route helpers ─────────────────────────────────────────────────

// ensureVPCDefaultRoute adds a 0.0.0.0/0 staticRoute pointing to lanIP on the
// VPC, merging with any existing routes (gotcha 3 — peering routes must be
// preserved). Idempotent: if a default route with the same nextHopIP already
// exists it is not duplicated.
func (c *Client) ensureVPCDefaultRoute(ctx context.Context, vpcName, lanIP string) error {
	vpc, err := c.dynamic.Resource(vpcGVR).Get(ctx, vpcName, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("get vpc %q: %w", vpcName, err)
	}

	existing, _, _ := unstructured.NestedSlice(vpc.Object, "spec", "staticRoutes")

	// Check if the default route via this lanIP already exists.
	for _, e := range existing {
		m, ok := e.(map[string]interface{})
		if !ok {
			continue
		}
		if cidr, _ := m["cidr"].(string); cidr == "0.0.0.0/0" {
			if nh, _ := m["nextHopIP"].(string); nh == lanIP {
				return nil // already present — idempotent
			}
		}
	}

	// Remove any stale 0.0.0.0/0 route (e.g. leftover from a failed previous
	// provision attempt with a different lanIP). Preserve everything else.
	filtered := make([]interface{}, 0, len(existing))
	for _, e := range existing {
		m, ok := e.(map[string]interface{})
		if !ok {
			filtered = append(filtered, e)
			continue
		}
		if cidr, _ := m["cidr"].(string); cidr == "0.0.0.0/0" {
			// Remove the old default route; we will add the correct one below.
			continue
		}
		filtered = append(filtered, e)
	}

	// Append the new default route into the MAIN route table (empty string).
	// KubeOVN's routeTable field is the destination table name — a route in a
	// named table is only consulted via policy routing, not for normal traffic.
	// Yesterday's spike confirmed: main table is what makes traffic flow.
	// We identify the route for deletion by (cidr=0.0.0.0/0, nextHopIP=lanIP).
	filtered = append(filtered, map[string]interface{}{
		"cidr":       "0.0.0.0/0",
		"nextHopIP":  lanIP,
		"policy":     "policyDst",
		"routeTable": "",
	})

	return c.patchVPCStaticRoutes(ctx, vpcName, filtered)
}

// removeVPCDefaultRoute removes any 0.0.0.0/0 route from the VPC's static
// routes, preserving everything else (peering routes etc.) Tenant VPCs are
// fully managed by dc-api in F15 v1, so we treat any 0.0.0.0/0 as ours.
// Idempotent — safe to call when no such route exists.
func (c *Client) removeVPCDefaultRoute(ctx context.Context, vpcName string) error {
	vpc, err := c.dynamic.Resource(vpcGVR).Get(ctx, vpcName, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return nil // VPC already gone
	}
	if err != nil {
		return fmt.Errorf("get vpc %q: %w", vpcName, err)
	}

	existing, _, _ := unstructured.NestedSlice(vpc.Object, "spec", "staticRoutes")
	filtered := make([]interface{}, 0, len(existing))
	for _, e := range existing {
		m, ok := e.(map[string]interface{})
		if !ok {
			filtered = append(filtered, e)
			continue
		}
		cidr, _ := m["cidr"].(string)
		if cidr == "0.0.0.0/0" {
			continue // remove this entry
		}
		filtered = append(filtered, e)
	}
	return c.patchVPCStaticRoutes(ctx, vpcName, filtered)
}

// ── Wait helpers ──────────────────────────────────────────────────────────────

// waitForPodRunning polls kube-system for a pod by name until it reports
// phase==Running or the timeout expires.
func (c *Client) waitForPodRunning(ctx context.Context, ns, podName string, timeout time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		obj, err := c.dynamic.Resource(podGVR).Namespace(ns).Get(ctx, podName, metav1.GetOptions{})
		if err == nil {
			phase, _, _ := unstructured.NestedString(obj.Object, "status", "phase")
			if phase == "Running" {
				return nil
			}
		}
		select {
		case <-waitCtx.Done():
			return fmt.Errorf("pod %s/%s did not reach Running within %s", ns, podName, timeout)
		case <-time.After(3 * time.Second):
		}
	}
}

// waitForEIPReady polls until IptablesEIP.status.ready == true.
func (c *Client) waitForEIPReady(ctx context.Context, eipName string, timeout time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		obj, err := c.dynamic.Resource(iptablesEIPGVR).Get(ctx, eipName, metav1.GetOptions{})
		if err == nil {
			if ready, _, _ := unstructured.NestedBool(obj.Object, "status", "ready"); ready {
				return nil
			}
		}
		select {
		case <-waitCtx.Done():
			return fmt.Errorf("IptablesEIP %q did not become ready within %s", eipName, timeout)
		case <-time.After(3 * time.Second):
		}
	}
}

// readEIPAssignedIP returns the IP that KubeOVN's IPAM assigned to the
// IptablesEIP. The status field is `.status.ip` (NOT `.status.v4ip` — that
// difference between spec and status is a KubeOVN quirk verified live on
// v1.15.4).
func (c *Client) readEIPAssignedIP(ctx context.Context, eipName string) (net.IP, error) {
	obj, err := c.dynamic.Resource(iptablesEIPGVR).Get(ctx, eipName, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get IptablesEIP %q: %w", eipName, err)
	}
	ipStr, _, _ := unstructured.NestedString(obj.Object, "status", "ip")
	if ipStr == "" {
		return nil, fmt.Errorf("IptablesEIP %q has no .status.ip — controller hasn't allocated yet", eipName)
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return nil, fmt.Errorf("IptablesEIP %q .status.ip=%q is not a valid IP", eipName, ipStr)
	}
	return ip, nil
}

// waitForSnatReady polls until IptablesSnatRule.status.ready == true.
func (c *Client) waitForSnatReady(ctx context.Context, snatName string, timeout time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		obj, err := c.dynamic.Resource(iptablesSnatRuleGVR).Get(ctx, snatName, metav1.GetOptions{})
		if err == nil {
			if ready, _, _ := unstructured.NestedBool(obj.Object, "status", "ready"); ready {
				return nil
			}
		}
		select {
		case <-waitCtx.Done():
			return fmt.Errorf("IptablesSnatRule %q did not become ready within %s", snatName, timeout)
		case <-time.After(3 * time.Second):
		}
	}
}

// ── IP range helpers ──────────────────────────────────────────────────────────

// buildExcludeIPs builds the excludeIps list for the external Subnet.
// KubeOVN's IPAM owns allocation on the external subnet; the only IPs we
// have to keep it away from are the upstream gateway and the operator-
// supplied reserved IPs (host nodes, ingress LB, anything already in use).
// KubeOVN itself reserves the network and broadcast addresses, so we don't
// need to list them.
func buildExcludeIPs(gateway string, reserved []string) []string {
	out := []string{gateway}
	out = append(out, reserved...)
	return out
}

// ComputeLanIP computes the second-to-last usable IP in a CIDR for use as the
// VpcNatGateway's lanIp field. Example: for 192.168.1.0/24 → 192.168.1.254.
// The last usable IP (broadcast - 1) is chosen to minimise collision with
// tenant VMs that typically start from .2 or .10 onwards.
func ComputeLanIP(cidr string) (net.IP, error) {
	_, ipNet, err := net.ParseCIDR(cidr)
	if err != nil {
		return nil, fmt.Errorf("compute lan ip: invalid CIDR %q: %w", cidr, err)
	}
	network := ipNet.IP.To4()
	if network == nil {
		return nil, fmt.Errorf("compute lan ip: only IPv4 CIDRs supported")
	}
	mask := ipNet.Mask

	// Broadcast = network | ~mask
	broadcast := make(net.IP, 4)
	for i := 0; i < 4; i++ {
		broadcast[i] = network[i] | ^mask[i]
	}

	// Penultimate = broadcast - 1
	penultimate := cloneIP(broadcast)
	decrementIPv4(penultimate)

	// Sanity: must not be the network address itself (would happen for /31 or /32)
	if penultimate.Equal(network) {
		return nil, fmt.Errorf("compute lan ip: subnet %q is too small for a lan IP", cidr)
	}

	return penultimate, nil
}

// ── Name derivation helpers ───────────────────────────────────────────────────

// NatGWName returns the stable VpcNatGateway CRD name for a VPC.
// Exported so integration tests can derive the same name without duplicating
// the hash logic.
//
// VpcNatGateway creates a StatefulSet whose pods are named
// "vpc-nat-gw-<gwName>-0". The pod NAME budget is 63 chars, but K8s also adds a
// `controller-revision-hash` LABEL whose value is "<SS-name>-<10-or-11-char-hash>",
// and label values are *also* capped at 63 chars. The label is what trips the
// 63-char limit first when gwName is in the 35..50 range, so we budget against
// the label form, not the pod-name form:
//
//	<SS-name = "vpc-nat-gw-" + gwName> + "-" + <11-char hash> ≤ 63
//	=> "vpc-nat-gw-" (11) + gwName + "-" (1) + 11 ≤ 63
//	=> gwName ≤ 40 chars.
//
// gwName itself carries a 6-char "natgw-" prefix, so the VPC-name portion has
// 34 chars to play with before we have to hash. Hashing produces a 12-char
// SHA-1 suffix so any oversized name collapses to "natgw-<12hex>" = 18 chars,
// which leaves the label well under 63 even with the K8s hash appended.
func NatGWName(vpcName string) string { return natGWName(vpcName) }

func natGWName(vpcName string) string {
	const prefix = "natgw-"
	// 40-char budget covers both the pod name AND the controller-revision-hash
	// label that K8s synthesises for StatefulSet-managed pods. See doc above.
	const budget = 40
	candidate := prefix + vpcName
	if len(candidate) <= budget {
		return candidate
	}
	sum := sha1.Sum([]byte(vpcName))
	return prefix + hex.EncodeToString(sum[:6]) // 12 hex chars → total 18
}

// natEIPName returns the stable IptablesEIP CRD name for a VPC.
func natEIPName(vpcName string) string {
	n := "eip-" + vpcName
	if len(n) > 253 {
		n = n[:253]
	}
	return n
}

// natSnatName returns the stable IptablesSnatRule CRD name for a VPC.
func natSnatName(vpcName string) string {
	n := "snat-" + vpcName
	if len(n) > 253 {
		n = n[:253]
	}
	return n
}

// bridgeToProviderName converts a bridge name to a safe ProviderNetwork name.
// KubeOVN enforces metadata.name ≤ 12 bytes on ProviderNetwork, so we cannot
// append a "-provider" suffix to a 7-char bridge. We DNS-1123 sanitise the
// bridge name and truncate to 12 chars. e.g. "mgmt-br" → "mgmt-br".
func bridgeToProviderName(bridge string) string {
	safe := strings.ToLower(strings.ReplaceAll(bridge, "_", "-"))
	if len(safe) > 12 {
		safe = safe[:12]
	}
	return safe
}

// ── Low-level IP helpers ──────────────────────────────────────────────────────

func cloneIP(ip net.IP) net.IP {
	c := make(net.IP, len(ip))
	copy(c, ip)
	return c
}

func incrementIPv4Slice(ip net.IP) {
	for i := 3; i >= 0; i-- {
		ip[i]++
		if ip[i] != 0 {
			return
		}
	}
}

func decrementIPv4(ip net.IP) {
	for i := 3; i >= 0; i-- {
		if ip[i] > 0 {
			ip[i]--
			return
		}
		ip[i] = 255
	}
}

func ipLessOrEqual(a, b net.IP) bool {
	a4 := a.To4()
	b4 := b.To4()
	for i := 0; i < 4; i++ {
		if a4[i] < b4[i] {
			return true
		}
		if a4[i] > b4[i] {
			return false
		}
	}
	return true // equal
}

// ── patchVPCStaticRoutes is already defined in client.go; accessible here
// because both files are in the same package. ─────────────────────────────────

// marshalPatch is a thin wrapper around json.Marshal used for patching.
func marshalPatch(v interface{}) ([]byte, error) {
	return json.Marshal(v)
}

// patchVPCSpec is a helper that applies a JSON MergePatch to a VPC spec field.
// Not exported — callers use the specific helpers above.
func (c *Client) patchVPCSpec(ctx context.Context, vpcName string, specPatch map[string]interface{}) error {
	patch := map[string]interface{}{"spec": specPatch}
	patchBytes, err := json.Marshal(patch)
	if err != nil {
		return fmt.Errorf("marshal vpc spec patch: %w", err)
	}
	_, err = c.dynamic.Resource(vpcGVR).Patch(ctx, vpcName, types.MergePatchType, patchBytes, metav1.PatchOptions{})
	return err
}
