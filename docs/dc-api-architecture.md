---
title: "DC-API: Technical Architecture & Component Overview"
author: WSO2 IaaS Team
date: 2026-04-30
---

# 1. Document Purpose

This document describes how DC-API is built — the components that make it up, where they sit, how they communicate, and how the major user-visible flows work end-to-end. It is intended for engineers joining the project and for anyone reviewing the technical design. It describes the **current implementation**, last checked against the code on 2026-12-10. Planned work is tracked in GitHub issues and in the design records listed in [`README.md`](README.md).

For the *why* (the case for building DC-API at all), see `dc-api-internal-proposal.md`. This document is the *what* and the *how*.

> Diagrams in this document use a mix of ASCII (component layouts, deployment topology) and Mermaid (sequence flows). Mermaid blocks render natively on GitHub, mermaid.live, or via the `mermaid-filter` pandoc plugin. For Google Docs, render the Mermaid blocks at mermaid.live and paste images.

---

# 2. System Overview

DC-API is a Go REST service that gives engineering teams a self-service cloud experience on top of Harvester-based datacenters. It hides Harvester (the hypervisor) and Rancher (the cluster manager) from tenants. Three clients consume it: the `dcctl` CLI, the `cloud-ui` web console, and a planned Terraform provider. PostgreSQL is the system of record. Authentication is OIDC; the reference deployment uses Asgardeo. DC-API reaches a datacenter's Harvester cluster either directly through its Kubernetes API or through a `dc-agent` that dials out to DC-API (§10.2).

```
                           ┌───────────────────────────────┐
                           │  OIDC identity provider       │
                           │  (Asgardeo in the reference   │
                           │  deployment)                  │
                           └───────────────┬───────────────┘
                                           │ JWT validation (JWKS),
                                           │ BFF code exchange
                                           ▼
 ┌──────────────┐  Bearer JWT       ┌─────────────┐         ┌──────────────────┐
 │ dcctl (CLI)  │ ────────────────► │             │ ──────► │  PostgreSQL      │
 └──────────────┘                   │             │ ◄────── │  (state, audit,  │
 ┌──────────────┐  session cookie   │             │         │  quotas, RBAC)   │
 │ cloud-ui     │ ────────────────► │   DC-API    │         └──────────────────┘
 │ (browser)    │  via /v1/auth/*   │  (Go REST)  │
 └──────────────┘                   │             │ ──────► ┌──────────────────┐
 ┌──────────────┐  Bearer JWT       │             │  REST   │  Rancher         │
 │ Terraform    │ ─ ─ ─ ─ ─ ─ ─ ─ ► │             │         │  (RKE2 clusters) │
 │ provider     │                   │             │         └──────────────────┘
 │ (planned)    │                   │             │
 └──────────────┘                   │             │ ──────► ┌──────────────────┐
                                    │             │ direct  │  Harvester host  │
                                    │             │ k8s API │  cluster:        │
                                    │             │         │  KubeVirt,       │
                                    │             │ ◄────── │  KubeOVN,        │
                                    │             │  WSS    │  operators,      │
                                    │             │ (agent  │  dc-agent        │
                                    └─────────────┘ dials   └──────────────────┘
                                                     out)
```

The key design principle: **DC-API owns the contract.** Whatever happens behind the scenes with Rancher/Harvester is implementation detail. Replacing Harvester with OpenStack tomorrow does not change the API surface. Replacing Asgardeo with a different OIDC provider does not change the API surface. This is enforced through the Strategy Pattern (see §5).

---

# 3. Components

## 3.1 DC-API server

A Go 1.26 REST service. Single binary. Stateless — all state lives in PostgreSQL. Deployed by Flux as a Kubernetes Deployment (1 replica) on the control-plane cluster (§8).

Responsibilities:

- Authenticates every `/v1/*` request: an OIDC JWT in the `Authorization` header, the BFF session cookie set for cloud-ui (§7.4), or a `dcapi_sa_` service-account token
- Authorizes tenant, project and resource routes with RBAC v2: roles assigned at tenant, project or resource scope and inherited downward (see `rbac-v2.md`)
- Checks per-tenant object limits before any backend call; project capacity (CPU, memory, storage) must fit within the tenant's cap and is enforced on the cluster as a `ResourceQuota` on the project namespace
- Generates SSH keys for VMs (returned once to the caller, never stored)
- Resolves each resource's providers from its `(region, zone)` and makes the backend call directly or through that zone's dc-agent (§10.2)
- Owns a PostgreSQL row for every resource it manages
- Runs background loops: the reconciler that syncs provider state into PostgreSQL, the teardown loop that finishes tenant and project deletes (§7.5), and a sweep that removes NAT objects left by deleted VPCs (§10.1)

Key tech: chi router, zerolog structured logging, pgx for PostgreSQL, go-oidc, `client-go` dynamic client for Harvester and KubeOVN, `coder/websocket` for the agent channel, plain `net/http` for Rancher.

## 3.2 dcctl CLI

A Go 1.24 Cobra-based CLI. Built artifact distributed to engineers. Authenticates via OIDC Authorization Code + PKCE (no client secret embedded — the binary is public). Stores the access and refresh tokens at `~/.dcctl/credentials.json`, configuration at `~/.dcctl/config.yaml`, and the active tenant at `~/.dcctl/context.yaml`. When the access token has expired or is about to, dcctl renews it with the refresh token, under a lock shared by all dcctl processes; when the refresh token no longer works, the user runs `dcctl login` again.

Commands are noun-verb: `login`, `logout`, and `vm`, `cluster` (including node pools and `kubeconfig`), `bastion`, `vnet`, `subnet`, `peering`, `keyvault` (including secrets and private endpoints), `image`, `network`, `tenant` (members, service accounts), `project`, `admin` (tenants, agent tokens). Output formats: `text` (default) and `json` (`-o json`).

## 3.3 PostgreSQL (state of record)

The `resources` table holds one row per VM, cluster, bastion or volume, with `audit_events` and `quotas` beside it; further tables cover tenants and projects, networking, RBAC, managed services and regions (§6). UUID primary keys; JSONB metadata column on `resources`. Schema lives at `dc-api/internal/db/schema.sql`; it is idempotent and dc-api applies it on every startup. In the reference deployment PostgreSQL runs as a StatefulSet (`flux/platform/dc-postgres`).

## 3.4 Harvester (compute backend)

The hypervisor. DC-API talks to Harvester through the **Kubernetes dynamic client** because Harvester resources are CRDs (KubeVirt `VirtualMachine`, `harvesterhci.io/VirtualMachineImage`, etc.) — there is no Harvester REST API or Go SDK. The Harvester driver lives at `dc-api/internal/providers/harvester/client.go`. Its Kubernetes calls go through the cluster-access seam in `dc-api/internal/providers/clusteraccess/`, which sends each one either to the direct client or to the zone's dc-agent (§10.2).

## 3.5 Rancher (cluster backend)

Cluster lifecycle (RKE2 provisioning, node pools, kubeconfig retrieval). DC-API talks to Rancher's **REST API** over plain HTTPS, NOT through the rancher2 Terraform provider (which has known RKE2 cluster creation bugs). Clusters and their `HarvesterConfig` machine configs are created through the Steve API (`/v1/provisioning.cattle.io.clusters`, the same API the Rancher UI uses); kubeconfigs come from the v3 API's `generateKubeconfig` action. One Rancher client serves every zone. The driver lives in `dc-api/internal/providers/rancher/` (`client.go`, `cluster.go`, `steve.go`).

## 3.6 Identity provider

Single OIDC issuer for the whole platform; the reference deployment uses Asgardeo. `DCAPI_OIDC_AUDIENCE` lists the clients whose tokens DC-API accepts. Tenant isolation is enforced by DC-API's own `role_assignments` registry (invite-based membership, evaluated per request in code — not in Rancher configuration, and not via IdP groups). The only IdP group DC-API reads is the platform-admin group (`DCAPI_ADMIN_GROUP`); `DCAPI_PLATFORM_ADMIN_SUBS` promotes admins by `sub` instead. Automation uses DC-API-issued service-account tokens (`dcapi_sa_…`) rather than IdP credentials. An optional read-only SCIM2 directory (`DCAPI_IDP_*`) powers the invite picker (see `decisions.md` #8). Enterprise tenants use Asgardeo's federation capability for corporate SSO; DC-API still sees a single trusted issuer.

## 3.7 CI and image delivery

GitHub Actions workflows (`.github/workflows/`) run on GitHub-hosted runners. They test each component and, on merge, publish its image to `ghcr.io` (`dc-api`, `dc-webhook`, `dc-agent`, `cloud-ui`). Nothing in CI touches a cluster: Flux image automation in each deployment's overlay picks up new tags and rolls them out (§8). The earlier in-cluster runner that pushed deploys has been retired.

## 3.8 cloud-ui (web console)

React 19 + TypeScript + Vite, using Oxygen UI (`@wso2/oxygen-ui`, built on MUI); Fluent UI was removed on 2026-12-09. TanStack Query holds server state, and the typed API client is generated from `dc-api/openapi.yaml`. cloud-ui signs in through DC-API's BFF (§7.4): the browser holds only a session cookie, never a token. Code and setup: `cloud-ui/README.md`.

## 3.9 KubeOVN (tenant networking)

Tenant VNets, subnets, route tables, NSGs, peerings and private DNS are built from KubeOVN objects on the Harvester host cluster (`Vpc`, `Subnet`, `NetworkAttachmentDefinition`, static routes, ACLs). The driver is `dc-api/internal/providers/kubeovn/`.

The reference deployment runs Harvester's bundled `kubeovn-operator` add-on (KubeOVN v1.16.2); its earlier standalone upstream v1.15.4 install was retired in October 2026. dc-api works with either:

- Set `DCAPI_VPC_EXTERNAL_PROVIDER_NETWORK` and `DCAPI_VPC_EXTERNAL_VLAN_NAME` to adopt an existing ProviderNetwork and Vlan instead of having dc-api create them. dc-api checks they exist, and that the Vlan is on that ProviderNetwork, and leaves their specs alone.
- Leave them empty and dc-api creates its own ProviderNetwork (named after `DCAPI_VPC_EXTERNAL_BRIDGE`) and Vlan.
- `DCAPI_VPC_EXTERNAL_CLUSTER_NETWORK` sets the Harvester cluster-network label on dc-api's external NAD; empty derives it from the bridge name.
- In both cases dc-api creates the cluster-scoped `ovn-vpc-external-network` Subnet and its NAD (in `kube-system`), which the per-VPC NAT gateways use (§10.1).
- Set `DCAPI_VPC_EXTERNAL_SUBNET` to adopt an existing external Subnet (an underlay on a Vlan, with its NAD) as the external IP pool instead. dc-api then creates none of the above, checks that the Subnet, its Vlan, ProviderNetwork and NAD exist and agree, and names the Subnet on every NAT gateway (`spec.externalSubnets`) and EIP (`spec.externalSubnet`).

Never run the add-on and a standalone KubeOVN install on one cluster: KubeOVN's CRDs are cluster-scoped and its OVN database is a singleton, so two installs fight. See `decisions.md` #12.

dc-api also runs one small CoreDNS Deployment per VPC (`dc-api/internal/providers/kubeovn/dns.go`), pinned to a fixed IP in the VPC's first subnet and handed to VMs as their DNS server.

## 3.10 dc-agent

A small Go service (`dc-agent/`) deployed on each zone's Harvester host cluster. It dials out to DC-API over WebSocket-over-TLS (`/v1/agent/ws`) with a `dcagent_` token, so the datacenter accepts no inbound connections. Over that channel DC-API sends operations (`apply`, `delete`, `get_status`, `watch_status`, `list`, `get_object`, `get_inventory`) that the agent runs against its own cluster with its own ServiceAccount. See §10.2 and `multi-region.md`.

## 3.11 Host-cluster operators

These run on the Harvester host cluster next to KubeVirt and KubeOVN:

- **keyvault-operator** (`crds/keyvault/`) — reconciles `KeyVaultBackend` (a per-tenant OpenBao cluster) and `KeyVaultInstance` (one vault: mount, policy, AppRole). See §10.3.
- **Database operator** — reconciles `DBInstance` CRs into PostgreSQL VMs. It ships from its own repository; dc-api only creates and reads the CRs. See §10.3.
- **dc-webhook** (`dc-api/cmd/webhook/`) — a mutating admission webhook that adds KubeOVN MAC and logical-switch annotations to Rancher-provisioned VMs on KubeOVN subnets, so cluster nodes on a tenant VPC get working networking.

---

# 4. Code Structure

```
open-cloud-datacenter/                   ← this repo (control-plane code)
├── dc-api/                              ← The Go REST server (module github.com/wso2/dc-api, go 1.26)
│   ├── cmd/dc-api/main.go               ← Entry point: config, provider registry, startup bootstrap, background loops
│   ├── cmd/webhook/                     ← dc-webhook (mutating admission webhook for the host cluster)
│   ├── cmd/gen-agent-rbac/              ← Writes dc-agent's RBAC from the capability registry
│   ├── openapi.yaml                     ← API contract; served at /openapi.yaml, rendered at /docs
│   ├── test/                            ← contract and integration tests
│   ├── Dockerfile, Dockerfile.webhook   ← Multi-stage; ship distroless/static:nonroot
│   └── internal/
│       ├── config/config.go             ← All DCAPI_* env var loading (12-factor)
│       ├── models/                      ← Domain types
│       ├── db/                          ← schema.sql, migrate.go, repository (all SQL queries)
│       ├── api/
│       │   ├── router.go                ← Composition root: routes, middleware, RBAC gates
│       │   ├── auth/                    ← BFF login (/v1/auth/*) and the session cookie
│       │   ├── middleware/              ← JWT, cookie and service-account auth; tenant/project context
│       │   └── handlers/                ← One file per resource family; agentws.go = agent channel
│       ├── rbac/                        ← RBAC v2 engine, actions, built-in roles
│       ├── placement/                   ← How each resource family gets its (region, zone)
│       ├── providers/
│       │   ├── interface.go             ← Compute/Cluster/Network + managed-service interfaces (Strategy Pattern)
│       │   ├── factory.go               ← Builds the concrete drivers from env config
│       │   ├── registry.go              ← Provider set per (region, zone); agent routing decision
│       │   ├── clusteraccess/           ← Direct-or-agent seam; capabilities.go = capability registry
│       │   ├── harvester/               ← KubeVirt VMs and images
│       │   ├── kubeovn/                 ← VPC networking, NAT, per-VPC DNS, namespaces
│       │   ├── rancher/                 ← RKE2 clusters (Steve + v3 REST)
│       │   ├── kvi/                     ← Key Vault CRs + OpenBao secret proxy
│       │   ├── dbaas/                   ← DBInstance CRs
│       │   └── endpoints/               ← Private endpoints
│       ├── reconciler/                  ← Background loop: PENDING/DELETING → real state
│       ├── teardown/                    ← Finishes tenant and project deletes
│       ├── agentgw/, agentrbac/         ← Agent-channel interfaces; agent RBAC rendering
│       ├── audit/, directory/, async/   ← Audit vocabulary; SCIM2 directory; background-task tracking
│       └── webhook/                     ← dc-webhook mutation logic
│
├── dcctl/                               ← The Cobra CLI (module github.com/wso2/dcctl, go 1.24)
│   ├── cmd/                             ← One package per noun (vm, cluster, vnet, keyvault, admin, …)
│   └── internal/
│       ├── auth/                        ← PKCE login (oidc.go) and token renewal (refresh.go)
│       ├── config/                      ← ~/.dcctl/config.yaml, credentials.json, context.yaml
│       └── client/                      ← HTTP client generated from openapi.yaml; injects the Bearer token
│
├── dc-agent/                            ← Per-zone agent (module github.com/wso2/dc-agent)
├── cloud-ui/                            ← React web console
├── crds/keyvault/                       ← keyvault-operator (Kubebuilder)
├── flux/                                ← Flux bases: infrastructure/ and platform/ (see flux/README.md)
├── examples/consumer/                   ← Templates for a deployment's own Flux overlays
├── scripts/init-flux.sh                 ← Renders a Flux overlay and seals its secrets
└── docs/                                ← Docs index: docs/README.md
```

---

# 5. Design Patterns

| Pattern | Where it lives | What it gives us |
|---|---|---|
| **Strategy** | `internal/providers/interface.go` | Handlers depend on `ComputeProvider` / `ClusterProvider` / `NetworkProvider` and the managed-service provisioner interfaces only. Swapping Harvester for OpenStack means writing one new struct; nothing else changes. |
| **Factory** | `internal/providers/factory.go` | `NewComputeProvider(cfg)` returns the right driver based on `DCAPI_VM_PROVIDER` (likewise cluster and network). Adding a backend = one new case in this factory + one new package. |
| **Registry** | `internal/providers/registry.go` | `For(region, zone)` returns the provider set for one zone. Handlers and the reconciler resolve providers per resource, so a resource in another zone reaches that zone's backend. |
| **Declarative registries** | `internal/providers/clusteraccess/capabilities.go`, `internal/placement/registry.go` | One entry per resource family declares whether it may go through the agent (and the agent's RBAC for it) and how it gets its region and zone. Adding a family is one entry, not edits across several files. |
| **Repository** | `internal/db/` | All SQL queries live in one package. Handlers call repository methods, never `pool.Query()`. |
| **Dependency Injection** | `internal/api/router.go` (composition root) | `RouterDeps` bundles repo, provider resolver, provisioners, auth middleware, logger. `NewRouter(deps)` wires everything. Handlers receive their dependencies via constructor. |
| **Middleware Chain** | `internal/api/middleware/` | A composite auth middleware (service-account token, then OIDC JWT or session cookie) runs before every `/v1/*` handler; tenant and project context middleware resolve the URL slugs; each route is wrapped in an RBAC `gate`. Principal, tenant and project are read from request context, never from the raw JWT. |

The Strategy Pattern is the most consequential of these: it is what makes "swap Harvester for OpenStack" a plausible future move, and the same interfaces back the KubeOVN network provider and the Key Vault and database provisioners.

---

# 6. Data Model

PostgreSQL. `schema.sql` is the single source; the main tables are below.

## `resources`

The central registry. One row per VM, cluster, bastion or volume managed by DC-API. (VNets, subnets, key vaults, databases and other families have their own tables.)

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | Primary key. Returned to callers as the resource ID. |
| `tenant_id`, `tenant_uuid` | TEXT, UUID | The owning tenant: its slug and its immutable ID. |
| `project_id`, `project_uuid` | TEXT, UUID | The owning project. A project with resources cannot be deleted. |
| `owner_id` | TEXT | OIDC `sub` claim (user who created it). |
| `name` | TEXT | User-supplied display name. Unique per `(tenant_id, name, type)`. |
| `type` | enum | `VIRTUAL_MACHINE` \| `CLUSTER` \| `VOLUME` \| `BASTION` |
| `status` | enum | `PENDING` \| `ACTIVE` \| `FAILED` \| `DELETING` |
| `provider_type` | TEXT | Which backend handles this resource (e.g. `harvester`, `rancher`). |
| `backend_uid` | TEXT | Provider-specific ID. For Harvester VMs: `namespace:vmname`. For Rancher: `fleet-default/<cluster>`. |
| `region`, `zone` | TEXT | Where the resource lives; inherited from its VNet (§10.2). |
| `vnet_id`, `subnet_id` | UUID | The VPC attachment, when there is one. |
| `ip_address` | TEXT | Populated by the reconciler from `qemu-guest-agent` reports. |
| `metadata` | JSONB | SSH key fingerprint, Rancher cluster name, anything else. JSONB avoids migrations. |
| `created_at`, `updated_at` | TIMESTAMPTZ | `updated_at` auto-touched via trigger. |

## `audit_events`

Append-only. Every state transition recorded. **Never UPDATE or DELETE** — auditors rely on this. Each event stores a snapshot of the resource's name, type, tenant and project, and has no foreign key to the resource, so a resource's history outlives it. The project activity feed (`GET .../projects/{project_id}/activity`) reads it.

## Quotas and caps

- `quotas` — per-tenant object-count limits (`max_vms`, `max_clusters`, `max_vnets`, …) checked **before** any backend call. A `__default__` row is the fallback. Admin updates to this table are direct SQL.
- `tenants` carries the tenant's capacity cap (CPU, memory, storage), set with `PATCH /v1/admin/tenants/{tenant_id}`.
- `projects` carries each project's capacity, which must fit within the tenant cap; `project_quotas` holds per-project object counts.

## Other tables

- Tenancy and access: `tenants`, `projects`, `role_assignments`, `role_definitions`, `service_accounts`.
- Networking: `vnets`, `subnets`, `route_tables`, `route_table_associations`, `network_security_groups`, `nsg_rules`, `nsg_attachments`, `peerings`, `peering_transit_cidrs`, `private_dns_zones`, `dns_records`.
- Managed services: `key_vaults`, `private_endpoints`, `databases`, `cluster_node_pools`.
- Regions: `regions`, `zones`, `agents` (one row per connected agent, with `last_seen`), `agent_tokens` (SHA-256 digests only).

---

# 7. Key Flows (Sequence Diagrams)

## 7.1 Authentication: dcctl login (PKCE)

PKCE is used because the CLI binary is public — embedding a client secret would be insecure.

```mermaid
sequenceDiagram
    participant U as User
    participant C as dcctl
    participant B as Browser
    participant A as Asgardeo

    U->>C: dcctl login
    C->>C: Generate code_verifier (random)
    C->>C: code_challenge = SHA256(code_verifier)
    C->>C: Start localhost:8085 callback server
    C->>B: Open authorization URL with code_challenge
    B->>A: GET /authorize?...&code_challenge=...
    A->>U: Login form (username/password / federated SSO)
    U->>A: Credentials
    A->>B: 302 redirect to localhost:8085/callback?code=...
    B->>C: GET /callback?code=...
    C->>A: POST /token with code + code_verifier
    A->>C: { access_token, id_token, refresh_token }
    C->>C: Save to ~/.dcctl/credentials.json
    C->>U: "Login successful"
```

Later commands renew an expired access token with the stored refresh token (`dcctl/internal/auth/refresh.go`); the identity provider decides how long the refresh token lasts.

## 7.2 VM creation (async with reconciler)

VM creation returns `202 Accepted` immediately. Provisioning takes 2–5 minutes; the reconciler watches and updates the database when Harvester reports the VM as running. On the VPC path the VM inherits its VNet's `(region, zone)`, and the Harvester calls go to that zone, directly or through its dc-agent (§10.2).

```mermaid
sequenceDiagram
    participant C as dcctl
    participant API as DC-API
    participant DB as PostgreSQL
    participant H as Harvester (direct or via dc-agent)
    participant R as Reconciler (goroutine)

    C->>API: POST /v1/tenants/{t}/projects/{p}/virtual-machines (Bearer JWT)
    API->>API: Authenticate; resolve tenant + project; RBAC gate
    API->>DB: SELECT quota, count VMs for the tenant
    Note over API: Quota check fails fast if exceeded
    API->>DB: Read the VNet + subnet; inherit (region, zone)
    API->>API: Resolve that zone's compute provider
    API->>API: Generate SSH key pair (ECDSA P-256)
    API->>DB: INSERT INTO resources (status='PENDING')
    API->>DB: INSERT INTO audit_events (action='CREATE')
    API-->>C: 202 Accepted { id, status: PENDING, ssh_private_key }
    Note over C: Private key returned ONCE; never stored server-side
    API->>H: Apply KubeVirt VM manifest (cloud-init incl. SSH pubkey), in the background
    API->>DB: UPDATE resources SET backend_uid=...

    loop Every 60s
        R->>DB: SELECT * FROM resources WHERE status IN ('PENDING','DELETING')
        R->>H: GetVM(backend_uid) through the resource's zone
        H-->>R: VirtualMachineInstance status (phase, IP)
        R->>DB: UPDATE resources SET status='ACTIVE', ip_address=...
        R->>DB: INSERT INTO audit_events (action='STATUS_CHANGE')
    end

    C->>API: GET /v1/tenants/{t}/projects/{p}/virtual-machines/{id} (poll)
    API->>DB: SELECT * FROM resources WHERE id=...
    API-->>C: { status: ACTIVE, ip_address: 10.x.x.x }
```

## 7.3 Cluster creation + kubeconfig retrieval

Clusters take longer (~10–12 min for a 3-node RKE2). Same async pattern; kubeconfig is fetched on-demand once the cluster is `ACTIVE`. On the VPC path each node VM gets a management NIC (`DCAPI_CLUSTER_MGMT_NAD`) and a NIC on the tenant subnet.

```mermaid
sequenceDiagram
    participant C as dcctl
    participant API as DC-API
    participant DB as PostgreSQL
    participant H as Harvester (direct or via dc-agent)
    participant Ranch as Rancher

    C->>API: POST /v1/tenants/{t}/projects/{p}/clusters
    API->>API: Authenticate, RBAC gate, quota check
    API->>DB: INSERT resources (type=CLUSTER, status=PENDING)
    API-->>C: 202 Accepted { id, status: PENDING }
    API->>H: Create cloud-provider ServiceAccount, RoleBinding, token Secret
    API->>Ranch: Steve: harvesterconfig Secret + HarvesterConfig per node pool
    API->>Ranch: Steve: POST provisioning.cattle.io Cluster
    Ranch-->>API: Cluster created
    API->>DB: UPDATE resources SET backend_uid=fleet-default/<name>

    Note over C,Ranch: Reconciler polls Rancher every 60s; transitions PENDING→ACTIVE

    C->>API: GET .../clusters/{id}
    API-->>C: { status: ACTIVE }
    C->>API: GET .../clusters/{id}/kubeconfig
    API->>Ranch: POST /v3/clusters/{id}?action=generateKubeconfig
    Ranch-->>API: kubeconfig YAML
    API-->>C: kubeconfig bytes
    C->>C: Save to --file path
```

## 7.4 Browser login: cloud-ui through the BFF

DC-API acts as a backend-for-frontend (BFF) for cloud-ui. It is a confidential OIDC client (`DCAPI_BFF_CLIENT_ID`, `DCAPI_BFF_CLIENT_SECRET`), and the `/v1/auth/*` routes exist only when `DCAPI_BFF_CLIENT_ID` is set. There is no separate SPA client (`decisions.md` #13).

```mermaid
sequenceDiagram
    participant B as Browser (cloud-ui)
    participant API as DC-API (BFF)
    participant A as Identity provider

    B->>API: GET /v1/auth/login?return_to=...
    API->>API: PKCE verifier + nonce sealed in a short-lived state cookie
    API-->>B: 302 to the authorize endpoint
    B->>A: Login
    A-->>B: 302 to /v1/auth/callback?code=...
    B->>API: GET /v1/auth/callback?code=...
    API->>A: Exchange code + verifier (client secret)
    A-->>API: access, ID and refresh tokens
    API-->>B: Set dcapi_session (AES-256 encrypted, HttpOnly); 302 to cloud-ui
    B->>API: /v1/* with the cookie, no Authorization header
    API->>API: Auth middleware takes the access token from the cookie and validates it
```

`GET /v1/auth/me` returns the signed-in identity and `POST /v1/auth/logout` clears the cookie and ends the IdP session. When the access token in the cookie expires, requests get 401 and the user signs in again; the stored refresh token is not used for renewal yet. `DCAPI_BFF_SESSION_SECRET` is the cookie key; changing it ends every session.

## 7.5 Tenant and project delete

- `DELETE /v1/tenants/{t}/projects/{p}` returns 409 while the project still has resources; otherwise it marks the project `DELETING` and returns 202. `DELETE /v1/admin/tenants/{t}` (platform admin) returns 409 while the tenant has any project. dcctl: `dcctl project delete`, `dcctl admin tenant delete`.
- `internal/teardown` finishes the delete: it deletes the namespace, waits until it is gone, then removes the rows (for a tenant, also its service accounts and role assignments). The handler follows its own delete for up to 3 minutes; a background loop resumes anything still `DELETING` every 60 seconds, including after a restart. Steps run under the row lock and are idempotent.
- Namespace guards: dc-api deletes a namespace only when it carries `dc-api/managed=true` and its owner-UUID label matches the tenant or project being deleted. It refuses while live VMs remain (and, for a project namespace, volumes), and the delete is preconditioned on the namespace UID it checked. A namespace owned by someone else is left in place.

---

# 8. Deployment Topology

Deployments use Flux GitOps on two clusters (`decisions.md` #10). This repo ships the Flux bases; each deployment keeps its own overlays in its own repository, pinned to a ref of this one (templates: `examples/consumer/flux/` and `examples/consumer/flux-harvester/`). Terraform bootstraps the clusters and Flux itself; Flux applies the workloads.

```
┌─ Control-plane cluster (RKE2; VMs on Harvester in the reference deployment) ─┐
│  Flux  flux/infrastructure  sealed-secrets, cert-manager, ingress-nginx      │
│        flux/platform        dc-api, dc-postgres, cloud-ui                    │
└────────────────────────────────────┬─────────────────────────────────────────┘
                                     │  dc-api ──► Harvester Kubernetes API (direct path)
                                     │  dc-api ◄── dc-agent, WSS on 443 (agent path)
                                     │  dc-api ──► Rancher REST API (tenant RKE2 clusters)
┌────────────────────────────────────┴─────────────────────────────────────────┐
│  Harvester host cluster                                                      │
│  Flux       cert-manager, keyvault-operator, dc-webhook, dc-agent            │
│  Add-on     kubeovn-operator (tenant SDN)                                    │
│  Also       the database operator, for databases (own repository)            │
│  Workloads  tenant VMs, RKE2 node VMs, OpenBao clusters, database VMs,       │
│             per-VPC NAT gateways and CoreDNS, private-endpoint proxies       │
└──────────────────────────────────────────────────────────────────────────────┘
```

- `scripts/init-flux.sh init` renders a deployment's control-plane overlay; `seal` adds its sealed secrets (Rancher token, Harvester kubeconfig, BFF client and session key, IdP directory client, Postgres password, ingress TLS pair) against the cluster's sealed-secrets controller.
- CI publishes images; Flux image automation in the overlay rolls new tags out (§3.7).
- The pre-Flux manifests and runbook were removed on 2026-12-09.

The DC-API control plane runs **inside Harvester** in the reference deployment (on a guest RKE2 cluster), not on bare metal, so the control plane uses the same substrate as the workloads it manages. Deployment is described in [`flux/DEPLOY.md`](../flux/DEPLOY.md).

---

# 9. API Surface

The authoritative list is `dc-api/openapi.yaml`, served unauthenticated at `/openapi.yaml` and rendered at `/docs`.

| Path | Purpose |
|---|---|
| `GET /healthz`, `/openapi.yaml`, `/docs` | Probes and the API spec (no auth) |
| `/v1/auth/login`, `/callback`, `/logout`, `/me` | BFF browser login (§7.4) |
| `GET /v1/agent/ws` | dc-agent channel; `dcagent_` bearer token, not OIDC |
| `GET /v1/tenants`, `/v1/role-definitions`, `/v1/regions` | The caller's tenants, the role catalog, region and zone health |
| `/v1/admin/tenants[/{tenant_id}]` | Platform admin: create a tenant, set its cap, delete it |
| `/v1/admin/regions/{region}/zones/{zone}/agent-token`, `/inventory` | Platform admin: mint an agent token; read a zone's live inventory through its agent |
| `/v1/tenants/{tenant_id}/…` | `projects`, `role-assignments`, `directory/users` and `/groups`, `images`, `networks`, `cap-usage`, `shared-resources`, `permissions:check` |
| `/v1/tenants/{tenant_id}/projects/{project_id}/…` | `virtual-machines`, `bastions`, `clusters` (with `node-pools`, `kubeconfig`), `vnets` (with `subnets`, `route-tables`, `peerings`, `dns-zones`), `security-groups`, `keyvaults` (with `secrets`, `credentials`, `private-endpoints`), `databases`, `service-accounts`, `role-assignments`, `activity`, `permissions:check` |

Most creates and deletes return `202 Accepted` and finish in the background. The tenant and project come from the URL: middleware resolves them, and RBAC v2 decides from the caller's role assignments whether the action is allowed. A caller cannot act in a tenant where it holds no role.

---

# 10. Operational Aspects

What's in place:

- **Structured logging.** All logs are JSON via zerolog. Log lines include method, path, status, duration_ms, remote address. Easy to ingest into Loki/Elastic.
- **Health probes.** `/healthz` is the liveness/readiness endpoint. Probes hit it without auth.
- **Audit trail.** Every state change lands in `audit_events`. Append-only; history outlives the resource (§6).
- **Authorization.** RBAC v2 is enforced on every tenant, project and resource route. Only the built-in roles exist; custom roles are not exposed through the API.
- **Graceful shutdown.** `main.go` traps SIGTERM, stops accepting new requests, waits for in-flight handlers, then waits for tracked background provisioning goroutines (`internal/async`) before exiting.
- **CI/CD.** GitHub-hosted workflows build and publish images; Flux rolls them out (§3.7, §8).

What's not in place yet:

- **Metrics.** No Prometheus endpoint. Plan: add `/metrics` exposing handler latency histograms, reconciler tick counters, provider call counts.
- **Tracing.** No OpenTelemetry instrumentation. Plan: wrap handlers and provider calls with spans; export to a collector.
- **Backup / disaster recovery.** PostgreSQL runs as a StatefulSet with a persistent volume. No automated dumps yet. Plan: nightly `pg_dump` to S3-compatible storage.
- **HA.** Single replica today. Scaling to 2+ needs leader election for the reconciler (only one replica should reconcile to avoid duplicate provider calls).

## 10.1 VPC outbound (automatic SNAT)

Every VPC created by DC-API gets automatic outbound internet access via SNAT — this is invisible to tenants. There is no API surface for it; it is platform infrastructure.

**Mechanism.** DC-API uses three KubeOVN CRDs: a `VpcNatGateway` (a privileged pod that acts as the SNAT device for the VPC), an `IptablesEIP` (the external IP assigned to the gateway), and an `IptablesSnatRule` (the `0.0.0.0/0` rule that NATs all VPC-egress traffic through the EIP). A `0.0.0.0/0` static route is also patched into the OVN logical router for the VPC so traffic destined for the internet has a next-hop. KubeOVN places the gateway's StatefulSet in `kube-system`.

**When.** The NAT chain is created when the first subnet of a VPC is created, and removed when its last subnet, or the VNet, is deleted. If the NAT objects cannot be removed, the delete stops so the user can retry, rather than leave an external IP held.

**External IPs.** dc-api does not pick the EIP: KubeOVN's IPAM allocates it from the external subnet named on the gateway and the EIP. By default that is dc-api's own `ovn-vpc-external-network` subnet (`DCAPI_VPC_EXTERNAL_CIDR`, gateway `DCAPI_VPC_EXTERNAL_GATEWAY`), whose `excludeIps` hold the gateway and every entry in `DCAPI_VPC_EXTERNAL_RESERVED_IPS` (host nodes, VIPs, load balancers), so KubeOVN never hands those out. With `DCAPI_VPC_EXTERNAL_SUBNET` set it is that adopted subnet, whose `excludeIps` are the operator's. A gateway keeps the external subnet it was created with: switching the setting moves no existing VPC, and an EIP added to an existing gateway comes from the gateway's subnet. The assigned EIP is stored on the VNet row for display.

**Cluster CNI compatibility.** SNAT operates at the VPC logical-router boundary, not inside VMs. Traffic from any cluster CNI (Cilium, Calico, Flannel) is VXLAN-encapsulated by the time it reaches the SNAT rule — the cluster CNI is completely opaque to the SNAT layer.

**Startup and sweep.** On every startup, after bootstrapping the external network (§3.9), a backfill iterates the local zone's ACTIVE and PENDING VNets and provisions any NAT objects that are missing; failures are logged at WARN and do not block startup. A background sweep every 10 minutes removes NAT gateways, EIPs and SNAT rules whose VPC is gone.

**Scope.** NAT is local-zone only: it runs against dc-api's direct client, so a VNet in a remote zone, or any zone when `DCAPI_ZONES_ENABLED=true`, gets no NAT yet (§10.2).

**Implementation files.** `internal/providers/kubeovn/nat.go` (KubeOVN CRD operations, bootstrap, sweep), `internal/api/handlers/subnet.go` (provision on first subnet, remove with the last) and `vnet.go` (remove on VNet delete), `cmd/dc-api/main.go` (`runNATBackfill`, `RunNATSweep`).

## 10.2 Regions, zones and the agent

DC-API treats each Harvester cluster as a zone within a region (`regions` and `zones` tables). Every regional resource records a `(region, zone)`: VNets, key vaults, databases and private endpoints are stamped with `DCAPI_LOCAL_REGION` / `DCAPI_LOCAL_ZONE` (VNet create may name a zone instead), and VMs, clusters and bastions inherit their VNet's (`internal/placement/`).

- **Provider registry** (`internal/providers/registry.go`). One provider set per `(region, zone)`; handlers and the reconciler call `For(resource.Region, resource.Zone)`. With `DCAPI_ZONES_ENABLED=false` (the default) the local zone's set uses `DCAPI_HARVESTER_KUBECONFIG`, and other zones in the catalog get agent-only sets. With `DCAPI_ZONES_ENABLED=true` every zone is agent-only and dc-api holds no kubeconfig. An unknown zone, or a remote zone without a connected agent, returns an error; it never falls back to the local cluster.
- **Agent registration.** `POST /v1/admin/regions/{region}/zones/{zone}/agent-token` (`dcctl admin agent-token create`) records the region and zone if new and returns a `dcagent_` token once. The token fixes the agent's zone. Zone health in `GET /v1/regions` comes from the agent's last ping.
- **Capability registry** (`internal/providers/clusteraccess/capabilities.go`). One entry per resource family lists which operations may go through the agent and which verbs the agent's ServiceAccount gets. `make gen-agent-rbac` writes `flux/platform/dc-agent/base/rbac.yaml` from it, and a test fails if the two drift.
- **Per-call routing.** An operation goes through the agent only when the family allows it, `DCAPI_AGENT_ROUTE_READS` (reads) or `DCAPI_AGENT_ROUTE_WRITES` (writes) is on, and an agent for that zone is connected. Both toggles default to off; otherwise the local zone uses the direct client.
- **Coverage.** Through the agent: VMs, VM images, VPCs, subnets and NADs (including the peering, route-table and NSG writes), and the ServiceAccount, RoleBinding and Secret that cluster nodes use. Still direct, local cluster only: NAT gateways, per-VPC DNS, private DNS records, namespaces and quotas, key vaults, databases, private endpoints, and Rancher.

Design and phase status: `multi-region.md` (§13).

## 10.3 Managed services: Key Vault and databases

**Key Vault.** dc-api creates one `KeyVaultBackend` per tenant, which keyvault-operator turns into an OpenBao HA Raft cluster in the tenant namespace (`dc-tenant-<tenant>`), and one `KeyVaultInstance` per vault, which gets its own mount, policy and AppRole. Credentials are shown once (`.../keyvaults/{id}/credentials`) and can be rotated. Secret reads and writes (`.../keyvaults/{id}/secrets`) go to the OpenBao leader through the Kubernetes API server's pod proxy, so dc-api needs no network path to OpenBao. Tenant VMs reach a vault through a **private endpoint**: an IP in the tenant subnet (a KubeOVN `Vip`) on a two-NIC nginx proxy Deployment that forwards to the backend, plus a record in the VPC's CoreDNS. Code: `internal/providers/kvi/`, `internal/providers/endpoints/`, `internal/api/handlers/keyvault*.go` and `private_endpoint.go`. Design: `kvi-controller-design.md`.

**Databases.** dc-api creates one `DBInstance` CR (`dbaas.opencloud.wso2.com/v1alpha1`) per database. The database operator, which ships from its own repository and runs on the host cluster, provisions a KubeVirt VM running PostgreSQL. The instance attaches to a tenant VPC subnet and uses the VPC's DNS server; credentials are shown once. `GET` overlays the live CR status on the row. Delete removes the CR (the operator's finalizer cleans up) and the row. Code: `internal/providers/dbaas/`, `internal/api/handlers/database.go`. Operator contract: `managed-services-integration.md`.

---

# 11. Where to look next

| Question | Document |
|---|---|
| Which docs are current? | [`README.md`](README.md) (docs index) |
| Why are we building this? | `dc-api-internal-proposal.md` |
| How do I run it locally? | `local-dev.md` |
| How do I deploy it? | [`flux/DEPLOY.md`](../flux/DEPLOY.md) |
| Which decisions are settled, and what replaced what? | `decisions.md` |
| How does authorization work? | `rbac-v2.md` |
| How do regions, zones and dc-agent work? | `multi-region.md` |
| Asgardeo configuration details | `asgardeo-setup.md` |
| Hands-on architectural conventions | `CLAUDE.md` (root of repo) |

For implementation questions about a specific package, the package-level Go doc comment in each file is the source of truth.
