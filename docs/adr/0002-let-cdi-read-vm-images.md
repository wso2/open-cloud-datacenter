# 0002. Let CDI read the images dc-api clones VM disks from

- Status: Accepted
- Date: 2026-12-19
- Issue: #394 (record), #398 (ship it with the image catalog)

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
`dc-images` namespace only. That namespace holds dc-api's image catalog in
every zone ([0003](0003-dc-api-owns-the-vm-image-catalog.md)), and dc-api
clones new VM disks from no other namespace. 0003 also covers moving an
existing deployment's images there.

A ClusterRole, `dc-cdi-image-reader`, holds the rule; a RoleBinding in
`dc-images` binds it to `cdi-sa`. Both ship in the dc-agent Flux base
(`flux/platform/dc-agent/base/image-catalog.yaml`) with the namespace itself,
so every zone that runs dc-agent gets them and deployments add nothing.

## Consequences

- dc-api's VM code is unchanged and works on Harvester both before and after
  v1.9.1.
- Anyone who can create a DataVolume on the Harvester cluster can clone the
  catalog images. Every tenant may use those images anyway; dc-api, not
  Harvester RBAC, decides who boots what.
- Images in any other namespace keep Harvester's check.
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
- **A RoleBinding in each deployment's own image namespace, added by the
  deployment.** Every deployment would need the same extra config to create
  any VM, and a deployment that forgot it would find out only when VM creates
  hung. A fixed namespace shipped in the base avoids both.
- **Stay on Harvester before v1.9.1.** That only postpones the problem and
  forgoes the upgrade's fixes.
