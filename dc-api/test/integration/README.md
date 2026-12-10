# dc-api integration tests

Tests tagged `//go:build integration`. dc-api runs in-process via
`httptest.NewServer` against a testcontainers-spawned Postgres 16 and, by
default, a live Harvester cluster with KubeOVN. The suite covers RBAC and
membership, tenants and projects (including delete), VPC networking (VNet,
subnet, NSG, peering, route tables, NAT, per-VPC DNS), VMs on VPCs, clusters,
Key Vault, activity and the IdP directory.

## Prerequisites

| Requirement | Check |
|---|---|
| Docker running (or `DOCKER_HOST` set) | `docker info` |
| `KUBECONFIG` set | `export KUBECONFIG=$HOME/.kube/config` |
| `KUBE_CONTEXT` set | `export KUBE_CONTEXT=<your-harvester-context>` |
| Cluster reachable, KubeOVN CRDs registered | `kubectl --context=<your-harvester-context> get crd vpcs.kubeovn.io` |

Some tests skip unless extra variables are set:

| Tests | Needs |
|---|---|
| NAT | `DCAPI_VPC_EXTERNAL_BRIDGE`, `DCAPI_VPC_EXTERNAL_CIDR`, `DCAPI_VPC_EXTERNAL_GATEWAY` (optional `_VLAN_ID`, `_RESERVED_IPS`) |
| Per-VPC DNS, Key Vault private endpoints | `DCAPI_VPC_DNS_FORWARDERS` |
| Rancher clusters | `DCAPI_RANCHER_URL`, `DCAPI_RANCHER_TOKEN`, `DCAPI_HARVESTER_KUBECONFIG` |
| Key Vault secrets | keyvault-operator running on the cluster |

The suite's external-network setup does not read
`DCAPI_VPC_EXTERNAL_PROVIDER_NETWORK` or `DCAPI_VPC_EXTERNAL_VLAN_NAME`, so it
always creates its own ProviderNetwork and Vlan. On a cluster where an
existing ProviderNetwork and Vlan already serve the external network (the
ones dc-api is configured to adopt), leave the `DCAPI_VPC_EXTERNAL_*`
variables unset; the NAT tests then skip.

## Run

```bash
export KUBECONFIG=$HOME/.kube/config
export KUBE_CONTEXT=<your-harvester-context>
cd dc-api
go test -tags integration -v ./test/integration/... -count=1 -timeout 30m
```

Watch resources cycle on the cluster from another terminal:

```bash
watch 'kubectl --context=<your-harvester-context> get vpc.kubeovn.io,subnet.kubeovn.io 2>&1 | grep "test-"'
```

## Cluster-free mode

`DCAPI_TEST_NOP=1` builds the suite with all-nop providers and no kubeconfig;
only Docker is needed. Only the authorization tests are meaningful there,
because they assert on status codes decided before any provider call. CI runs
this subset on every PR; `.github/workflows/authz.yaml` holds the current
`-run` filter:

```bash
cd dc-api
DCAPI_TEST_NOP=1 go test -tags integration -timeout 12m -v \
    -run 'TestRBAC_|TestMembers_|TestServiceAccountAPI_|TestTenants_|TestPhase6a|TestProjectCap_|TestReaper_|TestProjectDelete_|TestTenantDelete|TestProjectCreate_|TestTenantCreate_|TestNATDelete_' \
    ./test/integration/...
```

## Test-mode JWT

`middleware.NewTestModeAuth` accepts JWTs signed with a per-run RSA-2048 key
generated in memory and never persisted. The production OIDC path is
unchanged: only the test harness constructs a `TestModeAuth`; production
builds construct `*Auth` from `NewAuth(ctx, issuer, ...)`.

## Cleanup

- Each test calls `t.Cleanup(...)` to delete what it created
- Suite startup deletes `dc-test-*` namespaces and `test-*` KubeOVN
  `Vpc`/`Subnet` objects older than one hour (debris from crashed runs);
  suite teardown deletes them regardless of age. Both first strip
  KeyVaultInstance finalizers so the namespaces can terminate
- testcontainers Postgres is terminated automatically when the test binary exits
- `mustCreateActiveVNet`'s `t.Cleanup` calls `SweepKubeOVNVPC` after the API
  DELETE, force-removing the KubeOVN Vpc and its Subnets even when the API
  path times out, so a slow teardown cannot leak VPCs into the next run

### Operator-runnable zombie sweep

When a previous run leaked VPCs and the cluster is now degraded
(`kube-ovn-controller` slow to reconcile new resources), purge them with:

```bash
KUBECONFIG=$HOME/.kube/config KUBE_CONTEXT=<your-harvester-context> \
DCAPI_ZOMBIE_SWEEP=1 \
go test -tags integration -timeout 5m \
    -run TestZombieSweep ./test/integration/...
```

This walks every KubeOVN `Vpc` with `dc-api/managed=true` whose
`dc-api/tenant` label matches one of the test prefixes (`test-`,
`test-tenant-`, `vnet-test-tenant-`, `vnet-admin-test-`) and force-deletes
it plus its child Subnets. Override the prefix set with
`DCAPI_ZOMBIE_SWEEP_PREFIXES=foo-,bar-`.
