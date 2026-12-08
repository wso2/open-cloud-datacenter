locals {
  namespaces = var.namespaces != null ? (var.create_default_namespace ? distinct(concat([var.project_name], var.namespaces)) : var.namespaces) : (var.create_default_namespace ? [var.project_name] : [])

  # ── Quota resolution ────────────────────────────────────────────────────────
  # Rancher validates namespaceDefaultResourceQuota as default x
  # namespaces-without-their-own-quota against the project limit, and rejects the
  # project with a 422 (code=MaxLimitExceeded) when the product exceeds it. A
  # default equal to the project limit therefore only validates when at most one
  # namespace is relying on it.
  #
  # Two ways a namespace gets an allowance, both of which drop the default to
  # zero so the product is zero for any namespace count:
  #
  #   1. namespace_quotas — stated per namespace by the caller.
  #   2. A single-namespace project — that one namespace is the project, so it
  #      gets the project limit outright and nothing has to be apportioned.
  #
  # Anything else (several namespaces, no map) keeps the historical fallback of
  # default = namespace_*_limit or the project limit, so multi-namespace callers
  # are unaffected. A single-namespace caller that already sets cpu_limit does
  # see a one-time plan: the namespace gains an explicit quota it never had and
  # the project default drops to zero. The effective ceiling is identical --
  # Rancher had already stamped the default onto that one namespace -- but the
  # plan is not empty. Set namespace_*_limit explicitly to override any of this.
  single_namespace_project = var.cpu_limit != null && length(var.namespace_quotas) == 0 && length(local.namespaces) == 1

  effective_namespace_quotas = length(var.namespace_quotas) > 0 ? var.namespace_quotas : (
    local.single_namespace_project ? {
      # Each dimension resolves from its namespace_*_limit override first and
      # falls back to the project limit. Without that, a caller pairing
      # cpu_limit = "16" with namespace_cpu_limit = "8" would get an explicit
      # namespace quota of 16, and an explicit quota overrides the default the
      # override was meant to set.
      (local.namespaces[0]) = {
        cpu_limit     = var.namespace_cpu_limit != null ? var.namespace_cpu_limit : var.cpu_limit
        memory_limit  = var.namespace_memory_limit != null ? var.namespace_memory_limit : var.memory_limit
        storage_limit = var.namespace_storage_limit != null ? var.namespace_storage_limit : var.storage_limit
      }
    } : {}
  )

  # Zero out the namespace default whenever every namespace that needs an
  # allowance has one of its own.
  #
  # Only dimensions the project quota actually sets are zeroed. Rancher requires
  # namespaceDefaultResourceQuota to cover the same fields as resourceQuota and
  # rejects a mismatch with MissingRequired, so a CPU-only project quota must
  # keep a CPU-only default rather than gaining zeroed memory and storage.
  zero_namespace_default  = length(local.effective_namespace_quotas) > 0
  namespace_cpu_limit     = var.namespace_cpu_limit != null ? var.namespace_cpu_limit : (local.zero_namespace_default && var.cpu_limit != null ? "0" : var.cpu_limit)
  namespace_memory_limit  = var.namespace_memory_limit != null ? var.namespace_memory_limit : (local.zero_namespace_default && var.memory_limit != null ? "0Mi" : var.memory_limit)
  namespace_storage_limit = var.namespace_storage_limit != null ? var.namespace_storage_limit : (local.zero_namespace_default && var.storage_limit != null ? "0Gi" : var.storage_limit)

  # Common namespace path — mutually exclusive with the network namespace path.
  # When enabled, all network resources land here instead of the -net namespace.
  create_common_ns    = var.create_common_namespace
  common_namespace    = local.create_common_ns ? coalesce(var.common_namespace_name, "${var.project_name}-common") : null
  create_cloud_config = local.create_common_ns && var.create_node_cloud_config

  # create_net_ns is true when explicitly requested OR when any VLAN variable is
  # set AND the common namespace path is NOT active. All NADs live in the active
  # network namespace regardless of traffic type.
  create_net_ns     = !local.create_common_ns && (var.create_network_namespace || (var.vlan_id != null && length(var.vlan_id) > 0) || var.vm_network_vlan_id != null || var.storage_network_vlan_id != null)
  network_namespace = local.create_net_ns ? coalesce(var.network_namespace_name, "${var.project_name}-net") : null

  # Resolved namespace name for all harvester_network resources.
  # Common namespace takes precedence; falls back to the -net namespace.
  active_net_ns_name = local.common_namespace != null ? local.common_namespace : local.network_namespace

  # VyOS path: compute a deterministic /23 subnet from 10.0.0.0/8 using the VLAN
  # index. Only relevant when vyos_endpoint is set and exactly one VLAN is given.
  # Auto-routed environments (physical switch / DigiOps-issued VLANs) use multiple
  # VLANs with route_mode=auto; no explicit subnets needed.
  use_vyos = var.vlan_id != null && length(var.vlan_id) > 0 && var.vyos_endpoint != null
  # vlan_id[0] must be >= 1000 when VyOS is used — enforced by the precondition below.
  # max(..., 0) prevents a negative cidrsubnet index from causing a plan-time panic
  # before the precondition fires.
  tenant_subnet  = local.use_vyos ? cidrsubnet("10.0.0.0/8", 15, max(var.vlan_id[0] - 1000, 0)) : null
  tenant_gateway = local.use_vyos ? cidrhost(local.tenant_subnet, 1) : null
}

resource "rancher2_project" "this" {
  name             = var.project_name
  cluster_id       = var.cluster_id
  wait_for_cluster = false

  # resource_quota is optional — only set when cpu_limit is provided.
  # Existing projects without quotas can be imported cleanly by omitting these vars.
  dynamic "resource_quota" {
    for_each = var.cpu_limit != null ? [1] : []
    content {
      project_limit {
        limits_cpu       = var.cpu_limit
        limits_memory    = var.memory_limit
        requests_storage = var.storage_limit
      }
      namespace_default_limit {
        limits_cpu       = local.namespace_cpu_limit
        limits_memory    = local.namespace_memory_limit
        requests_storage = local.namespace_storage_limit
      }
    }
  }

  # container_resource_limit is an empty block set by Rancher on project creation.
  # Ignoring it prevents spurious diffs on brownfield-imported projects.
  lifecycle {
    ignore_changes = [container_resource_limit]
    precondition {
      condition = var.cpu_limit != null || alltrue([
        var.memory_limit == null,
        var.storage_limit == null,
        var.namespace_cpu_limit == null,
        var.namespace_memory_limit == null,
        var.namespace_storage_limit == null,
      ])
      error_message = "Quota variables (memory_limit, storage_limit, namespace_*_limit) are only applied when cpu_limit is set. Either set cpu_limit or remove the other quota variables."
    }
    precondition {
      condition     = length(var.namespace_quotas) == 0 || var.cpu_limit != null
      error_message = "namespace_quotas requires a project-level quota. Set cpu_limit (and memory_limit / storage_limit) or remove namespace_quotas."
    }
    precondition {
      condition     = alltrue([for ns in keys(var.namespace_quotas) : contains(local.namespaces, ns)])
      error_message = "Every namespace_quotas key must be a namespace this module creates (var.namespaces, plus the project namespace when create_default_namespace is true). The network and common namespaces carry their own zero-limit quota and cannot be overridden."
    }
    precondition {
      condition     = !local.use_vyos || length(var.vlan_id) == 1
      error_message = "VyOS path requires exactly one VLAN ID. Set vyos_endpoint = null for multi-VLAN auto-route configurations."
    }
    precondition {
      condition     = !local.use_vyos || var.vlan_id[0] >= 1000
      error_message = "VyOS IPAM uses VLAN IDs >= 1000 (index = vlan_id - 1000). Set vyos_endpoint = null for VLANs below 1000."
    }
    precondition {
      condition     = var.vlan_id == null || length(var.vlan_id) == 0 || local.create_net_ns || local.create_common_ns
      error_message = "vlan_id requires either the network namespace or the common namespace to exist. Do not set create_network_namespace = false alongside vlan_id unless create_common_namespace = true."
    }
    precondition {
      condition     = !(var.create_common_namespace && var.create_network_namespace)
      error_message = "create_common_namespace and create_network_namespace are mutually exclusive. Enable one or the other, not both."
    }
    precondition {
      condition     = !var.create_node_cloud_config || var.create_common_namespace
      error_message = "create_node_cloud_config requires create_common_namespace = true."
    }
  }
}

# One namespace per entry. Each is a standard k8s namespace assigned to this project.
resource "rancher2_namespace" "this" {
  for_each         = toset(local.namespaces)
  name             = each.value
  project_id       = rancher2_project.this.id
  wait_for_cluster = false

  # Per-namespace quota, from var.namespace_quotas or derived for a
  # single-namespace project. Emitted only for namespaces that have an entry;
  # the rest get no resource_quota block here and fall to the project's
  # namespace default, which is zero whenever any namespace quota is in effect.
  #
  # An unlisted namespace is therefore left unmanaged here, and what it ends up
  # with depends on whether it already has a quota:
  #
  #   - No quota yet (a new namespace, or a network namespace listed in
  #     var.namespaces): Rancher stamps the zero default on it and nothing can
  #     be scheduled there. This is what holds the network namespaces at zero.
  #   - A quota already stamped from an earlier, non-zero default: it keeps it.
  #     Rancher does not re-stamp existing namespaces when the default changes,
  #     and no block is emitted here to overwrite it, so the old allowance
  #     silently survives as drift this module will not correct.
  #
  # Either way partial adoption is a decision: list every namespace that needs
  # an allowance.
  #
  # Use this when one namespace would otherwise be able to consume the whole
  # project quota, e.g. a project whose namespaces differ by an order of
  # magnitude in size.
  dynamic "resource_quota" {
    for_each = try([local.effective_namespace_quotas[each.value]], [])
    content {
      limit {
        limits_cpu       = resource_quota.value.cpu_limit
        limits_memory    = resource_quota.value.memory_limit
        requests_storage = resource_quota.value.storage_limit
      }
    }
  }

  # field.cattle.io/projectId is required for the Harvester UI to show
  # resource quota information correctly for namespaces in this project.
  labels = {
    "field.cattle.io/projectId" = split(":", rancher2_project.this.id)[1]
  }

  # description may be set manually in Rancher UI; ignore to avoid removing it.
  lifecycle {
    ignore_changes = [description, labels["kubernetes.io/metadata.name"]]
  }
}

# ── Network namespace ─────────────────────────────────────────────────────────
# Created when create_network_namespace = true OR when vlan_id is set.
# Labelled so the credential reconciler skips it (no harvesterconfig needed).

resource "rancher2_namespace" "network" {
  count            = local.create_net_ns ? 1 : 0
  name             = local.network_namespace
  project_id       = rancher2_project.this.id
  wait_for_cluster = false

  # Zero-limit quota prevents any VMs from being created in the network namespace.
  resource_quota {
    limit {
      limits_cpu       = "0"
      limits_memory    = "0Mi"
      requests_storage = "0Gi"
    }
  }

  labels = {
    "field.cattle.io/projectId" = split(":", rancher2_project.this.id)[1]
    "platform.wso2.com/role"    = "network-namespace"
  }

  lifecycle {
    ignore_changes = [description, labels["kubernetes.io/metadata.name"]]
  }

  depends_on = [rancher2_namespace.this]
}

# ── Common namespace ──────────────────────────────────────────────────────────
# Created when create_common_namespace = true. Hosts all network resources
# (harvester_network resources) and cloud-init templates. Mutually exclusive
# with the -net network namespace — both cannot be active simultaneously.

resource "rancher2_namespace" "common" {
  count            = local.create_common_ns ? 1 : 0
  name             = local.common_namespace
  project_id       = rancher2_project.this.id
  wait_for_cluster = false

  # Zero-limit quota prevents VM workloads from being scheduled in this namespace.
  resource_quota {
    limit {
      limits_cpu       = "0"
      limits_memory    = "0Mi"
      requests_storage = "0Gi"
    }
  }

  labels = {
    "field.cattle.io/projectId" = split(":", rancher2_project.this.id)[1]
    "platform.wso2.com/role"    = "common-namespace"
  }

  lifecycle {
    ignore_changes = [description, labels["kubernetes.io/metadata.name"]]
  }

  depends_on = [rancher2_namespace.this]
}

# ── Harvester network (whenever vlan_id is set, with or without VyOS) ─────────
# Created directly here so it exists regardless of whether VyOS is configured.
# Environments using physical switch VLAN assignment skip VyOS but still need
# the harvester_network resource to attach VMs to the correct VLAN.

resource "harvester_network" "tenant" {
  for_each             = var.vlan_id != null ? toset([for id in var.vlan_id : tostring(id)]) : toset([])
  name                 = lookup(var.vlan_network_names, each.value, "${var.project_name}-vlan${each.value}")
  namespace            = local.active_net_ns_name
  vlan_id              = tonumber(each.value)
  cluster_network_name = var.cluster_network_name

  # VyOS path: manual routing with a deterministic /23 from 10.0.0.0/8 (single VLAN only).
  # DigiOps / physical-switch path: auto routing — the upstream router
  # advertises the gateway; no explicit CIDR or gateway needed here.
  route_mode    = local.use_vyos ? "manual" : "auto"
  route_cidr    = local.use_vyos ? local.tenant_subnet : null
  route_gateway = local.use_vyos ? local.tenant_gateway : null

  # When VyOS is configured, wait for the vif/DHCP to be provisioned before
  # the network is visible to tenant VMs. for_each with empty set is a no-op.
  depends_on = [rancher2_namespace.network, rancher2_namespace.common, module.vyos_tenant]
}

# ── VM network (simple path: vm_vlan_id) ──────────────────────────────────────
# Created when vm_vlan_id is set. Attached to cluster_network_name (default 'vm-network').
# Named <project_name>-vlan<id> by default. Always auto-routed.
# For multi-VLAN or VyOS scenarios use the legacy vlan_id list below instead.

resource "harvester_network" "vm" {
  count                = var.vm_network_vlan_id != null ? 1 : 0
  name                 = coalesce(var.vm_network_name, "${var.project_name}-vlan${var.vm_network_vlan_id}")
  namespace            = local.active_net_ns_name
  vlan_id              = var.vm_network_vlan_id
  cluster_network_name = var.cluster_network_name
  route_mode           = "auto"

  depends_on = [rancher2_namespace.network, rancher2_namespace.common]
}

# ── Storage network (only when storage_vlan_id is set) ────────────────────────
# Attached to storage_cluster_network_name (default 'strg-network'), which maps
# to the dedicated storage NIC (e.g. enp2s0) on the Harvester nodes.
# Always auto-routed — the upstream switch advertises the storage gateway.
# Route and DHCP settings for this interface are handled by VM cloud-init
# (use-routes: false on enp2s0 ensures no default route is stolen from the VM NIC).

resource "harvester_network" "storage" {
  count                = var.storage_network_vlan_id != null ? 1 : 0
  name                 = coalesce(var.storage_network_name, "${var.project_name}-strg-vlan${var.storage_network_vlan_id}")
  namespace            = local.active_net_ns_name
  vlan_id              = var.storage_network_vlan_id
  cluster_network_name = var.storage_cluster_network_name
  route_mode           = "auto"

  depends_on = [rancher2_namespace.network, rancher2_namespace.common]
}

# ── VyOS configuration (only when vyos_endpoint is also set) ──────────────────
# Environments using physical switch VLAN assignment omit vyos_endpoint and
# only get the harvester_network above. Environments with VyOS get the full
# vif sub-interface, DHCP server, and NAT rule in addition.

module "vyos_tenant" {
  count  = local.use_vyos ? 1 : 0
  source = "../vyos-tenant"

  tenant_name   = var.project_name
  vlan_id       = var.vlan_id[0]
  vyos_endpoint = var.vyos_endpoint
  vyos_api_key  = var.vyos_api_key
}


# ── One binding per (principal, role) pair. ───────────────────────────────────
# Key is derived from the principal value + role so that switching principal
# type (e.g. group_principal_id → user_principal_id) produces a different key,
# causing Terraform to destroy the old binding and create the new one rather
# than silently keeping stale state due to Computed field behaviour.
resource "rancher2_project_role_template_binding" "this" {
  for_each = {
    for idx, b in var.group_role_bindings :
    "${var.project_name}--${coalesce(b.group_principal_id, b.group_id, b.user_principal_id, b.user_id)}--${idx}" => b
  }

  # Long keys get a hash-of-the-key suffix instead of a plain 63-char truncation,
  # so two long keys can't collide onto the same name. Short keys (the vast
  # majority — existing tenant spaces) are untouched: name is ForceNew, so
  # changing it would destroy+recreate the binding.
  name               = length(each.key) <= 63 ? trim(substr(replace(replace(lower(each.key), "/[^a-z0-9-]/", "-"), "/-{2,}/", "-"), 0, 63), "-") : "${substr(replace(replace(lower(each.key), "/[^a-z0-9-]/", "-"), "/-{2,}/", "-"), 0, 54)}-${substr(sha1(each.key), 0, 8)}"
  project_id         = rancher2_project.this.id
  role_template_id   = each.value.role_template_id
  group_principal_id = each.value.group_principal_id
  group_id           = each.value.group_id
  user_principal_id  = each.value.user_principal_id
  user_id            = each.value.user_id
}

# ── Shared image access ────────────────────────────────────────────────────────
# Grants each unique group in group_role_bindings a read-only binding to the
# shared images project. Using rancher2_project_role_template_binding (Rancher-
# native) rather than kubernetes_role_binding_v1. Groups are deduplicated and
# sorted so the idx-based key is stable across plan/apply runs.
#
# The shared project is discovered by name (shared_image_project_name, default
# "shared") so callers do not need to pass a project ID. The data source is
# guarded by both enable_shared_image_access AND the presence of at least one
# group binding — this prevents a spurious lookup when the module itself IS the
# shared space (no group_role_bindings configured) or when access is disabled.
#
# Callers should ensure the shared project exists before this module runs by
# adding depends_on = [module.shared_space] at the module call site.

locals {
  # Deduplicate by principal value across all four field types so one principal
  # with multiple role bindings only gets one shared-image access binding.
  # Sorted for a stable idx → binding mapping that doesn't drift on list reorder.
  _image_access_deduped = var.enable_shared_image_access ? {
    for b in var.group_role_bindings :
    coalesce(b.group_principal_id, b.group_id, b.user_principal_id, b.user_id) => b...
  } : {}

  _sorted_image_keys = sort(keys(local._image_access_deduped))

  # Map: "<project_name>-img-<idx>" => binding object
  shared_image_bindings = {
    for idx, key in local._sorted_image_keys :
    "${var.project_name}-img-${idx}" => local._image_access_deduped[key][0]
  }
}

data "rancher2_project" "shared_images" {
  count      = var.enable_shared_image_access && length(local._sorted_image_keys) > 0 ? 1 : 0
  cluster_id = var.cluster_id
  name       = var.shared_image_project_name
}

resource "rancher2_project_role_template_binding" "shared_image_access" {
  for_each = local.shared_image_bindings

  name               = length(each.key) <= 63 ? trim(substr(replace(replace(lower(each.key), "/[^a-z0-9-]/", "-"), "/-{2,}/", "-"), 0, 63), "-") : "${substr(replace(replace(lower(each.key), "/[^a-z0-9-]/", "-"), "/-{2,}/", "-"), 0, 54)}-${substr(sha1(each.key), 0, 8)}"
  project_id         = data.rancher2_project.shared_images[0].id
  role_template_id   = "read-only"
  group_principal_id = each.value.group_principal_id
  group_id           = each.value.group_id
  user_principal_id  = each.value.user_principal_id
  user_id            = each.value.user_id
}

# ── Node cloud-init template ──────────────────────────────────────────────────
# Instantiated when create_common_namespace = true AND create_node_cloud_config = true.
# Delegates to the tenant-cloud-config sub-module which owns the kubernetes provider.
# The root module must configure a default `provider "kubernetes"` pointed at the
# Harvester cluster kubeconfig — no aliased provider or providers meta-argument needed.

module "cloud_config" {
  count  = local.create_cloud_config ? 1 : 0
  source = "../tenant-cloud-config"

  namespace           = local.common_namespace
  ntp_server          = var.cloud_config_ntp_server
  ssh_authorized_keys = var.cloud_config_ssh_authorized_keys

  depends_on = [rancher2_namespace.common]
}

# ── CI/CD bot users ───────────────────────────────────────────────────────────
# Optional per-tenant machine identities for Terraform/CI pipelines.
# Only instantiated when bot_users is non-empty — all existing tenant spaces
# that omit this variable are completely unaffected.

module "bot_user" {
  for_each = { for b in var.bot_users : b.name => b }
  source   = "../rancher-bot-user"

  name                       = "${var.project_name}-${each.value.name}"
  password                   = each.value.password
  cluster_id                 = var.cluster_id
  project_id                 = rancher2_project.this.id
  cluster_role_template_ids  = each.value.cluster_role_template_ids
  project_role_template_ids  = each.value.project_role_template_ids
  can_provision_clusters     = each.value.can_provision_clusters
  token_ttl                  = each.value.token_ttl
  token_rotation_version     = each.value.token_rotation_version
  password_rotation_version  = each.value.password_rotation_version
  enable_shared_image_access = each.value.enable_shared_image_access
  shared_image_project_name  = each.value.shared_image_project_name

  depends_on = [rancher2_namespace.this]
}
