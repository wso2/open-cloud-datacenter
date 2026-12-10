# Consumer Flux overlay (host cluster) — template

The **second** Flux overlay: this one runs on the **Harvester host cluster**,
the sibling of `../flux/` (which runs on the control-plane / management
cluster). It reconciles the OCD components that belong on the host cluster —
the things that need in-cluster access to the nodes and KubeVirt VMs:
keyvault-operator, dc-webhook and dc-agent, plus cert-manager to issue
dc-webhook's serving cert.

It is a dedicated Flux instance, **not** Rancher Fleet — the host cluster's
Fleet is left untouched. Bootstrap it with a `06-flux-bootstrap-harvester`
Terraform layer (`flux_bootstrap_git` pointed at the host cluster's local
kubeconfig), the analogue of the control-plane `06-flux-bootstrap`. That
layer also creates the `dc-agent-system` namespace and the `dc-agent-token`
Secret before it bootstraps Flux.

KubeOVN is not in this overlay: the host cluster runs Harvester's bundled
`kubeovn-operator` add-on. Don't add OCD's standalone
`flux/infrastructure/kube-ovn` base while the add-on is enabled.

Copy this directory into your consumer repo at a per-env path:

```bash
cp -r examples/consumer/flux-harvester/ \
  ~/path/to/my-consumer-repo/environments/<env>/flux-harvester/
```

Then:

1. Replace every `CHANGE-ME` placeholder with your env's values (the env path
   in `infrastructure.yaml`, `platform.yaml` + `image-update-automation.yaml`,
   the commit author, and in `platform-overlay/kustomization.yaml` the dc-agent
   connect endpoint and the image-tag pins).
2. Pin OCD in `sources.yaml`, `infrastructure-overlay/` + `platform-overlay/`
   (`?ref=`), in lock-step with `../flux/`.
3. Apply the keyvault CRDs with Terraform. This overlay leaves them to
   Terraform; without them the keyvault operator crashloops.
4. Apply your `06-flux-bootstrap-harvester` TF layer (kubeconfig = the host
   cluster, NOT the Rancher proxy). It creates the dc-agent token Secret, then
   `flux_bootstrap_git` populates `flux-system/` and installs Flux on the host
   cluster. On first bring-up dc-api has no token to give yet: use a
   placeholder starting with `dcagent_` and replace it with one from
   `dcctl admin agent-token create` once dc-api is up.
5. Flux reconciles cert-manager and the operators from GHCR.

## What each file does

- `sources.yaml` — Flux `GitRepository` resources: OCD (the shared operator
  bases, pinned) and this consumer repo (the overlay).
- `infrastructure.yaml` — Flux `Kustomization` reconciling
  `./infrastructure-overlay/`: OCD's cert-manager base plus the `jetstack`
  chart repository it needs.
- `platform.yaml` — Flux `Kustomization` reconciling `./platform-overlay/`.
- `platform-overlay/kustomization.yaml` — pulls each OCD operator base as a
  remote Kustomize base (one line per operator) and patches it for the host
  cluster: drops the keyvault CRDs and the `dc-agent-system` Namespace
  (Terraform owns both) and sets dc-agent's connect endpoint.
- `image-update-automation.yaml` — commits operator image-tag bumps back to
  this repo as CI publishes new tags.
- `flux-system/` — populated by `flux_bootstrap_git` on apply
  (gotk-components / gotk-sync / kustomization). Empty until then; don't
  hand-edit. It **must** stay listed in `kustomization.yaml` or the root
  prune deletes Flux's own components.

## A small infrastructure layer

Unlike `../flux/`, the infrastructure layer here installs cert-manager only,
for dc-webhook's serving cert. The host cluster runs operators, not ingress
workloads, so no ingress-nginx is needed. There is no sealed-secrets either:
the operator images are public GHCR packages, and Terraform delivers
dc-agent's token Secret directly.

## Adding an operator (e.g. a database-operator)

1. Add the operator's OCD base to `platform-overlay/kustomization.yaml`
   `resources:` (one line, `?ref=` matching `sources.yaml`).
2. Add a matching `images:` entry with the `{"$imagepolicy": ...:tag}` setter
   marker so image-automation bumps it.
3. If the operator needs a secret, create it with Terraform before Flux
   bootstraps (as for dc-agent's token), or add OCD's
   `flux/infrastructure/sealed-secrets` to `infrastructure-overlay/` and seal
   it into `platform-overlay/`.
