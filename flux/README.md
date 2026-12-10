# Flux GitOps — the OCD-shipped side

This directory is the **library**. It contains the shared shapes any
consumer of OCD can pull in and overlay:

```
flux/
├── infrastructure/          cluster add-ons
│   ├── sources/             HelmRepository sources
│   ├── sealed-secrets/      decrypts SealedSecret CRs
│   ├── cert-manager/        cert issuance for ingress
│   ├── ingress-nginx/       ingress controller
│   └── kube-ovn/            standalone KubeOVN, only for Harvester
│                            clusters without the bundled add-on
└── platform/                generic bases, placeholders only
    ├── dc-api/base/         control-plane cluster (Deployment, Service,
    ├── dc-postgres/base/    Ingress, ConfigMap, …)
    ├── cloud-ui/base/
    ├── keyvault-operator/base/   Harvester host cluster
    ├── dc-webhook/base/          Harvester host cluster
    └── dc-agent/base/            Harvester host cluster
```

`infrastructure/kustomization.yaml` and `platform/kustomization.yaml`
cover the control-plane cluster only. The Harvester host cluster runs
its own Flux, whose overlay pulls cert-manager and the host-cluster
bases individually.

OCD does **not** ship a concrete cluster overlay. Each consumer keeps
their own per-environment overlays in their own repo (path convention:
`<consumer-repo>/environments/<env>/flux/` for the control-plane
cluster, `<consumer-repo>/environments/<env>/flux-harvester/` for the
Harvester host cluster).

The consumer's overlay pulls these shared bits as a Kustomize remote
base pinned to an OCD ref (the `controlplane` branch or a
`controlplane/vX.Y.Z` release tag):

```yaml
# in the consumer repo's environments/<env>/flux/platform-overlay/kustomization.yaml
resources:
  - https://github.com/wso2/open-cloud-datacenter//flux/platform?ref=controlplane/v0.1.0
  - ./sealed-dc-postgres-secret.yaml
  - ./sealed-dc-api-secrets.yaml
  - ./sealed-dc-api-tls.yaml
patches:
  - target: { kind: ConfigMap, name: dc-api-config }
    patch: |
      - op: replace
        path: /data/DCAPI_OIDC_ISSUER
        value: "https://api.asgardeo.io/t/<your-org>/oauth2/token"
  …
```

For the boilerplate a new consumer copies into their own repo, see
[`examples/consumer/flux/`](../examples/consumer/flux/) and
[`examples/consumer/flux-harvester/`](../examples/consumer/flux-harvester/).
[`DEPLOY.md`](DEPLOY.md) walks through a full bring-up.

## How a change flows (consumer perspective)

1. Operator edits a YAML under their `environments/<env>/flux/`
   (or under `flux/platform/` in their OCD fork if they're contributing
   a generic improvement upstream).
2. Commit + push to their consumer repo.
3. Flux Source Controller polls their consumer repo every minute, sees
   the new commit.
4. Flux Kustomize Controller re-renders. If the overlay pulls OCD via
   a Kustomize remote base, Source Controller also keeps OCD's clone
   fresh (or pinned to the configured ref).
5. The delta gets applied to the cluster. ~30s.

## How an image rolls out

1. CI builds + pushes an image. Every merge to `controlplane` publishes
   `dev-<YYYYMMDD>-<HHMMSS>-<sha>`; a `controlplane/vX.Y.Z` tag
   publishes the release `X.Y.Z`.
2. Flux Image Reflector (running in the consumer's cluster) polls the
   registry. It only sees the image stream the overlay points the
   `ImageRepository` at.
3. When the `ImagePolicy` resolves a newer tag, Flux Image Automation
   Controller writes it back to the consumer's repo at the marked
   manifest. The base policies follow releases only; an overlay opts
   into the dev channel (see "Image channels" in
   [`DEPLOY.md`](DEPLOY.md)). Auto-commit in dev, PR-gated in prod.
4. Source + Kustomize Controllers apply the bump. ~3 min.

The consumer never writes back to OCD. OCD-side image refs in
`flux/platform/*/base/deployment.yaml` start on the first release
(`0.1.0`); real image pins live in the consumer overlay.

## Versioning

Tag OCD releases as `controlplane/vX.Y.Z`. Consumers pin via
`?ref=controlplane/vX.Y.Z` in their remote-base URL (or track the
`controlplane` branch). To upgrade:

1. Bump `?ref=` to the new tag.
2. Read the OCD release notes.
3. Apply any breaking-change overlay patches in your consumer repo.
4. Commit + push. Flux applies.
