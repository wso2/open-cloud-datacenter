# Documentation index

What each file under `docs/` is for. "Current reference" docs describe the system as it is; "Design records and spikes" are kept for their reasoning, and their details may no longer match the code. Grouping checked against the code on 2026-12-10.

## Suggested reading order

- The repository [`README.md`](../README.md) and [`CLAUDE.md`](../CLAUDE.md) for layout and working conventions.
- [`dc-api-architecture.md`](dc-api-architecture.md) for how the components, flows and deployment fit together.
- [`local-dev.md`](local-dev.md) to get dc-api and dcctl running against a dev cluster.
- [`decisions.md`](decisions.md) for what is settled, and which later decisions replaced earlier ones, then [`adr/`](adr/README.md) for decisions made since 2026-12-19.
- [`rbac-v2.md`](rbac-v2.md) and [`multi-region.md`](multi-region.md) for authorization, and for regions, zones and dc-agent.
- [`../flux/DEPLOY.md`](../flux/DEPLOY.md) for how a deployment is assembled.

## Current reference

| File | What it's for |
|---|---|
| [`dc-api-architecture.md`](dc-api-architecture.md) | Technical overview of dc-api: components, code layout, data model, key flows, deployment, API surface, operations. |
| [`decisions.md`](decisions.md) | Settled decisions and the reason for each; dated later entries say what they supersede or extend. New decisions go in `adr/`. |
| [`adr/`](adr/README.md) | Architecture decision records: one file per decision since 2026-12-19, with its context, alternatives and consequences. The README has the template and the index. |
| [`multi-region.md`](multi-region.md) | Design of the region/zone model and the outbound dc-agent transport; §13 tracks what is implemented. |
| [`rbac-v2.md`](rbac-v2.md) | The authorization model dc-api enforces: built-in roles granted at tenant, project or resource scope and inherited downward. Its header still says draft; the built-in roles shipped, custom roles did not. |
| [`kvi-controller-design.md`](kvi-controller-design.md) | Design of keyvault-operator (`crds/keyvault/`): the `KeyVaultBackend` (per-tenant OpenBao) and `KeyVaultInstance` CRDs. The operator is built; check the code where details differ. |
| [`managed-services-integration.md`](managed-services-integration.md) | The contract a managed-service operator must meet to plug into dc-api: CRD shape, status, networking, secrets. |
| [`local-dev.md`](local-dev.md) | Run dc-api and dcctl (and cloud-ui through the BFF) on a workstation against a dev Harvester + Rancher. |
| [`dev/dc-api-local-env.sh`](dev/dc-api-local-env.sh) | Source it to copy a running deployment's `DCAPI_*` settings into your shell for a locally built dc-api. |
| [`asgardeo-setup.md`](asgardeo-setup.md) | Set up an Asgardeo organization as the IdP for dc-api and dcctl, including refresh-token renewal. Does not cover the BFF client. |
| [`lessons-learned.md`](lessons-learned.md) | Traps already hit in this project, with the fix for each. |
| [`pr-review-gate.md`](pr-review-gate.md) | The local pre-PR review: `make scan` analyzers plus the LLM review pass. |
| [`runbooks/rke2-recovery.md`](runbooks/rke2-recovery.md) | Recover a single-node control-plane RKE2 cluster whose `rke2-server` crashloops. Last verified 2026-05-18. |

## Design records and spikes (historical)

| File | What it's for |
|---|---|
| [`dc-api-proposal.md`](dc-api-proposal.md) | April 2026 strategic proposal for building dc-api, written for leadership. |
| [`dc-api-internal-proposal.md`](dc-api-internal-proposal.md) | Internal version of the case for dc-api: the problem, why now, and who it serves. |
| [`m2-network-api-design.md`](m2-network-api-design.md) | May 2026 design of the networking API (VNets, subnets, route tables, NSGs, peering, private DNS). Shipped; `dc-api/openapi.yaml` is now authoritative. |
| [`m2-network-api-mapping.md`](m2-network-api-mapping.md) | How cloud networking concepts map to KubeOVN objects, from the May 2026 spike on a standalone KubeOVN install. |
| [`multi-region-protocol-v1.md`](multi-region-protocol-v1.md) | Design of the agent protocol's request/response layer. Implemented; dc-agent now supports more operations than this describes. |
| [`managed-services-framework.md`](managed-services-framework.md) | Design target for a generic managed-service framework inside dc-api; not built. Its §0 explains how to add a service today by copying the Key Vault pattern. |
| [`defense-in-depth.md`](defense-in-depth.md) | May 2026 proposal for phased hardening of tenant isolation and quotas. Check the code for what shipped. |
| [`rbac.md`](rbac.md) | The earlier owner/member/viewer model and invite workflow, replaced by `rbac-v2.md`. |
| [`spike-m3-keyvault.md`](spike-m3-keyvault.md) | 2026-05-14 spike proving the private-endpoint pattern for Key Vault on one shared OpenBao. |
| [`spike-m3-keyvault-openbao-ha.md`](spike-m3-keyvault-openbao-ha.md) | 2026-05-21 spike approving per-tenant OpenBao HA and the two-NIC proxy, which replaced the shared-OpenBao model. |
| [`demo-keyvault.md`](demo-keyvault.md) | Walkthrough of the first Key Vault demo on the shared OpenBao; that setup has been replaced. |
| [`suse-support-scope.md`](suse-support-scope.md) | SUSE support analysis for a standalone KubeOVN install; needs revisiting now that the reference deployment runs Harvester's bundled add-on. |

## Elsewhere in the repo

- [`flux/DEPLOY.md`](../flux/DEPLOY.md) — end-to-end deployment runbook: Terraform bootstrap, then Flux.
- [`flux/README.md`](../flux/README.md) — what the Flux bases contain and how a deployment's overlay consumes them.
- [`dc-agent/README.md`](../dc-agent/README.md) — dc-agent configuration and running it against a local dc-api.
- [`cloud-ui/README.md`](../cloud-ui/README.md) — cloud-ui stack, setup and scripts.
- [`crds/keyvault/README.md`](../crds/keyvault/README.md) — build and deploy commands for keyvault-operator (Kubebuilder layout).
- [`dc-api/cmd/webhook/README.md`](../dc-api/cmd/webhook/README.md) — what dc-webhook mutates on KubeVirt VMs, and why.
- [`dc-api/test/integration/README.md`](../dc-api/test/integration/README.md) — running the networking integration tests against a live cluster.
