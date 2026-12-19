# 0002. Let CDI read the images dc-api clones VM disks from

- Status: Accepted
- Date: 2026-12-19
- Issue: #394 (record), #395 (ship the grant in the bases)

## Context

dc-api gives each VM a root disk through a KubeVirt `dataVolumeTemplates`
entry. The DataVolume carries the `harvesterhci.io/imageId` annotation and
asks for the image's backing-image StorageClass (`buildVMManifest` in
`dc-api/internal/providers/harvester/client.go`). CDI's controller then
creates the disk's PVC under its own ServiceAccount,
`harvester-system/cdi-sa`.

Harvester v1.9.1 added an admission check on PVCs
(`validateBackingImageAccess` in
`pkg/webhook/resources/persistentvolumeclaim/validator.go`): a PVC that uses a
backing-image StorageClass is only allowed if the requester may `get` the
matching VirtualMachineImage. It runs a SubjectAccessReview for whoever sent
the request. With dc-api's VMs that is `cdi-sa`, which has no permission on
VirtualMachineImages, so the PVC is refused:

```
admission webhook "validator.harvesterhci.io" denied the request: user
"system:serviceaccount:harvester-system:cdi-sa" is not authorized to access
image <namespace>/<name>
```

The VM then stays `Provisioning`, and its DataVolume stays `Pending` with "No
PVC found". Earlier Harvester versions have no such check.

Harvester's own VM path is not affected. Its UI and Terraform provider
describe disks in the `harvesterhci.io/volumeClaimTemplates` annotation; the
VM webhook checks the user creating the VM, and Harvester's controller creates
the PVCs.

## Decision

Grant `cdi-sa` `get` on `virtualmachineimages.harvesterhci.io` in the
namespaces dc-api clones disks from, and nowhere else:

- `default`, where dc-api uploads images (`CreateImage` in the same file); and
- each deployment's image catalog namespace.

One ClusterRole holds the rule. It is bound to `cdi-sa` with a RoleBinding per
namespace, never a ClusterRoleBinding. Until #395 ships it in a Harvester base,
each deployment adds it to its own Harvester Flux overlay.

## Consequences

- dc-api's VM code is unchanged and works on Harvester both before and after
  v1.9.1.
- Anyone who can create a DataVolume on the Harvester cluster can clone images
  from those namespaces. They hold the shared catalog that every tenant may
  use anyway. dc-api, not Harvester RBAC, decides which images a tenant may
  use.
- Images in any other namespace keep Harvester's check.
- A new image namespace needs its own RoleBinding, or VMs from it fail the
  same way.
- Harvester's per-user image permissions do not apply to dc-api's VMs.

## Alternatives considered

- **Build VM disks the Harvester way (`volumeClaimTemplates`).** It matches
  Harvester's own tools, but the check would then run against the identity
  that creates the VM (dc-api's or dc-agent's ServiceAccount), which needs the
  same `get` permission. It is a larger change to VM create, delete and
  resize, with no security gain while dc-api is the only thing creating VMs.
  Revisit if tenants get direct access to Harvester, or if Harvester starts
  checking DataVolume-created PVCs against the DataVolume's creator.
- **A ClusterRoleBinding for `cdi-sa`.** Simpler, but it opens images in
  every namespace, including other teams' images on a shared Harvester.
- **Stay on Harvester before v1.9.1.** That only postpones the problem and
  forgoes the upgrade's fixes.
