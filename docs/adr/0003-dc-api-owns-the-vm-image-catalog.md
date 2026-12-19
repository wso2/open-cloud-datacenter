# 0003. dc-api owns the VM image catalog

- Status: Accepted
- Date: 2026-12-19
- Issue: #398

## Context

dc-api boots VMs, cluster nodes, bastions and database VMs from Harvester
VirtualMachineImages. It owned none of them. Each deployment created its
images in a namespace of its choosing and pointed dc-api's image settings
at them, and any tenant with the right role could add an image by URL
through the API.

That left three problems:

- Every deployment needed its own image setup before the first VM, and
  dc-api's defaults named a namespace a deployment might not have.
- Tenants could make the platform download anything from any URL. Public
  clouds don't allow that: the provider curates the images and customers
  pick from them.
- A new zone started with no images, and nothing noticed. Each zone's
  Harvester cluster needs its own copy of every image.

## Decision

dc-api keeps one image catalog for the whole platform, in its database
(`image_catalog`). The catalog is the desired state: name, display name and
download URL.

- **Only platform admins change it**, through `/v1/admin/images` and
  `dcctl admin image`. Tenants list it and boot from its images; the tenant
  image create endpoint and `dcctl image create` are removed.
- **dc-api keeps every zone in sync** (`dc-api/internal/imagecatalog`).
  Every two minutes, when a zone's agent connects and after each admin
  change, it compares each zone's `dc-images` namespace with the catalog:
  it downloads missing images, corrects display names, retries a failed
  download after 30 minutes, replaces a copy whose source URL is no longer
  the catalog's, and deletes images that left the catalog once no disk uses
  them.
- **Each catalog touches only its own images.** The database holds a
  catalog ID, and the sync labels the images it creates with it
  (`dc-api/image-catalog`). It changes and deletes only images with its own
  ID. Two deployments with separate databases can share a Harvester
  cluster, as a local dc-api does with a shared dev one, without fighting
  over images; an image of the same name and URL serves both.
- **A new database starts with Ubuntu 24.04, Ubuntu 22.04 and Debian 12**,
  once (`DCAPI_IMAGE_CATALOG_SEED`, on by default). Images an admin deletes
  stay deleted.
- **Creates accept only a ready catalog image.** VM and cluster creates
  return 400 for an image outside the catalog, and 409 while their zone has
  no ready copy from the catalog's URL. A zone copy from another URL never
  counts, so nothing boots content the catalog no longer names. Image
  settings for bastions and database VMs default to
  `dc-images/ubuntu-22-04`.

dc-agent stays a plain executor: it carries dc-api's reads and writes to
its zone and has no image logic of its own.

## Consequences

- A deployment needs no image config, and a new zone gets every catalog
  image as soon as its agent first connects.
- The catalog's state per zone is visible (`dcctl admin image list`), and a
  zone that loses an image gets it back on the next pass.
- Zones download from the image URLs directly. A zone without internet
  access needs the seed turned off and images added from a mirror it can
  reach.
- Tenants who need another image ask the platform team.
- Removing an image from the catalog takes effect at once for new VMs, but
  its copies stay in each zone while disks still use them. Re-adding the
  name with a new URL leaves the image unavailable in a zone until no disk
  uses the old copy there, because Harvester keeps one image per name.
- An existing deployment moves over when it upgrades. The sync downloads
  the built-in images into `dc-images`, and dc-api stops using images in
  any other namespace: new VMs and clusters must name a catalog image.
  Running VMs and clusters keep their disks. The operator removes bastion
  and database image settings that name another namespace (dc-api warns
  about them at start-up), then deletes the old images once no disk uses
  them. dc-api never deletes images it did not create.
- dc-agent's ServiceAccount can now create, patch and delete
  VirtualMachineImages. dc-api only touches `dc-images`, but the generated
  ClusterRole is not limited to that namespace.

## Alternatives considered

- **Let each deployment keep its own image namespace and list.** It needs
  config in every deployment, a CDI grant per namespace
  ([0002](0002-let-cdi-read-vm-images.md)), and does nothing for new zones.
- **A catalog per zone.** Admins would repeat every change in every zone,
  and zones would drift apart; a VM moved or recreated in another zone
  could find its image missing.
- **Let dc-agent fetch images when it starts.** The agent would need its
  own copy of the catalog and its own retry logic, and would only act at
  start-up. dc-api already holds the desired state and reaches every zone,
  so the sync lives there.
- **Images from a container registry (containerDisk).** It avoids
  per-zone downloads but changes how every VM disk is built and needs a
  registry each zone can reach. Not worth it for a handful of images.
