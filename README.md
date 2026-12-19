# Open Cloud Datacenter — Control Plane

> **You're on the `controlplane` branch of `open-cloud-datacenter`.**
> This branch holds the DC-API control-plane services that turn the raw
> infrastructure stood up by the [`terraform` branch](https://github.com/wso2/open-cloud-datacenter/tree/terraform)
> into a self-service Cloud Provider experience. The
> [Repositories](CLAUDE.md#repositories) table in `CLAUDE.md` lists the other
> branches.

A self-hosted cloud provider experience built on [Harvester](https://harvesterhci.io) and [Rancher](https://rancher.com). Provision VMs and Kubernetes clusters with a single CLI command — no Terraform knowledge required.

## What's on this branch

| Path | What it is |
|---|---|
| [`dc-api/`](./dc-api) | Go REST API server — the canonical control plane. |
| [`cloud-ui/`](./cloud-ui) | React + Oxygen UI web app — the browser-shaped user surface. |
| [`dcctl/`](./dcctl) | Cobra CLI — the kubectl-shaped user surface. |
| [`dc-agent/`](./dc-agent) | Per-zone agent — dials out to dc-api over WSS (`/v1/agent/ws`) and runs operations against its zone's Harvester. |
| [`flux/`](./flux) | **Flux GitOps deployment recipes** — `infrastructure/` (cert-manager, ingress-nginx, sealed-secrets; plus a standalone `kube-ovn/` for clusters without Harvester's add-on) + `platform/` (dc-api, cloud-ui, dc-postgres for the control-plane cluster; keyvault-operator, dc-webhook, dc-agent for the Harvester host cluster; each with its ImageRepository + ImagePolicy). Consumers Kustomize-reference this tree as a remote base. |
| [`examples/consumer/flux/`](./examples/consumer/flux) | Overlay template for the control-plane cluster; the bootstrap wizard renders it into a consumer repo. |
| [`examples/consumer/flux-harvester/`](./examples/consumer/flux-harvester) | Overlay template for the Flux instance on the Harvester host cluster. |
| [`scripts/init-flux.sh`](./scripts/init-flux.sh) | Bootstrap wizard — renders the control-plane overlay (`init`) and seals its secrets (`seal`). |
| [`crds/`](./crds) | Note: managed-service operator source moved to the [`operators` branch](https://github.com/wso2/open-cloud-datacenter/tree/operators). Whatever's left here is legacy or example. |
| [`docs/`](./docs) | Architecture, ops runbooks, API reference. Start at [`docs/README.md`](docs/README.md). |
| [`.github/workflows/`](./.github/workflows) | CI: `dc-api.yaml`, `cloud-ui.yaml`, `dc-webhook.yaml`, `dc-agent.yaml` (build/test, then publish dev images on merge); `contract.yaml`, `authz.yaml` (PR-time gates); `controlplane-release.yaml` (release images from `controlplane/vX.Y.Z` tags). Images publish to `ghcr.io/wso2/{dc-api, cloud-ui, dc-api-webhook, dc-agent}`. |

## Consuming this branch

A consumer who wants their own self-hosted cloud:

1. **Run the prerequisites from the [`terraform`](https://github.com/wso2/open-cloud-datacenter/tree/terraform) branch** — modules under `platform/` and `tenancy/` stand up Rancher + Harvester + the underlying networking/storage. This branch assumes that's done, and that Harvester's bundled `kubeovn-operator` add-on is enabled.
2. **(Optional) Build your own images.** Every merge to `controlplane` publishes dev images (`dev-<timestamp>-<sha>`) of `ghcr.io/wso2/{dc-api, cloud-ui, dc-api-webhook, dc-agent}`; a `controlplane/vX.Y.Z` tag publishes release images (`X.Y.Z`). If you'd rather have your own org's images, fork this repo — the release workflow publishes to `ghcr.io/<your-org>/*` from your fork's tags — and retarget your Flux overlay there.
3. **Bootstrap Flux on your cluster.** Run [`scripts/init-flux.sh init`](./scripts/init-flux.sh) — the wizard prompts for your environment specifics (hostnames, GHCR org, OIDC issuer), renders [`examples/consumer/flux/`](./examples/consumer/flux) into your consumer repo as `environments/<env>/flux/`, and sets up the GitRepository + Kustomization pointing back at this branch's `flux/platform/` as a remote base.
4. **Seal your secrets.** `scripts/init-flux.sh seal` seals three secrets with the cluster's sealed-secrets controller — `dc-postgres-secret`, `dc-api-secrets` and the ingress TLS pair `dc-api-tls` — and commits them to the branch Flux reads in your consumer repo (`--no-git` leaves that to you). It reads most values from your Terraform layer outputs and prompts for the rest. The published images are public, so no registry pull secret is needed.
5. **Apply.** Flux reconciles. dc-api + cloud-ui come up. ImageUpdateAutomation rolls new release images as they're published.
6. **Bootstrap the Harvester host cluster.** Copy [`examples/consumer/flux-harvester/`](./examples/consumer/flux-harvester) into your consumer repo; its own Flux instance runs cert-manager, keyvault-operator, dc-webhook and dc-agent on the host cluster.

After bootstrap, ongoing operation is hands-off: every `controlplane/vX.Y.Z` release → images published → Flux ImagePolicy picks the highest `X.Y.Z` → IUA bumps the consumer repo's image pin → Flux Kustomization rolls the cluster. To follow every merge instead, switch the environment to the dev channel ([`flux/DEPLOY.md`](flux/DEPLOY.md#image-channels)).

```
dcctl vm create --name web-01 --size medium \
  --image ubuntu-24-04 --network default/vm-net-100 \
  --save-key ~/.ssh/web-01.pem
```

> **Looking for the technical deep dive?** See [`docs/dc-api-architecture.md`](docs/dc-api-architecture.md) — components, sequence diagrams, deployment topology, code structure, the lot.

---

## Architecture

```
┌──────────┐   OIDC/PKCE   ┌──────────────┐
│  dcctl   │ ─────────────▶│  Identity    │
│  (CLI)   │               │  Provider    │
└────┬─────┘   JWT token   │  (any OIDC)  │
     │ ◀────────────────── └──────────────┘
     │
     │  Bearer token
     ▼
┌────────────────────────────────────────┐
│              DC-API  :8080             │
│                                        │
│  ┌──────────┐   ┌────────────────┐    │
│  │  Auth    │   │  Quota Engine  │    │
│  │Middleware│   │  (per-tenant)  │    │
│  └──────────┘   └────────────────┘    │
│                                        │
│  ┌──────────────────────────────────┐ │
│  │      Resource Registry           │ │
│  │         (PostgreSQL)             │ │
│  └──────────────────────────────────┘ │
│                                        │
│  ┌─────────────┐  ┌────────────────┐  │
│  │  Harvester  │  │    Rancher     │  │
│  │   Driver    │  │    Driver      │  │
│  │(KubeVirt CRD│  │  (REST v3 API) │  │
│  └──────┬──────┘  └───────┬────────┘  │
└─────────┼─────────────────┼───────────┘
          │                 │
          ▼                 ▼
    ┌──────────┐      ┌──────────┐
    │ Harvester│      │ Rancher  │
    │  (VMs)   │      │(Clusters)│
    └──────────┘      └──────────┘
```

**Request flow**: `dcctl login` authenticates with your OIDC provider and stores a token locally, then renews it with its refresh token as needed. Every `dcctl` command sends that token to DC-API as a Bearer token. DC-API validates the token, checks the tenant's quota, creates a record in PostgreSQL, and calls Harvester, Rancher or KubeOVN to provision the resource asynchronously.

cloud-ui does not hold a token: it signs in through DC-API's backend-for-frontend (`/v1/auth/login`) and sends a session cookie. A dc-agent inside each zone dials out to `/v1/agent/ws`; DC-API can send that zone's Harvester calls through it (see `DCAPI_ZONES_ENABLED` and `DCAPI_AGENT_ROUTE_*` below).

---

## Pluggable Authentication

DC-API uses standard OIDC — **it is not tied to any specific identity provider**. Any OIDC-compliant IdP works by changing two environment variables:

| Provider   | `DCAPI_OIDC_ISSUER`                              |
|------------|--------------------------------------------------|
| Asgardeo   | `https://api.asgardeo.io/t/<your-org>/oauth2/token`           |
| Keycloak   | `https://keycloak.example.com/realms/<realm>`    |
| Okta       | `https://<domain>.okta.com/oauth2/default`       |
| Auth0      | `https://<domain>.auth0.com/`                    |
| Dex        | `https://dex.example.com`                        |

dc-api reads one IdP group, and only for platform admins:

| Variable                    | Default        | Purpose                              |
|-----------------------------|----------------|--------------------------------------|
| `DCAPI_ADMIN_GROUP`         | `dc-admin`     | Group name for platform admins       |
| `DCAPI_PLATFORM_ADMIN_SUBS` |                | Comma-separated `sub` values that are also platform admins |

A user in `dc-admin` gets admin access. Tenant and project membership does not come from IdP groups: it lives in dc-api's role assignments, granted by invite (`/v1/tenants/{tenant_id}/role-assignments`). See [`docs/rbac.md`](docs/rbac.md).

---

## Quick Start

> **For a step-by-step walk-through with every variable explained, see [`docs/local-dev.md`](docs/local-dev.md).**
> The summary below assumes you already have a Harvester + Rancher dev cluster you can point at.

### Prerequisites

What you need on your workstation:

| Tool       | Min version | Why                                                                          |
|------------|-------------|------------------------------------------------------------------------------|
| Go         | 1.26+       | Builds dc-api and dc-agent. dcctl alone works with Go 1.24+.                 |
| Docker     | 24+         | Runs PostgreSQL via `docker compose` for local dev.                          |
| `base64`   | any         | Encoding the Harvester kubeconfig for `DCAPI_HARVESTER_KUBECONFIG`.          |
| `openssl`  | any         | Generating the BFF session secret (optional — only if you enable cloud-ui).  |
| `psql`     | any         | *Optional.* Useful for inspecting the dev database.                          |
| `kubectl`  | any         | *Optional.* Useful for dumping a Harvester kubeconfig or sanity-checking KubeOVN. |

Install commands:

| Platform        | Command                                                                              |
|-----------------|--------------------------------------------------------------------------------------|
| macOS           | `brew install go docker base64 openssl postgresql kubernetes-cli jq`                 |
| Debian / Ubuntu | `sudo apt update && sudo apt install -y golang-go docker.io docker-compose-plugin postgresql-client kubectl jq` |
| Fedora / RHEL   | `sudo dnf install -y golang docker docker-compose-plugin postgresql kubectl jq`      |
| Arch            | `sudo pacman -S go docker docker-compose postgresql kubectl jq`                      |

What you need to bring with you (not installable from a package manager):

- **Harvester cluster** with the bundled `kubeovn-operator` add-on enabled, and
  a kubeconfig you can copy.
- **Rancher** pointed at that Harvester, with a User API token and a Harvester
  cloud credential (`cattle-global-data:cc-xxxxx`) created in the UI.
- **OIDC identity provider** — Asgardeo (free), Keycloak, Okta, etc. See the
  [Asgardeo Setup Guide](docs/asgardeo-setup.md) for the fastest path.

### 1. Bootstrap

One command checks prerequisites, starts PostgreSQL, builds `dc-api` and `dcctl`, and copies `.env.example` → `.env`:

```bash
git clone -b controlplane https://github.com/wso2/open-cloud-datacenter.git
cd open-cloud-datacenter

./scripts/bootstrap.sh        # or: make bootstrap
```

To re-check prerequisites only (no side effects): `./scripts/bootstrap.sh check` (or `make check`).

### 2. Fill in `.env`

Open `.env` and replace every placeholder. The required variables are:

| Variable                              | What to put in it                                                                   |
|---------------------------------------|-------------------------------------------------------------------------------------|
| `DCAPI_OIDC_ISSUER`                   | Your IdP issuer URL, e.g. `https://api.asgardeo.io/t/<org>/oauth2/token`.                        |
| `DCAPI_OIDC_AUDIENCE`                 | Comma-separated client IDs whose tokens dc-api accepts (dcctl, cloud-ui, …).        |
| `DCAPI_HARVESTER_KUBECONFIG`          | `base64 -i ~/.kube/harvester.yaml \| tr -d '\n'` (macOS) or `base64 -w0` (Linux).    |
| `DCAPI_RANCHER_URL`                   | Your Rancher server URL.                                                            |
| `DCAPI_RANCHER_TOKEN`                 | Rancher → User Settings → API Keys → Create (no scope, no expiry).                  |
| `DCAPI_RANCHER_HARVESTER_CREDENTIAL`  | Cloud-credential secret name from Rancher → Cluster Management → Cloud Credentials. |
| `DCAPI_VPC_EXTERNAL_BRIDGE`           | Linux bridge on Harvester hosts (e.g. `mgmt-br`). Not needed with `_SUBNET` or `_PROVIDER_NETWORK`. |
| `DCAPI_VPC_EXTERNAL_CIDR`             | CIDR of that external network (e.g. `192.168.10.0/24`). Not needed with `_SUBNET`.  |
| `DCAPI_VPC_EXTERNAL_GATEWAY`          | Upstream gateway IP inside the CIDR. Not needed with `_SUBNET`.                     |

`.env.example` documents every variable with a comment; the [reference table](#environment-variables-reference) below lists them all, apart from the test-only `DCAPI_TEST_MODE*` pair. See [`docs/local-dev.md`](docs/local-dev.md) for the rationale behind each one.

> **Why the KubeOVN VPC vars are required:** dc-api defaults to KubeOVN as the
> network provider (`DCAPI_NETWORK_PROVIDER=kubeovn`). At startup it sets up the
> external network that tenant NAT gateways use: it creates the
> `ovn-vpc-external-network` Subnet and NAD, and its own ProviderNetwork and
> Vlan unless you name existing ones. Without `DCAPI_VPC_EXTERNAL_CIDR` and
> `_GATEWAY`, dc-api exits at startup. If the cluster already has an external
> Subnet (an underlay on a Vlan, with its NAD) that serves as the external IP
> pool, set `DCAPI_VPC_EXTERNAL_SUBNET` to adopt it instead: dc-api then
> creates none of these and needs neither variable.
>
> On Harvester, KubeOVN comes from the bundled `kubeovn-operator` add-on. If the
> cluster already has a ProviderNetwork and Vlan for the external network
> (created by the add-on, other tooling or an operator), set
> `DCAPI_VPC_EXTERNAL_PROVIDER_NETWORK` and `DCAPI_VPC_EXTERNAL_VLAN_NAME` to
> adopt them instead of having dc-api create a second, conflicting pair, and set
> `DCAPI_VPC_EXTERNAL_CLUSTER_NETWORK` to the Harvester ClusterNetwork for the
> external NAD's label.
> [`flux/infrastructure/kube-ovn`](flux/infrastructure/kube-ovn) is a standalone
> upstream install, only for clusters without the add-on. Never run both on one
> cluster.

### 3. Run DC-API

```bash
make run

# Expected log lines:
# INF DC-API starting listen=:8080 log_level=debug
# INF connected to PostgreSQL
# INF compute provider ready provider=harvester
# INF cluster provider ready provider=rancher
# INF network provider ready provider=kubeovn
# INF kubeovn: external network bootstrap verified
# INF kubeovn: per-VPC DNS bootstrap verified
# INF OIDC middleware ready issuer=...
# INF HTTP server listening addr=:8080
```

Open the live API documentation at <http://localhost:8080/docs>.

### 4. Bootstrap a tenant and project

`dcctl`'s built-in defaults point at the maintainers' deployment. Override for local use:

```bash
cat > ~/.dcctl/config.yaml <<EOF
dcapi_url: "http://localhost:8080"
oidc_issuer: "https://api.asgardeo.io/t/<your-org>/oauth2/token"
client_id: "<dcctl-client-id>"
callback_port: 8085
EOF

dcctl login                          # opens a browser; PKCE flow; renews itself with the refresh token

# Platform-admin one-time tenant register:
dcctl admin tenant create acme --cpu-cores-cap 32 --memory-gb-cap 64 --storage-gb-cap 500

dcctl tenant list
dcctl tenant set acme

dcctl project create dev --cpu-cores 8 --memory-gb 16 --storage-gb 100
dcctl project set dev

dcctl project current                # dev
```

### 5. Create a VM

```bash
# First create a VNet + subnet (required unless the VM uses a legacy bridge --network).
# --region names a region dc-api knows (DCAPI_LOCAL_REGION, or GET /v1/regions):
dcctl vnet create app-net --address-space 10.10.0.0/16 --region <region>
dcctl subnet create --vnet app-net --name app-sub --cidr 10.10.0.0/24

# Then a VM on that subnet:
dcctl vm create \
  --name web-01 --size medium \
  --image ubuntu-24-04 \
  --vnet app-net --subnet app-sub \
  --save-key ~/.ssh/web-01.pem

dcctl vm list
dcctl vm get <id>
```

For RKE2 clusters, key vaults, bastions, and peerings, run `dcctl <resource> --help`.

---

## Environment Variables Reference

The struct tags in `dc-api/internal/config/config.go` are the source of truth;
`.env.example` is a commented starting point. The summary below groups them by
purpose. **Required** variables make `dc-api` exit at startup if missing or
invalid.

### DC-API (`DCAPI_*`)

| Variable                              | Required | Default                  | Purpose                                                                 |
|---------------------------------------|----------|--------------------------|-------------------------------------------------------------------------|
| **Database**                          |          |                          |                                                                         |
| `DCAPI_DB_URL`                        | ✅       |                          | PostgreSQL DSN.                                                         |
| **OIDC**                              |          |                          |                                                                         |
| `DCAPI_OIDC_ISSUER`                   | ✅       |                          | Issuer URL of your IdP (Asgardeo, Keycloak, Okta, …).                   |
| `DCAPI_OIDC_AUDIENCE`                 | ✅       |                          | Comma-separated accepted client IDs.                                    |
| `DCAPI_ADMIN_GROUP`                   |          | `dc-admin`               | IdP group that maps to platform admin (the only IdP group dc-api reads). |
| `DCAPI_PLATFORM_ADMIN_SUBS`           |          |                          | Comma-separated `sub` values for break-glass platform admins.           |
| **IdP Directory (optional)**          |          |                          | Leave all four unset to disable. When set, enable live directory browsing and email-based invites (see [rbac.md](docs/rbac.md#idp-directory-configuration-optional)). |
| `DCAPI_IDP_SCIM_BASE_URL`             |          |                          | SCIM2 endpoint URL of your IdP. The four required `DCAPI_IDP_*` vars must be set together or all unset. |
| `DCAPI_IDP_TOKEN_URL`                 |          |                          | OAuth2 token endpoint for m2m credential (read-only user/group VIEW scopes). |
| `DCAPI_IDP_CLIENT_ID`                 |          |                          | Client ID of machine-to-machine OAuth2 app. |
| `DCAPI_IDP_CLIENT_SECRET`             |          |                          | Client secret for the m2m app. |
| `DCAPI_IDP_SCOPES`                    |          |                          | OAuth2 scopes for the client_credentials grant (space/comma-separated). Required for Asgardeo/WSO2 IS (else SCIM 403s); optional elsewhere. LIST/VIEW only. Asgardeo: `internal_user_mgt_list internal_user_mgt_view internal_group_mgt_view`. |
| `DCAPI_IDP_USERSTORE_DOMAIN`          |          | `DEFAULT`                | Limits directory reads to one userstore (WSO2 SCIM2 `domain` parameter). Asgardeo: `DEFAULT`; WSO2 Identity Server: usually `PRIMARY`. Empty lists every store. |
| **Harvester**                         |          |                          |                                                                         |
| `DCAPI_HARVESTER_KUBECONFIG`          | ✅       |                          | Base64-encoded Harvester kubeconfig. Required while `DCAPI_ZONES_ENABLED=false`; ignored when it is `true`. |
| `DCAPI_HARVESTER_NAMESPACE`           |          | `default`                | Fallback Harvester namespace.                                           |
| **Rancher**                           |          |                          |                                                                         |
| `DCAPI_RANCHER_URL`                   | ✅       |                          | Rancher server URL.                                                     |
| `DCAPI_RANCHER_TOKEN`                 | ✅       |                          | Rancher API token.                                                      |
| `DCAPI_RANCHER_INSECURE`              |          | `false`                  | Skip TLS verify (dev clusters with self-signed certs).                  |
| `DCAPI_RANCHER_HARVESTER_CREDENTIAL`  | ✅       |                          | Rancher cloud-credential secret name (`cattle-global-data:cc-xxxxx`).   |
| **Operator break-glass**              |          |                          |                                                                         |
| `DCAPI_OPERATOR_SSH_KEY`              |          |                          | Public key injected into every cluster node via cloud-init.             |
| `DCAPI_OPERATOR_PASSWORD`             |          |                          | Recovery-console password for cluster nodes.                            |
| **Provider selection**                |          |                          |                                                                         |
| `DCAPI_VM_PROVIDER`                   |          | `harvester`              | VM backend.                                                             |
| `DCAPI_CLUSTER_PROVIDER`              |          | `rancher`                | Cluster backend.                                                        |
| `DCAPI_NETWORK_PROVIDER`              |          | `kubeovn`                | SDN backend (only `kubeovn` is supported).                              |
| `DCAPI_KUBEOVN_NAMESPACE`             |          | `kube-ovn`               | Accepted and stored, but nothing reads it today.                        |
| **KubeOVN VPC external network**      |          |                          | The SNAT network tenant NAT gateways use. Required when `DCAPI_NETWORK_PROVIDER=kubeovn` (the default). |
| `DCAPI_VPC_EXTERNAL_BRIDGE`           | ✅       |                          | Linux bridge on Harvester hosts; not needed with `_SUBNET` or `_PROVIDER_NETWORK`. |
| `DCAPI_VPC_EXTERNAL_CIDR`             | ✅       |                          | CIDR of that external network; not needed with `_SUBNET`. |
| `DCAPI_VPC_EXTERNAL_GATEWAY`          | ✅       |                          | Upstream gateway IP inside the CIDR; not needed with `_SUBNET`. |
| `DCAPI_VPC_EXTERNAL_RESERVED_IPS`     |          |                          | Comma-separated IPs KubeOVN's IPAM must skip.                           |
| `DCAPI_VPC_EXTERNAL_VLAN_ID`          |          | `0`                      | 0 = untagged. Ignored when adopting a Vlan (its own id applies).        |
| `DCAPI_VPC_EXTERNAL_PROVIDER_NETWORK` |          |                          | Existing ProviderNetwork to adopt, whoever created it; dc-api leaves its spec untouched. Empty: dc-api creates its own, named after the bridge. |
| `DCAPI_VPC_EXTERNAL_VLAN_NAME`        |          |                          | Existing Vlan to adopt; its `spec.provider` must match the ProviderNetwork in use. Empty: dc-api creates `ext-vlan-<id>`. |
| `DCAPI_VPC_EXTERNAL_CLUSTER_NETWORK`  |          |                          | Harvester ClusterNetwork for the external NAD's label. Empty: the bridge name minus `-br`, else `mgmt`. Set it when adopting. |
| `DCAPI_VPC_EXTERNAL_SUBNET`           |          |                          | Existing external Subnet to adopt as the external IP pool; dc-api creates none of the objects above and names it on every NAT gateway and EIP. Its own CIDR, gateway and excludeIps apply; `_RESERVED_IPS` must be empty. |
| **Per-VPC CoreDNS**                   |          |                          |                                                                         |
| `DCAPI_VPC_DNS_FORWARDERS`            |          | `1.1.1.1,8.8.8.8`        | Upstream resolvers for per-VPC CoreDNS.                                 |
| `DCAPI_VPC_DNS_IMAGE`                 |          | auto-detect              | CoreDNS image to run.                                                   |
| `DCAPI_VPC_DNS_SEARCH_DOMAIN`         |          |                          | Optional DNS search domain injected into every VPC VM.                  |
| **Cluster + bastion management NIC**  |          |                          |                                                                         |
| `DCAPI_CLUSTER_MGMT_NAD`              |          | `iaas/vm-network-001`    | NAD for the outbound NIC on RKE2 cluster nodes.                         |
| `DCAPI_CLUSTER_VM_NAMESPACE`          |          | `default`                | Fallback Harvester namespace for cluster node VMs off the VPC path.     |
| `DCAPI_BASTION_MGMT_NAD`              |          | `iaas/vm-network-001`    | NAD for the bastion's operator-reachable NIC.                           |
| `DCAPI_BASTION_IMAGE`                 |          | `dc-images/ubuntu-22-04` | Catalog image every bastion boots from.                                 |
| `DCAPI_INFRA_RESERVED_NADS`           |          | `dc-api/dc-api-mgmt`     | NADs tenant VMs MUST NOT attach to.                                     |
| `DCAPI_RESERVED_CIDRS`                |          |                          | `<cidr>[:<label>]` ranges tenant VNets must not overlap in the local region; replaces the stored list at startup. Empty: a region the schema seeds (`lk`) gets the built-in list back; any other keeps its own. |
| **M3 Key Vault**                      |          |                          |                                                                         |
| `DCAPI_KV_BACKEND_ADDR`               |          | `openbao.dc-api-vault.svc.cluster.local` | OpenBao Service backing Key Vault endpoints.            |
| `DCAPI_KV_BACKEND_PORT`               |          | `8200`                   | OpenBao port.                                                           |
| **DBaaS**                             |          |                          |                                                                         |
| `DCAPI_DBAAS_OS_IMAGE`                |          | `dc-images/ubuntu-22-04` | Catalog image stamped into every `DBInstance` CR's `spec.osImage`.      |
| **VM image catalog**                  |          |                          |                                                                         |
| `DCAPI_IMAGE_CATALOG_SEED`            |          | `true`                   | Start a new deployment's catalog with Ubuntu 24.04 and 22.04 and Debian 12 (once per database). Turn off where zones can't reach the internet. |
| **BFF (cloud-ui session login)**      |          |                          | Leave empty to disable; dcctl never needs these.                        |
| `DCAPI_BFF_CLIENT_ID`                 |          |                          | Asgardeo confidential client ID for the BFF.                            |
| `DCAPI_BFF_CLIENT_SECRET`             |          |                          | Asgardeo client secret.                                                 |
| `DCAPI_BFF_SESSION_SECRET`            |          |                          | Base64-encoded 32-byte AES key (`openssl rand -base64 32`).             |
| `DCAPI_BFF_REDIRECT_URL`              |          |                          | Allowed redirect URI registered on the BFF Asgardeo app.                |
| `DCAPI_BFF_POST_LOGIN_REDIRECT`       |          |                          | cloud-ui URL the browser lands on after callback.                       |
| `DCAPI_BFF_POST_LOGOUT_REDIRECT`      |          |                          | Browser bounce-back after Asgardeo `end_session`.                       |
| `DCAPI_BFF_COOKIE_DOMAIN`             |          |                          | Domain attribute on the session cookie.                                 |
| `DCAPI_BFF_COOKIE_SECURE`             |          | `true`                   | Flip to `false` for plain-`http` localhost dev.                         |
| **Regions, zones and dc-agent**       |          |                          |                                                                         |
| `DCAPI_LOCAL_REGION`                  |          | the region `schema.sql` seeds | Region this control plane stamps on new resources. Must name a row in `regions`. |
| `DCAPI_LOCAL_ZONE`                    |          | `zone-1`                 | Zone this control plane's local providers serve. Must name a row in `zones`; the local dc-agent's token must be minted for this zone. |
| `DCAPI_ZONES_ENABLED`                 |          | `false`                  | `false`: single-cluster mode; dc-api reaches the local zone directly with `DCAPI_HARVESTER_KUBECONFIG`. `true`: every zone, local included, goes through its dc-agent, dc-api needs no kubeconfig, and the startup VPC NAT/DNS setup is skipped. |
| `DCAPI_AGENT_ROUTE_READS`             |          | `false`                  | Send provider reads for a zone through its connected dc-agent instead of the direct client. |
| `DCAPI_AGENT_ROUTE_WRITES`            |          | `false`                  | Same for writes. Independent of reads. Only operations the capability registry allows go through the agent. |
| **Server**                            |          |                          |                                                                         |
| `DCAPI_LOG_LEVEL`                     |          | `info`                   | `debug` / `info` / `warn` / `error`.                                    |
| `DCAPI_LISTEN_ADDR`                   |          | `:8080`                  | HTTP listen address.                                                    |

### dcctl (`~/.dcctl/config.yaml` or `DCCTL_*` env vars)

| Key             | Default                                    | Description                      |
|-----------------|--------------------------------------------|----------------------------------|
| `dcapi_url`     | the maintainers' deployment; set your own  | DC-API base URL                  |
| `oidc_issuer`   | the maintainers' IdP; set your own         | OIDC issuer URL                  |
| `client_id`     | `dcctl-public-client`                      | dcctl OIDC client ID             |
| `callback_port` | `8085`                                     | Local OIDC callback port         |

Active tenant and project are stored in `~/.dcctl/context.yaml` and managed
with `dcctl tenant set` / `dcctl project set`. Per-command overrides:
`--tenant`, `--project`, `DCCTL_TENANT`, `DCCTL_PROJECT`.

---

## API Reference

Endpoints under `/v1` take `Authorization: Bearer <token>` (an OIDC access token
or a service-account token) or the cloud-ui session cookie; the exceptions are
listed under [Auth + meta](#auth--meta). The full machine-readable spec is at
[`dc-api/openapi.yaml`](dc-api/openapi.yaml) and rendered live at
<http://localhost:8080/docs> when dc-api is running.

DC-API uses a `Tenant → Project → Resource` hierarchy. Most resources
live under `/v1/tenants/{tenant_id}/projects/{project_id}/...`.

### Tenant + project management

| Method   | Path                                                | Description                                        |
|----------|-----------------------------------------------------|----------------------------------------------------|
| `GET`    | `/v1/tenants`                                       | List tenants the caller can access.                |
| `POST`   | `/v1/admin/tenants`                                 | Platform-admin: register a tenant with caps.       |
| `PATCH`  | `/v1/admin/tenants/{tenant_id}`                     | Platform-admin: adjust tenant caps.                |
| `DELETE` | `/v1/admin/tenants/{tenant_id}`                     | Platform-admin: delete a tenant with no projects (async; `202`, then `cap-usage` returns `404`). |
| `POST`   | `/v1/tenants/{tenant_id}/projects`                  | Create a project inside a tenant.                  |
| `GET`    | `/v1/tenants/{tenant_id}/projects`                  | List projects in a tenant.                         |
| `GET`    | `/v1/tenants/{tenant_id}/projects/{project_id}`     | Get a project.                                     |
| `PATCH`  | `/v1/tenants/{tenant_id}/projects/{project_id}`     | Update project quotas.                             |
| `DELETE` | `/v1/tenants/{tenant_id}/projects/{project_id}`     | Delete an empty project (async; `202`, then `GET` returns `404`; `409` lists what to delete first). |
| `GET`    | `/v1/tenants/{tenant_id}/cap-usage`                 | Tenant cap vs allocated project quotas.            |
| `GET`    | `/v1/tenants/{tenant_id}/shared-resources`          | Resources the caller reaches through a resource-scope grant. |
| `POST`   | `/v1/tenants/{tenant_id}/role-assignments`          | Invite a user or grant a role (by `user_sub`, or `user_email` with the IdP directory). |
| `GET`    | `/v1/tenants/{tenant_id}/role-assignments`          | List members and their roles.                      |
| `DELETE` | `/v1/tenants/{tenant_id}/role-assignments/{principal_id}` | Remove a member.                             |
| `POST`   | `/v1/tenants/{tenant_id}/permissions:check`         | Ask which actions the caller may perform here.     |
| `GET`    | `/v1/tenants/{tenant_id}/directory/{users,groups}`  | IdP directory lookup for the invite picker (`501` when not configured). |
| `GET`    | `/v1/role-definitions`, `/v1/role-definitions/{key}` | Built-in role catalog.                            |

The same `role-assignments` and `permissions:check` paths exist at project scope
(`.../projects/{project_id}/...`) and on VMs, clusters, key vaults and databases
(`.../{resource}/{id}/...`).

### Project-scoped resources

Each path below is rooted at `/v1/tenants/{tenant_id}/projects/{project_id}`.

| Resource             | CRUD paths under that root                                                    |
|----------------------|-------------------------------------------------------------------------------|
| Virtual machines     | `POST/GET /virtual-machines`, `GET/DELETE /virtual-machines/{id}`             |
| Clusters (RKE2)      | `POST/GET /clusters`, `GET/DELETE /clusters/{id}`, `GET /clusters/{id}/kubeconfig`, node pools under `/clusters/{id}/node-pools/...` |
| Bastions             | `POST/GET /bastions`, `GET/DELETE /bastions/{id}`                             |
| VNets                | `POST/GET /vnets`, `GET/DELETE /vnets/{id}`                                   |
| Subnets              | `POST/GET /vnets/{vnet_id}/subnets`, `GET/DELETE /vnets/{vnet_id}/subnets/{id}` |
| Route tables         | `POST/GET/PUT/DELETE /vnets/{vnet_id}/route-tables/...`                       |
| Peerings             | `POST/GET /vnets/{vnet_id}/peerings`, `GET/DELETE /vnets/{vnet_id}/peerings/{id}` |
| DNS zones + records  | `/vnets/{vnet_id}/dns-zones/...`                                              |
| Security groups      | `POST/GET /security-groups`, rules + attachments under `/security-groups/{id}/...` |
| Key Vaults           | `/keyvaults/...`, secrets at `/keyvaults/{id}/secrets/...`, private endpoints at `/keyvaults/{id}/private-endpoints/...` |
| Databases (DBaaS)    | `POST/GET /databases`, `GET/DELETE /databases/{id}`, `GET /databases/{id}/credentials` |
| Service accounts     | `POST/GET /service-accounts`, `GET/DELETE /service-accounts/{id}`             |
| Activity             | `GET /activity` — the project's audit events, newest first                    |

### Tenant-scoped helpers

| Method | Path                                            | Description                                  |
|--------|-------------------------------------------------|----------------------------------------------|
| `GET`  | `/v1/tenants/{tenant_id}/images`                | The VM image catalog, with each image's state in the local zone. |
| `GET`  | `/v1/tenants/{tenant_id}/networks`              | List legacy bridge networks (pre-VNet).      |

### Regions and zones

| Method | Path                                                         | Description                                  |
|--------|--------------------------------------------------------------|----------------------------------------------|
| `GET`  | `/v1/regions`                                                | Regions and zones, with dc-agent health.     |
| `POST` | `/v1/admin/regions/{region}/zones/{zone}/agent-token`        | Platform-admin: mint a dc-agent token (shown once); registers the region and zone if new. |
| `GET`  | `/v1/admin/regions/{region}/zones/{zone}/inventory`          | Platform-admin: live zone inventory from its dc-agent. |

### VM image catalog

One catalog serves every zone. dc-api downloads each catalog image into every zone's Harvester cluster (namespace `dc-images`), including zones added later, and deletes images that leave the catalog once no disk uses them. Tenants only list it; platform admins manage it (`dcctl admin image`).

| Method   | Path                       | Description                                                   |
|----------|----------------------------|---------------------------------------------------------------|
| `GET`    | `/v1/admin/images`         | Platform-admin: the catalog, with each image's state per zone. |
| `POST`   | `/v1/admin/images`         | Platform-admin: add an image; every zone downloads it.        |
| `PATCH`  | `/v1/admin/images/{image}` | Platform-admin: change an image's display name.               |
| `DELETE` | `/v1/admin/images/{image}` | Platform-admin: remove an image from the catalog.             |

### Auth + meta

| Method | Path                  | Auth   | Description                                       |
|--------|-----------------------|--------|---------------------------------------------------|
| `GET`  | `/healthz`            | None   | Liveness probe.                                   |
| `GET`  | `/openapi.yaml`       | None   | Raw OpenAPI 3.0.3 spec.                           |
| `GET`  | `/docs`               | None   | Redoc HTML rendering of the spec.                 |
| `GET`  | `/v1/auth/login`      | None   | BFF login (enabled when `DCAPI_BFF_CLIENT_ID` is set). |
| `GET`  | `/v1/auth/callback`   | None   | BFF OAuth callback.                               |
| `POST` | `/v1/auth/logout`     | Cookie | BFF logout.                                       |
| `GET`  | `/v1/auth/me`         | Cookie | BFF: who am I.                                    |
| `GET`  | `/v1/agent/ws`        | Agent token | WebSocket that each dc-agent dials out to (`dcagent_` bearer token, not OIDC). |

---

## Project Structure

```
open-cloud-datacenter (controlplane)/
├── dc-api/                       Go REST API server (Go 1.26)
│   ├── cmd/dc-api/main.go        Entry point — env loading, signals, graceful shutdown
│   ├── cmd/webhook/              dc-api-webhook (VM admission webhook on the Harvester host)
│   ├── Dockerfile                Multi-stage build → distroless/static:nonroot
│   ├── openapi.yaml              The API contract
│   └── internal/
│       ├── config/               Env-var configuration (DCAPI_* prefix)
│       ├── models/               Domain types
│       ├── db/                   PostgreSQL repository + schema + migration runner
│       ├── providers/            Provider interfaces, factory, and the (region, zone) registry
│       │   ├── harvester/        Harvester driver (KubeVirt CRDs via dynamic client)
│       │   ├── rancher/          Rancher driver (REST v3)
│       │   ├── kubeovn/          KubeOVN driver (tenant VPC networking)
│       │   └── clusteraccess/    What may go through dc-agent (capability registry)
│       ├── api/
│       │   ├── middleware/       JWT auth (OIDC, provider-agnostic) + service-account tokens
│       │   ├── handlers/         One handler per resource family
│       │   └── router.go         Chi router wiring
│       ├── teardown/             Finishes async tenant and project deletes
│       └── reconciler/           Background goroutine — syncs PENDING → ACTIVE
│
├── dcctl/                        Cobra CLI (Go 1.24)
│   ├── cmd/                      login, logout, and <noun> <verb> groups (vm, vnet, project, admin, …)
│   └── internal/                 PKCE auth flow + token refresh, config, HTTP client
│
├── dc-agent/                     Per-zone agent (Go 1.26)
├── cloud-ui/                     React + Oxygen UI web app (Vite + pnpm)
├── flux/                         Flux GitOps bases (infrastructure/ + platform/)
├── examples/consumer/            Overlay templates: flux/ (control plane), flux-harvester/ (host)
├── scripts/                      bootstrap.sh, dev-up.sh, init-flux.sh, pr-scan.sh
├── .github/workflows/            Build, test, publish and release workflows (GitHub-hosted runners)
│
└── docs/                         Start at docs/README.md
    ├── dc-api-architecture.md    ⭐ Technical architecture & component overview
    ├── dc-api-internal-proposal.md  The "why" — internal proposal document
    └── asgardeo-setup.md         Identity-provider setup guide
```

---

## Contributing

See [CLAUDE.md](CLAUDE.md) for architecture decisions and design patterns.
See [`docs/README.md`](docs/README.md) for the documentation index.

Container images publish to GHCR on a dev and a release channel (see
[`flux/DEPLOY.md`](flux/DEPLOY.md#image-channels)). The Terraform provider is
not yet on the Terraform Registry, and dcctl has no published binary; build it
from source using the steps above.

---

## License

[Apache 2.0](https://github.com/wso2/open-cloud-datacenter/blob/main/LICENSE) — the license file is on the `main` branch.
