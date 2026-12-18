package config

import (
	"reflect"
	"strings"
	"testing"
)

// With DCAPI_VPC_EXTERNAL_SUBNET set, the adopted Subnet's own spec defines the
// pool, so the CIDR and gateway dc-api would otherwise need are not required.
func TestValidateF15_AdoptedSubnetNeedsNoCIDR(t *testing.T) {
	c := &Config{VPCExternalSubnet: "public-pool"}
	if err := c.ValidateF15(); err != nil {
		t.Fatalf("adopted subnet without CIDR/gateway must validate, got: %v", err)
	}
}

// Reserved IPs only reach a Subnet dc-api creates. With an adopted Subnet they
// would protect nothing, so they are refused rather than ignored.
func TestValidateF15_AdoptedSubnetRefusesReservedIPs(t *testing.T) {
	c := &Config{VPCExternalSubnet: "public-pool", VPCExternalReservedIPs: "198.51.100.10"}
	err := c.ValidateF15()
	if err == nil {
		t.Fatal("reserved IPs with an adopted subnet must be refused")
	}
	if !strings.Contains(err.Error(), "DCAPI_VPC_EXTERNAL_SUBNET") {
		t.Fatalf("error should name the conflicting setting, got %q", err.Error())
	}
}

// Without adoption, an empty CIDR still fails: dc-api has nothing to create
// its own Subnet from.
func TestValidateF15_OwnSubnetStillNeedsCIDR(t *testing.T) {
	c := &Config{}
	if err := c.ValidateF15(); err == nil {
		t.Fatal("empty CIDR without an adopted subnet must be rejected")
	}
}

// Without adoption dc-api creates the ProviderNetwork from the bridge, so the
// bridge is required unless an existing ProviderNetwork is adopted.
func TestValidateF15_OwnSubnetBridge(t *testing.T) {
	own := Config{VPCExternalCIDR: "198.51.100.0/25", VPCExternalGateway: "198.51.100.126"}

	c := own
	err := c.ValidateF15()
	if err == nil || !strings.Contains(err.Error(), "DCAPI_VPC_EXTERNAL_BRIDGE") {
		t.Fatalf("no bridge and no adopted ProviderNetwork must be rejected naming the bridge, got %v", err)
	}

	c = own
	c.VPCExternalBridge = "ext-br"
	if err := c.ValidateF15(); err != nil {
		t.Fatalf("own subnet with a bridge must validate, got: %v", err)
	}

	c = own
	c.VPCExternalProviderNetwork = "provider-net"
	if err := c.ValidateF15(); err != nil {
		t.Fatalf("own subnet on an adopted ProviderNetwork needs no bridge, got: %v", err)
	}
}

func TestParseReservedCIDRs(t *testing.T) {
	c := &Config{ReservedCIDRs: []string{
		" 10.42.0.0/16:host-pod-network ",
		"10.43.7.0/16:host-service-network", // host bits are dropped
		"192.168.10.0/24",                   // label is optional
		"172.16.0.0/12: ",                   // blank label is dropped
		"",                                  // empty entries are skipped
	}}
	got, err := c.ParseReservedCIDRs()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"10.42.0.0/16:host-pod-network",
		"10.43.0.0/16:host-service-network",
		"192.168.10.0/24",
		"172.16.0.0/12",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestParseReservedCIDRs_Empty(t *testing.T) {
	got, err := (&Config{}).ParseReservedCIDRs()
	if err != nil || len(got) != 0 {
		t.Fatalf("empty config must yield no entries and no error, got %v, %v", got, err)
	}
}

func TestParseReservedCIDRs_RejectsBadEntry(t *testing.T) {
	_, err := (&Config{ReservedCIDRs: []string{"10.42.0.0:host-pod-network"}}).ParseReservedCIDRs()
	if err == nil {
		t.Fatal("an entry without a prefix length must be rejected")
	}
	if !strings.Contains(err.Error(), "DCAPI_RESERVED_CIDRS") {
		t.Fatalf("error should name the setting, got %q", err.Error())
	}
}

// envconfig must load the comma-separated list into separate entries.
func TestReservedCIDRs_LoadsFromEnv(t *testing.T) {
	setRequiredEnv(t)
	t.Setenv("DCAPI_RESERVED_CIDRS", "10.42.0.0/16:host-pod-network,192.168.10.0/24")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	got, err := cfg.ParseReservedCIDRs()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"10.42.0.0/16:host-pod-network", "192.168.10.0/24"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
