# Key Decisions

Foundational decisions for dc-api. Don't re-debate these without a good reason —
each one is here because the alternative was tried, considered, or has a known
failure mode.

> From 2026-12-19, new decisions are recorded as architecture decision records
> in [`adr/`](adr/README.md). The entries below stay as written.

1. **Async provisioning.** `POST /v1/.../virtual-machines` returns `202 Accepted`
   immediately; the caller polls `GET /{id}` for status. VM creation takes
   2–5 minutes — a synchronous call would time out.

2. **dc-api generates SSH keys.** The caller never provides a public key. dc-api
   generates an ECDSA P-256 keypair, injects the public key via cloud-init, and
   returns the private key **once** in the create response. It is never stored
   server-side.

3. **PKCE, no client secret in dcctl.** The CLI binary is a public client.
   Embedding a secret in a distributed binary is insecure, so dcctl uses the
   OAuth Authorization Code + PKCE flow.

4. **Rancher REST API directly** (not the rancher2 Terraform provider). The TF
   provider has had RKE2 cluster-creation bugs; the REST v3 API is what the
   Rancher UI itself uses.

5. **Harvester via the Kubernetes dynamic client** (not an HTTP API). Harvester
   VMs are KubeVirt CRDs — applying CRs through the Kubernetes API is the
   native interface.

6. **One PostgreSQL row per resource.** State is owned by dc-api, not by
   Harvester/Rancher. Having a canonical registry is what makes drift detection
   and quota enforcement possible.

7. **Go module path `github.com/wso2/dc-api`.** The logical module name is fixed
   independent of where the repo is hosted; change it with
   `go mod edit -module` only if the canonical import path changes.

8. **IdP directory reads are proxied, never stored.** dc-api reads users and
   groups from the IdP over SCIM2 (read-only) to power the invite picker and
   invite-by-email. Reads are live and discarded: the database stores only the
   OIDC `sub` and the inviter-typed `display_alias` (on an email invite with
   no alias, the directory display name or email is copied once at grant time
   as the default — never synced). Responses expose minimal fields only
   (display name, email/username, `sub`/id, group names). Directory listing is
   gated to roles that perform invitations
   (`authorization/roleAssignments/write`), the M2M credential carries
   read-only VIEW scopes, and the IdP stays swappable behind the
   `internal/directory` SCIM2 interface. The feature is entirely dark when the
   `DCAPI_IDP_*` config is unset.

9. **KubeOVN as an upstream secondary CNI under SUSE's Standard Extension Model.**
   *Superseded by #12 (2026-10-20).*
   dc-api runs upstream KubeOVN v1.15 (version-pinned to Harvester's bundled
   KubeOVN) as an additive secondary Multus CNI on the Harvester cluster, with
   Harvester's native KubeOVN/VPC addon disabled. SUSE confirms this is a
   supported customization that adheres to their public "Guidelines, Limitations,
   and Support Scope for Installing Custom Applications and Controllers on
   Harvester" (KB published 2026-06-18, support.scc.suse.com). Our usage falls
   within the Standard Extension Model with two by-design deviations that are
   upstream KubeOVN and Kubernetes design, not our choices — cluster-scoped
   `kubeovn.io` custom resources, and KubeOVN's own placement of `vpc-nat-gw`
   workloads in `kube-system` — plus one gap that is ours to close, tracked as
   a remediation: moving the per-VPC CoreDNS Deployment out of `kube-system`.
   See `docs/suse-support-scope.md` for the compliance matrix and forward risks
   (native VPC GA may require a driver swap).

Entries from here on carry the date the decision took effect. Where one
replaces or extends an earlier entry, it says so.

10. **(2026-05-28) Flux GitOps deploys the platform workloads.** The
    control-plane cluster runs Flux with `flux/infrastructure`
    (sealed-secrets, cert-manager, ingress-nginx) and `flux/platform`
    (dc-api, dc-postgres, cloud-ui). The Harvester host cluster runs its own
    Flux for cert-manager, keyvault-operator, dc-webhook and dc-agent. This
    repo ships the bases; each consumer keeps per-environment overlays in its
    own repo, pinned to a ref of this one, and `scripts/init-flux.sh`
    renders the overlay and seals its secrets. CI only builds and publishes
    images; Flux image automation rolls them out. Terraform still
    bootstraps the clusters and Flux itself, but no longer applies the
    workloads. This replaces manifests applied by hand, an in-cluster CI
    runner that pushed deploys, and Terraform layers that applied the
    workloads. The pre-Flux manifests were removed on
    2026-12-09. Runbook: `flux/DEPLOY.md`.

11. **(2026-06-24) Each resource is served by its own zone, directly or
    through that zone's dc-agent.** Extends #5. Every regional resource
    records a `(region, zone)`, and dc-api resolves its providers per
    resource through a registry keyed on that pair
    (`dc-api/internal/providers/registry.go`). A zone's Kubernetes operations
    go either to the direct dynamic client or to the zone's dc-agent, which
    dials out to dc-api over WSS, so no datacenter accepts inbound
    connections. One capability registry
    (`dc-api/internal/providers/clusteraccess/capabilities.go`) declares which
    resource families may go through the agent and generates the agent's
    RBAC. An unknown zone, or a remote zone with no connected agent, returns
    an error; it never falls back to the local cluster. Design and current
    coverage: `docs/multi-region.md`.

12. **(2026-10-20) Tenant SDN on Harvester's bundled KubeOVN add-on.**
    Supersedes #9. The reference deployment runs tenant networking on
    Harvester's bundled `kubeovn-operator` add-on (KubeOVN v1.16.2) and has
    retired its standalone upstream v1.15.4 install. Set
    `DCAPI_VPC_EXTERNAL_PROVIDER_NETWORK` and `DCAPI_VPC_EXTERNAL_VLAN_NAME`
    to adopt an existing ProviderNetwork and Vlan instead of having dc-api
    create them; dc-api then leaves their specs alone, whoever created them.
    `DCAPI_VPC_EXTERNAL_CLUSTER_NETWORK` sets the Harvester cluster-network
    label on dc-api's external NAD. dc-api creates the
    `ovn-vpc-external-network` Subnet and its NAD, unless
    `DCAPI_VPC_EXTERNAL_SUBNET` names an existing external Subnet to adopt
    (added 2026-12), in which case it creates neither. With the adoption
    settings empty, dc-api creates its own ProviderNetwork and Vlan, so a
    standalone install keeps working. Never run the add-on and a standalone
    install on one cluster: KubeOVN's CRDs are cluster-scoped and the OVN
    database is a singleton, so two installs fight over the same objects.
    Adopting matters for a similar reason: a second ProviderNetwork on a
    port that already has one, with the same VLAN tag, puts KubeOVN into a
    conflict state.
    `docs/suse-support-scope.md` was written for the standalone install and
    needs revisiting.

13. **(2026-10-21) cloud-ui signs in only through dc-api's BFF.** Extends
    #3. The browser goes to `/v1/auth/login`; dc-api runs the authorization
    code flow with PKCE as a confidential client (`DCAPI_BFF_CLIENT_ID`,
    `DCAPI_BFF_CLIENT_SECRET`), stores the access and refresh tokens in an
    encrypted HttpOnly `dcapi_session` cookie, and accepts that cookie on
    `/v1/*` when a request has no `Authorization` header. The browser never
    holds a token, and there is no separate SPA OIDC client. cloud-ui has
    signed in this way since the control-plane code was imported
    (2026-05-27); the SPA client was dropped from deployments on 2026-10-21.
