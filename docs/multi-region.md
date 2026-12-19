---
title: "Multi-Region: One Control Plane, Many Datacenters"
author: WSO2 IaaS Team
date: 2026-06-12
---

# 1. Document Purpose

This document is the in-repo design reference for taking DC-API from a single-site control plane to one that deploys and manages resources across many datacenters — the way a public cloud exposes regions. It consolidates the design discussed and agreed in [discussion #157](https://github.com/wso2/open-cloud-datacenter/discussions/157) (including the agent-scope addendum). For the current single-site architecture this design extends, see [`dc-api-architecture.md`](dc-api-architecture.md).

Status (checked against the code on 2026-12-10): design accepted. Phases 0–2 are mostly implemented and phase 3 is not; §13 lists what is done and what is left. `dc-agent/` implements protocol v0 and the v1 operations, and dc-api can route VM, image, network and cluster-bootstrap operations through it. NAT, per-VPC DNS, namespaces, key vaults, databases, private endpoints and Rancher still use dc-api's direct credentials (§13.2).

---

# 2. Problem

DC-API today manages exactly one site: one Harvester cluster, one Rancher server, one KubeOVN fabric, configured by a single set of `DCAPI_*` env vars. A second datacenter is coming online, and the product goal is one control plane that deploys and manages resources across many datacenters without tenants ever caring where dc-api itself runs.

Two hard requirements shape the design:

1. **Symmetry.** The control plane is hosted *inside* one of the datacenters, but it must talk to its local region exactly the way it talks to every remote region. No in-cluster shortcuts, no privileged local path — relocating the control plane must be a redeploy, not a redesign.
2. **Zones from day one.** A region may eventually contain more than one Harvester cluster. The model is `region → zone`, where a zone is one Harvester (+ its Rancher); naming and schema assume this even while every region has exactly one zone.

---

# 3. Region → Zone Model

Regions and zones become first-class API objects:

- `GET /v1/regions` lists regions and their zones with health.
- Every *regional* resource (VNet, VM, cluster, bastion, volume) carries an immutable `region` (and eventually `zone`) attribute.
- Tenants and projects stay region-agnostic — only resources are placed.

A **zone** is one Harvester cluster plus its Rancher. A **region** is a datacenter containing one or more zones. The schema and naming assume multi-zone from the start so the model never needs a painful retrofit, even though every region ships with exactly one zone initially.

---

# 4. Containment Validation

Placement is validated by containment, not special-casing:

- A VM's region derives from its VNet; a cluster's from its VNet; a bastion's from its VNet.
- Creating a VM in region B against a VNet in region A is a `422` with a clear message — the parent resource's region is authoritative.
- Only **root resources** (VNets, key vaults) take region as a free choice at creation.
- VNet peering stays same-region until a cross-region fabric exists.

This keeps region handling out of individual handlers: resolve the parent, inherit its region, reject mismatches uniformly.

---

# 5. Provider Registry

The Strategy/Factory layer already isolates handlers from backends (see [`dc-api-architecture.md`](dc-api-architecture.md) §5). The singleton provider set becomes a registry keyed by region/zone:

```go
providers.For(region, zone)  // → the same Compute/Cluster/Network interfaces
```

- Handlers resolve the registry through the resource's region; nothing else about handler code changes.
- The reconciler runs **per-region loops**, so one region's outage cannot stall another region's reconciliation.
- The registry abstracts the transport: phase 1 may back it with direct connections over existing private connectivity; the agent transport (§6) slots in later *without API changes*.

---

# 6. Agent Transport: Outbound WSS on 443

Rather than routing the control plane into each datacenter's management network (site-to-site tunnels, O(n²) growth, inbound firewall holes), each region runs a small **dc-agent** that dials *out* to the control plane over WebSocket-over-TLS on 443 — internet-traversable, TLS end to end, nothing inbound to any datacenter. This is the same topology Rancher's cattle-agent, Azure Arc, and GitHub runners use, and the easier story to defend with security teams: each datacenter only ever opens an outbound HTTPS connection.

```
┌──────────────────────────────┐          ┌─────────────────────────────┐
│  Datacenter / Region A       │          │  Control plane (hosted in   │
│  ┌────────────┐              │   WSS    │  one of the regions)        │
│  │  dc-agent  │ ─────────────┼──443───► │  dc-api  /v1/agent/ws       │
│  └─────┬──────┘   dials OUT  │          │                             │
│        │ local creds only    │          │  PostgreSQL (no region      │
│  Harvester / Rancher / OVN   │          │  credentials stored)        │
└──────────────────────────────┘          └──────────────▲──────────────┘
┌──────────────────────────────┐                         │
│  Region B (local to the CP)  │   identical agent, same │
│  ┌────────────┐              │   endpoint — symmetry   │
│  │  dc-agent  │ ─────────────┼─────────────────────────┘
│  └────────────┘              │
└──────────────────────────────┘
```

Key properties:

- **Credentials stay regional.** The agent holds the region's credentials (Harvester kubeconfig, Rancher token) *locally* — they never leave the datacenter and never sit in the control-plane DB. This strengthens the existing "credentials never leave dc-api" principle into "credentials never leave their region".
- **Desired state flows down, status flows up.** The control plane sends desired-state operations down the established channel; the agent executes against its local Harvester/Rancher/KubeOVN and streams results back. dc-api's async 202-plus-reconciler model already absorbs the eventual consistency.
- **The local region runs the identical agent**, connecting to the control plane's service address like any other region — symmetry by construction.
- **Liveness is health.** Per-zone agents (or one agent per region managing its zones) keep the blast radius small; agent liveness doubles as the region/zone health signal surfaced in `GET /v1/regions` and the dashboard.

## 6.1 Region registration and bootstrap tokens

Admin-driven and API-managed:

1. `POST /v1/admin/regions` creates the region and mints a **one-time agent bootstrap token**.
2. The agent is deployed in the datacenter with that token and dials in.
3. The agent completes a token exchange and receives its long-lived identity (mTLS cert or rotating token).
4. Decommissioning a region = revoking the agent identity.

No region credentials are ever uploaded to the control plane.

---

# 7. Protocol v0

The implemented connection-lifecycle protocol between dc-agent and dc-api. JSON text frames over the WebSocket, discriminated by a `type` field; the JSON wire format is the compatibility contract between the two codebases (they share no Go package). The agent-side definitions live in `dc-agent/internal/protocol/`.

**Connection:** the agent dials `GET /v1/agent/ws` over TLS with header `Authorization: Bearer dcagent_<token>`.

| Direction | Frame | When |
|---|---|---|
| agent → server | `{"type":"hello","region":"…","zone":"…","version":"…"}` | First frame after connect |
| server → agent | `{"type":"hello_ack","agent_id":"<uuid>"}` | Reply to `hello` |
| agent → server | `{"type":"ping","ts":"<RFC3339>"}` | Every 30 seconds |
| server → agent | `{"type":"pong","ts":"<RFC3339>"}` | Reply to `ping` |

Liveness and reconnect semantics:

- The server enforces a **~120s read deadline**; the 30s ping cadence gives four chances per window before the server tears the connection down.
- On any disconnect, the agent reconnects with **exponential backoff + jitter (1s → 60s cap)**, forever.
- Receivers **tolerate unknown frame types** (log and ignore) so newer peers can introduce frames without breaking older ones.

## 7.1 Planned operation verbs (protocol v1)

Every provider operation the agent will execute is ultimately a Kubernetes CR manipulation (KubeVirt VMs, KubeOVN VPCs/Subnets, managed-service instance CRs), so the protocol's core verbs are **generic manifest primitives**, with typed provider operations riding on them:

| Verb | Semantics |
|---|---|
| `Apply(manifest)` | Server-side-apply a manifest against the agent's local cluster |
| `Delete(gvr, ns, name)` | Delete an object |
| `GetStatus(gvr, ns, name)` | Read an object's status once |
| `WatchStatus(gvr, ns, name)` | Stream status changes back up the channel |

These extend the `type` space of the v0 framing — the envelope and connection lifecycle do not change. This keeps the protocol stable as services are added: a new managed service is new CRs through the same four verbs, not new protocol.

---

# 8. Quotas and Placement

Tenant caps and project quotas become **per-region** — a region's capacity is physically its own, mirroring how public clouds scope quota by region. The existing hybrid quota model (dc-api-layer enforcement mirrored as Kubernetes `ResourceQuota`) applies per region.

Project presence in a region materializes **lazily**: the per-project namespace/quota mirror is provisioned in a region the first time the project deploys there, not eagerly in every region at project creation. Regions stay cheap to add; projects stay cheap to create.

---

# 9. Image Catalogs

Images are **per-region catalogs** — an image must exist on each region's Harvester to be usable there. Whether catalogs are centrally synced (a registry with per-region sync jobs) or per-region curated (with a naming convention) is an open question (§14).

---

# 10. DR and Data-Plane Independence

If the control plane's host datacenter is lost, **workloads in other regions keep running unmanaged** — the data plane does not depend on the control plane's availability. DR for the control plane is:

- a PostgreSQL replica/backup shipped to another region, plus
- a redeploy-from-GitOps runbook (the control plane is stateless apart from the DB; see [`flux/DEPLOY.md`](../flux/DEPLOY.md)).

The audit/activity framework and RBAC are region-agnostic already — events and grants reference resources, not sites.

---

# 11. Agent Scope: Manifest Primitives vs the Per-Service Operators

A scope question resolved in the discussion's addendum: since the agent is deployed onto each Harvester at bootstrap, could it also apply Kubernetes manifests on command — and eventually replace the separate per-service operators (key vault, database, …) running on every Harvester?

**1. Generic manifest primitives: yes, in protocol v1 — essentially free.** The agent must hold a local Kubernetes client regardless, because every provider operation it executes *is* a CR manipulation. So the core verbs are generic from day one (§7.1), and typed provider operations ride on them. This costs nothing extra and keeps the protocol stable as services are added.

**2. Operator delivery through the agent: yes, a near-term win.** Today each operator (and its CRDs) is delivered to each Harvester out-of-band. With manifest primitives, the control plane can ship and upgrade the operators *through the agent* at bootstrap — one delivery channel per datacenter, no per-operator installation plumbing, and operator versions become control-plane-managed facts.

**3. Replacing the operators with the agent: deferred, deliberately.** "Apply manifests" is not what the operators are for. The key-vault controller (~1,500 lines) watches CRs in a continuous reconcile loop with requeues, discovers the Raft leader pod among the vault replicas, drives the vault's own API (mounts, policies, AppRoles), handles unseal flows, and runs finalizer cleanup that connects *into* the service before letting CRs go. The database operator has the same shape per the managed-services framework contract. Replacing them means the agent would have to *host controller loops* (an embedded controller-runtime manager with per-service reconciler modules) — coherent as a future architecture ("one agent, many controllers" would collapse N operator Deployments per Harvester into one binary), but it couples agent releases to every service's controller code, unions their RBAC into one identity, and makes the agent the largest possible blast radius. That trade is not worth taking while the operator count is small.

**Revisit trigger for #3:** when the per-Harvester operator count or their upgrade orchestration becomes a real operational burden. The migration path is incremental — the agent already speaks the manifest/status/watch primitives, so individual operators can be absorbed as embedded reconciler modules one service at a time, without protocol changes.

---

# 12. What Does Not Change

- The public API hierarchy (`Tenant → Project → Resource`) and its independence from Rancher/Harvester concepts.
- The Strategy/Factory isolation of handlers from providers — the registry is a keying change, not a redesign.
- The async 202-plus-reconciler model — it already absorbs the eventual consistency the agent channel introduces.
- RBAC and audit — both reference resources, which now happen to carry a region attribute.

---

# 13. Phasing

| Phase | Scope | Status (2026-12-10) |
|---|---|---|
| 0 — schema readiness | `region`/`zone` columns on regional tables (defaulted to the current site), read-only in API/UI. Cheap; protects against painful retrofits. | **Done.** `region` and `zone` columns on `resources`, `key_vaults`, `databases`, `private_endpoints` and `vnets`, with existing rows backfilled to the seeded region and zone (`dc-api/internal/db/schema.sql`). Not done: a foreign key from `(region, zone)` to `zones`; the columns are plain `TEXT`. |
| 1 — model + registry | Region/zone API objects, per-region provider registry, containment validation, region in create flows (CLI flag, UI selector), per-region reconcilers, per-region quotas. | **Mostly done.** `GET /v1/regions` with health derived from each zone's agent `last_seen`; a provider registry keyed by `(region, zone)` (`dc-api/internal/providers/registry.go`); containment through the placement registry (`dc-api/internal/placement`), which returns 400 on a cross-region mismatch and 422 on a cross-zone one; VNet create takes a `region` and an optional `zone` (dcctl `vnet create --region --zone`; cloud-ui has a zone picker and offers a single region). Not done: per-region reconciler loops (one reconciler resolves each resource's zone and isolates failures per resource), per-region quotas. One image catalog serves every zone: dc-api downloads each catalog image into every zone, including new ones as their agent connects (`dc-api/internal/imagecatalog`). The tenant image list shows each image's state in one zone: the local zone, unless `region` and `zone` (`dcctl image list --region --zone`) name another. cloud-ui's create forms ask about the selected VNet's zone. |
| 2 — agent transport | dc-agent (WSS dial-out, bootstrap-token registration, credential locality), control plane speaks to ALL regions — including local — through agents. Region health surfaced. | **Mostly done.** dc-agent dials `/v1/agent/ws` with a `dcagent_` token minted per `(region, zone)` by `POST /v1/admin/regions/{region}/zones/{zone}/agent-token` (`dcctl admin agent-token create`). Protocol v1 operations: `apply`, `delete`, `get_status`, `watch_status`, `list`, `get_object`, `get_inventory`. Routing is per resource family (§13.2) and off by default (`DCAPI_AGENT_ROUTE_READS`, `DCAPI_AGENT_ROUTE_WRITES`). `DCAPI_ZONES_ENABLED=true` makes every zone, the local one included, agent-only, with no Harvester kubeconfig in dc-api. Not done: the one-time token exchange of §6.1 (tokens are long-lived bearer tokens stored as SHA-256 digests, with no revoke endpoint); the families §13.2 lists as direct, which run only against the local cluster of a single-cluster deployment (`DCAPI_ZONES_ENABLED=false`); Rancher credential locality (dc-api holds the one Rancher token that every zone shares). |
| 3 — second region GA | Bootstrap the new datacenter via the agent, image catalog story, runbooks, dashboards. | **Not done.** Depends on the direct-only families in §13.2 moving to the agent. The image catalog part is done: a new zone gets every catalog image when its agent first connects. |
| later | Cross-region VNet peering, placement policies, DR automation, multi-zone scheduling within a region. | Not started. |

The bias recorded in the discussion: ship multi-region *semantics* first behind the registry (phase 1, over existing private connectivity), so the agent slots in as a transport later without API changes.

## 13.1 Zone single-source-of-truth (phase-2 follow-up, shipped)

The agent's `(region, zone)` is established **once, at token mint** (`POST /v1/admin/regions/{region}/zones/{zone}/agent-token` → `EnsureRegionZone` into `regions`+`zones` → `CreateAgentToken`) and recorded only in the `agent_tokens` row. That row is the **single source of truth** for which zone a credential carries. On connect, dc-api's `LookupAgentToken(hash) → (region, zone)` is authoritative and **overrides** the agent's `hello` claim. Everything else derives from the token:

- **Agent identity.** `DCAGENT_ZONE` / `DCAGENT_REGION` are no longer required and are **ignored for identity**. They are still read into config so they continue to flow onto the `hello` frame (byte-identical wire for existing overlays), but a missing value is no longer fatal and a present value is advisory only. The agent fails fast solely on a missing/invalid token. A one-time deprecation `Warn` fires if either env var is set.
- **Loud validation replaces silent fallback.** The original incident (a token minted for one zone while dc-api routed to a different `DCAPI_LOCAL_ZONE`) was invisible: dc-api found no agent for its configured zone and **silently** used the direct path. Two checks now make this visible: (a) at startup dc-api logs the local region and zone and the reads/writes/gateway toggles; (b) at routing time, if a verb's toggle is on but no agent is connected for the resource's zone, dc-api logs a **rate-limited** `WARNING` (at most once per zone per interval). For the local zone the call then takes the direct path; for a remote zone it fails with an error. A connect-time check also exists: an agent whose token zone differs from the local zone gets an informational log line, not a warning, because route-by-resource-zone (below) sends it traffic for resources placed in its zone.

### Route-by-resource-zone (shipped 2026-06-24)

The earlier phase-2 work kept `DCAPI_LOCAL_ZONE` as the routing key, because deriving the zone from "the registered agent" breaks with 0 agents at boot or N agents in N zones. The fix that removed it as a routing key is route-by-resource-zone: each resource carries its zone and is routed by it.

- **Model.** `zone TEXT` sits beside `region` on `resources`, `key_vaults`, `databases`, `private_endpoints` and `vnets`; existing rows were backfilled to the seeded zone. The placement registry (`dc-api/internal/placement/registry.go`) declares how each family gets its `(region, zone)`: VNets, key vaults, databases and private endpoints are root families stamped with the local region and zone; VNet create may name a zone instead. VMs, clusters and bastions inherit both from their parent VNet; subnets, route tables, NSGs, peerings and DNS zones derive them from the parent VNet by containment. A cross-zone mismatch is a `422` and a cross-region one a `400`. Not done: the composite foreign key from `(region, zone)` to `zones`.
- **Routing.** The registry holds one provider set per zone. In single-cluster mode (`DCAPI_ZONES_ENABLED=false`) the local set is built at startup from the Harvester kubeconfig. A set for any other zone in the `zones` catalog is built on first use and is agent-only. An unknown zone returns an error and builds nothing. Handlers and the reconciler call `For(resource.Region, resource.Zone)` per resource, and the agent decision looks up `Session(region, zone)` for that resource's zone. A remote zone with no connected agent returns an error; it never falls back to the local cluster. The reconciler is still one loop rather than per-zone loops: it resolves each resource's zone separately and bounds each resource with a timeout, so one unreachable zone does not stall the others.
- **What `DCAPI_LOCAL_ZONE` still does.** It is the default zone stamped on root resources, the zone that rows with an empty zone resolve to, and, in single-cluster mode, the zone whose direct provider set dc-api builds at startup and the only zone where it provisions NAT and per-VPC DNS. It is no longer the routing key for resources that carry a zone.

## 13.2 Routing a resource family through the agent (the capability registry)

Which resources the agent is allowed to manage, and which permissions its ServiceAccount gets, are declared in one place: the capability registry (`internal/providers/clusteraccess/capabilities.go`). Each entry names a resource family and lists two things — the operations dc-api may route to the agent (`RouteVerbs`), and the Kubernetes verbs the agent's ServiceAccount needs (`AgentVerbs`). From those declarations, three things are generated automatically: the routing allow-set dc-api consults, the resource-to-kind mapping, and the agent's RBAC ClusterRole (`flux/platform/dc-agent/base/rbac.yaml`, regenerated by `make gen-agent-rbac` and guarded by a drift-check test). Onboarding a family is a declaration plus wiring that family's provider to call the cluster-access seam — not edits spread across several files.

The decision of whether to route is made **per resource family**, not globally: `agentDecision` looks up the specific resource's allowed verbs (`RoutableVerbs(gvr)`), so one family routing a verb never causes another family to route it. This is what lets more than one family be onboarded safely.

Onboarded (as of 2026-12-10):

- **Virtual machines** (KubeVirt `VirtualMachine`) — get, list, create, delete.
- **VM images** (Harvester `VirtualMachineImage`) — get, list, create, apply and delete, all confined to the `dc-images` namespace. The image catalog sync uses them to keep every zone's images matching the catalog.
- **KubeOVN network resources** — `Vpc` and `Subnet` get, create, apply and delete; `NetworkAttachmentDefinition` get, list, create and delete. `apply` carries the VNet peering, route-table and NSG rule writes, each a server-side apply of one spec list. Every CRD verb of a VNet or subnet is routable, so while routing is on a single resource's lifecycle does not split across two credentials.
- **Cluster cloud-provider bootstrap** — the ServiceAccount, RoleBinding and token Secret that RKE2 node VMs use to reach Harvester: create, plus get on the Secret.
- `VirtualMachineInstance` is mapped for the wire but has no routed verbs and no RBAC.

Still on dc-api's direct client, so these run only against the local cluster of a single-cluster deployment:

- The **network plumbing layered on top**: the per-VPC NAT gateway, the per-VPC CoreDNS, private DNS zone and record ConfigMaps, namespace and ResourceQuota setup, and the best-effort stuck-finalizer recovery. These need verbs (pods, IPs, configmaps) that no onboarded family declares.
- **Key vaults**: the `KeyVaultBackend` and `KeyVaultInstance` CRs, and the OpenBao secret calls dc-api makes through the Kubernetes API server's pod proxy.
- **Databases**: the `DBInstance` CRs.
- **Private endpoints**: the KubeOVN `Vip`, the proxy Deployment and its ConfigMap.
- **Rancher clusters**, reached over Rancher's REST API rather than a Kubernetes API, through one Rancher client shared by every zone. The agent only performs Kubernetes operations on its own cluster, so this would need a different kind of agent capability.

---

# 14. Open Questions

1. **Agent protocol evolution:** the v0 hand-rolled WSS+JSON command stream is implemented; whether v1's request/response + watch semantics stay hand-rolled or move to gRPC streams remains open. Bias: smallest thing that works, versioned from day one.
2. **Agent granularity:** one agent per region managing N zones, or one per zone? (Per-zone keeps failure domains honest; per-region is less to operate.)
3. **Image catalogs:** central registry with per-region sync jobs, or per-region curation with a naming convention?
4. **Health depth:** how much of `GET /v1/regions` health is agent-liveness vs deeper probes (Harvester API reachability, capacity headroom)?

---

# 15. Where to Look Next

| For | See |
|---|---|
| The design's discussion history and feedback | [discussion #157](https://github.com/wso2/open-cloud-datacenter/discussions/157) |
| The agent implementation | [`dc-agent/README.md`](../dc-agent/README.md), `dc-agent/internal/executor/` |
| The protocol v1 request/response design | [`multi-region-protocol-v1.md`](multi-region-protocol-v1.md) |
| The single-site architecture this extends | [`dc-api-architecture.md`](dc-api-architecture.md) |
| The managed-services operator contract referenced in §11 | [`managed-services-framework.md`](managed-services-framework.md) |
