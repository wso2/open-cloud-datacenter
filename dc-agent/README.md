# dc-agent

The regional agent for the DC control plane. One `dc-agent` runs in each
region (one per zone, eventually) and **dials out** to the control plane over
WebSocket-over-TLS on 443 — nothing ever connects *into* a datacenter. This is
the same topology Rancher's cattle-agent, Azure Arc, and GitHub runners use:
each datacenter only needs to allow one outbound HTTPS connection.

Two properties fall out of this design:

- **Credential locality.** The agent reaches its zone's cluster with its own
  in-cluster ServiceAccount, so that cluster's credentials stay inside the
  datacenter. They never sit in the control-plane database. The only
  credential that travels is the agent's own bearer token.
- **Symmetry.** With `DCAPI_ZONES_ENABLED=true`, the control plane's *local*
  zone is served through an agent too, connecting to the same endpoint as
  every remote zone, and dc-api needs no kubeconfig. Relocating the control
  plane is then a redeploy, not a redesign. (By default dc-api still reaches
  its local zone directly through `DCAPI_HARVESTER_KUBECONFIG`.)

## What it does today

The connection lifecycle:

1. Dial `DCAGENT_ENDPOINT` with `Authorization: Bearer <token>`.
2. Send `hello` (region, zone, version); await `hello_ack` (agent ID).
3. Keepalive `ping` every 30s; the server answers `pong` and enforces a ~120s
   read deadline.
4. On any disconnect, reconnect forever with exponential backoff + jitter
   (1s → 60s cap).

Agent liveness doubles as the region/zone health signal surfaced by
`GET /v1/regions`.

Over the same connection, dc-api sends `req` frames that the agent runs
against its zone's Kubernetes API (`internal/executor`) and answers with `res`
frames: `get_inventory`, `apply` (server-side apply), `delete`, `get_status`,
`watch_status`, `list` and `get_object`. dc-api routes these for the resource
families listed in
[`dc-api/internal/providers/clusteraccess/capabilities.go`](../dc-api/internal/providers/clusteraccess/capabilities.go):
virtual machines, VM images, KubeOVN VPCs, subnets and network attachment
definitions, and the ServiceAccounts, RoleBindings and Secrets of the cluster
cloud-provider setup. dc-api only routes when `DCAPI_AGENT_ROUTE_READS` /
`DCAPI_AGENT_ROUTE_WRITES` are on and the zone's agent is connected. The
agent's RBAC (`flux/platform/dc-agent/base/rbac.yaml`) is generated from that
same list.

Without cluster access (no in-cluster ServiceAccount and no
`DCAGENT_KUBECONFIG`), the agent runs presence-only and advertises no
operations. See [`docs/multi-region.md`](../docs/multi-region.md) and
[`docs/multi-region-protocol-v1.md`](../docs/multi-region-protocol-v1.md) for
the design, and
[discussion #157](https://github.com/wso2/open-cloud-datacenter/discussions/157)
for its history.

## Configuration

All configuration comes from `DCAGENT_*` environment variables (12-factor,
same convention as dc-api's `DCAPI_*`). The agent fails fast at startup,
reporting every problem at once.

| Variable | Required | Default | Description |
|---|---|---|---|
| `DCAGENT_ENDPOINT` | yes | — | Control-plane agent-channel URL, e.g. `wss://connect.<domain>/v1/agent/ws`. This is the dedicated **connect** host (not the human/API host), which must not sit behind a bot/JS challenge. Scheme must be `wss` (`ws` allowed for local dev). |
| `DCAGENT_TOKEN` | yes, unless `DCAGENT_TOKEN_FILE` is set | — | Agent bearer token minted by the control plane — `dcctl admin agent-token create --region <r> --zone <z>` (`POST /v1/admin/regions/{region}/zones/{zone}/agent-token`, platform admins only). Must start with `dcagent_`. Read once at startup: a new value needs a restart. |
| `DCAGENT_TOKEN_FILE` | no | — | Path to a file holding the token, usually a mounted Secret. Wins over `DCAGENT_TOKEN` and is re-read before every connection attempt, so a rotated Secret is used on the next reconnect with no restart. If the file later goes missing or holds a bad token, the agent keeps the last good one and logs a warning. The Flux base sets it. |
| `DCAGENT_REGION` | **deprecated / ignored** | — | The agent's region is derived from its token (the control plane's `agent_tokens` row), not from this env. Still read and sent in the `hello` frame for back-compat, but ignored for identity; a one-time deprecation warning logs if set. Safe to remove. |
| `DCAGENT_ZONE` | **deprecated / ignored** | — | The agent's zone is derived from its token, not from this env. Still read and sent in `hello` for back-compat, ignored for identity; logs a deprecation warning if set. Safe to remove. |
| `DCAGENT_LOG_LEVEL` | no | `info` | `trace`, `debug`, `info`, `warn`, or `error`. |
| `DCAGENT_KUBECONFIG` | no | — | Path to a kubeconfig for the zone's cluster. Empty uses the in-cluster ServiceAccount (how it runs in production). Set it for local runs. |

> **Single source of truth for zone.** An agent's `(region, zone)` is fixed when its token is minted (`dcctl admin agent-token create --region <r> --zone <z>`) and recorded in the control plane's `agent_tokens` row. dc-api looks that up on connect and it overrides anything the agent claims, so `DCAGENT_REGION`/`DCAGENT_ZONE` are redundant. If you still set them, the agent works unchanged but logs a deprecation warning. On the dc-api side, `DCAPI_LOCAL_ZONE` must match the minted token zone, or routing logs a warning and falls back to the direct path (it never routes to a zone with no matching agent).

## Running locally against a dev control plane

With a dc-api dev instance listening on `localhost:8080` (see
[`docs/local-dev.md`](../docs/local-dev.md)) and an agent token in hand:

```bash
cd dc-agent
go build -o dc-agent .

# Zone/region come from the token — no DCAGENT_ZONE/DCAGENT_REGION needed.
# DCAGENT_KUBECONFIG lets it run operations; leave it out for presence-only.
DCAGENT_ENDPOINT=ws://localhost:8080/v1/agent/ws \
DCAGENT_TOKEN=dcagent_<your-dev-token> \
DCAGENT_KUBECONFIG=~/.kube/harvester.yaml \
DCAGENT_LOG_LEVEL=debug \
./dc-agent
```

At `debug` level you'll see the `hello`/`hello_ack` handshake, each `ping`
sent, and each `pong` received. Stop with Ctrl-C — the agent closes the
WebSocket cleanly on SIGINT/SIGTERM.

In a cluster, the Flux base `flux/platform/dc-agent/base` deploys it into
`dc-agent-system`; the consumer overlay sets `DCAGENT_ENDPOINT` and supplies the
`dc-agent-token` Secret (see `examples/consumer/flux-harvester/`).

Run the tests:

```bash
go test ./...
```

Build the container image:

```bash
docker build --build-arg VERSION=$(git describe --tags --always) -t dc-agent:dev .
```

## Module layout

```
dc-agent/                      Separate Go module: github.com/wso2/dc-agent
├── main.go                    Config (DCAGENT_*), logging, signal handling
├── internal/conn/             Dial → hello → ping loop; reconnect w/ backoff+jitter;
│                              dispatches req frames to the executor
├── internal/executor/         Runs operations against the zone's Kubernetes API
├── internal/protocol/         Wire frames — the contract with dc-api
└── Dockerfile                 Multi-stage → distroless/static:nonroot
```

Like `crds/keyvault`, this is a standalone module within the monorepo: the
agent ships to datacenters independently of dc-api and must keep its
dependency tree minimal (currently `coder/websocket`, `zerolog` and the
Kubernetes `client-go` libraries).

## Roadmap

| Step | What |
|---|---|
| done | Channel + liveness; operations against the zone's cluster for the routed resource families |
| next | Bootstrap-token exchange for a long-lived identity (tokens are long-lived bearer tokens today); route the remaining operations (per-VPC NAT gateway, per-VPC DNS, namespace and quota setup), which still use dc-api's direct client |
| later | Operator delivery through the agent; see the phasing table in [`docs/multi-region.md`](../docs/multi-region.md) |
