# Module: management/tenant-space

Provisions a complete isolated workspace for a product team within the Harvester cluster:
a Rancher project with resource quotas, a primary namespace, and flexible role bindings for
any combination of groups and roles.

Use this module once per product team. Each call is independent — teams do not share state.

## When to Use

Use `tenant-space` when onboarding a product team that needs:

- A dedicated Rancher project with enforced CPU/memory/storage quotas
- An initial namespace to deploy workloads into
- Specific Rancher roles assigned to an LDAP/OIDC group (e.g. full ownership, or read-only metrics access)

For lightweight bulk project creation without role bindings, see [`rbac`](../rbac/README.md).

## Prerequisites

| Prerequisite | Where it comes from |
|---|---|
| Rancher cluster ID | `module.harvester_integration.harvester_cluster_id` |
| Custom role template IDs | `module.cluster_roles.vm_metrics_observer_role_id` (or other custom roles) |
| Group principal ID | Rancher's representation of an OIDC/LDAP group (visible in Rancher UI under Authentication) |

## Requirements

| Name | Version |
|------|---------|
| terraform | >= 1.3 |
| rancher/rancher2 | ~> 13.1 |

## Usage

### Full Team Onboarding

The team owns the project and can also view VM metrics:

```hcl
module "cluster_roles" {
  source = "github.com/wso2/open-cloud-datacenter//modules/tenancy/cluster-roles?ref=terraform/v0.1.0"
}

module "tenant_space_iam" {
  source = "github.com/wso2/open-cloud-datacenter//modules/tenancy/tenant-space?ref=terraform/v0.1.0"

  cluster_id    = module.harvester_integration.harvester_cluster_id
  project_name  = "iam-team"
  cpu_limit     = "8"
  memory_limit  = "16Gi"
  storage_limit = "200Gi"

  group_role_bindings = [
    {
      group_principal_id = "openid://iam-engineers"   # OIDC group claim value
      role_template_id   = "project-member"           # built-in: can create/manage resources
    },
    {
      group_principal_id = "openid://iam-engineers"
      role_template_id   = module.cluster_roles.vm_metrics_observer_role_id  # see VM metrics
    },
  ]
}
```

### Read-Only Observer (no project ownership)

A user or group that should only see VM metrics in the Harvester dashboard, nothing else:

```hcl
module "tenant_space_iam" {
  source = "github.com/wso2/open-cloud-datacenter//modules/tenancy/tenant-space?ref=terraform/v0.1.0"

  cluster_id    = module.harvester_integration.harvester_cluster_id
  project_name  = "iam-team"
  cpu_limit     = "8"
  memory_limit  = "16Gi"
  storage_limit = "200Gi"

  group_role_bindings = [
    # project-member intentionally omitted — observer only
    {
      group_principal_id = "openid://iam-observers"
      role_template_id   = module.cluster_roles.vm_metrics_observer_role_id
    },
  ]
}
```

### Multiple Groups with Different Roles

Bind an engineering group as owners and a separate ops group as observers:

```hcl
group_role_bindings = [
  { group_principal_id = "openid://iam-engineers", role_template_id = "project-member" },
  { group_principal_id = "openid://iam-engineers", role_template_id = module.cluster_roles.vm_metrics_observer_role_id },
  { group_principal_id = "openid://dc-ops",        role_template_id = module.cluster_roles.vm_metrics_observer_role_id },
]
```

## Inputs

| Name | Description | Type | Default | Required |
|------|-------------|------|---------|----------|
| `cluster_id` | Rancher cluster ID of the Harvester HCI cluster | `string` | — | yes |
| `project_name` | Project name (lowercase, hyphen-separated) | `string` | — | yes |
| `namespace_name` | Primary namespace name. Defaults to `<project_name>-ns` | `string` | `null` | no |
| `cpu_limit` | Total CPU limit for the project (e.g. `"8"`, `"500m"`) | `string` | — | yes |
| `memory_limit` | Total memory limit for the project (e.g. `"16Gi"`) | `string` | — | yes |
| `storage_limit` | Total persistent storage limit (e.g. `"200Gi"`) | `string` | — | yes |
| `namespace_cpu_limit` | Per-namespace default CPU limit. Defaults to `cpu_limit`, or to `0` when a namespace quota is in effect | `string` | `null` | no |
| `namespace_memory_limit` | Per-namespace default memory limit. Defaults to `memory_limit`, or to `0Mi` when a namespace quota is in effect | `string` | `null` | no |
| `namespace_storage_limit` | Per-namespace default storage limit. Defaults to `storage_limit`, or to `0Gi` when a namespace quota is in effect | `string` | `null` | no |
| `namespace_quotas` | Per-namespace quotas keyed by namespace name. Setting it zeroes the namespace default, so an unlisted namespace with no quota yet is capped at zero; one that already has a quota keeps it. See Resource Quota Notes | `map(object({cpu_limit, memory_limit, storage_limit}))` | `{}` | no |
| `group_role_bindings` | List of `{ group_principal_id, role_template_id }` pairs | `list(object)` | `[]` | no |

### Resource Quota Notes

- `cpu_limit` / `memory_limit` / `storage_limit` apply to the **project aggregate** — the
  total across all namespaces in the project.
- `namespace_*` variants set the **per-namespace default** that Rancher enforces when a new
  namespace is created inside the project. If not set, they default to the project limits.
- When the project has a single namespace (the default), setting project and namespace limits
  to the same value is correct.
- When multiple namespaces are expected, set `namespace_*` limits to a fraction of the
  project total (e.g. project `cpu_limit = "16"`, `namespace_cpu_limit = "8"` for two namespaces).
- `namespace_*` is a **single default shared by every namespace** in the project. When the
  namespaces differ substantially in size, that default has to be large enough for the biggest
  one — which lets any other namespace grow to the same size, bounded only by the project
  aggregate. Use `namespace_quotas` to size each namespace independently:

  ```hcl
  namespaces = ["cloud-cp", "cloud-dp", "identity-platform"]

  cpu_limit     = "400"
  memory_limit  = "980Gi"
  storage_limit = "4500Gi"

  namespace_quotas = {
    "cloud-dp"          = { cpu_limit = "282", memory_limit = "669Gi", storage_limit = "2260Gi" }
    "cloud-cp"          = { cpu_limit = "58", memory_limit = "141Gi", storage_limit = "1580Gi" }
    "identity-platform" = { cpu_limit = "2", memory_limit = "2Gi", storage_limit = "12Gi" }
  }
  ```

  A **single-namespace project** needs none of this: that namespace *is* the project, so the
  module gives it the project limit outright and zeroes the namespace default. Set
  `cpu_limit` / `memory_limit` / `storage_limit` and nothing else — no `namespace_quotas`
  entry that just repeats them.

  Rancher validates the namespace default as `default x namespaces-without-their-own-quota`
  against the project limit and returns a 422 (`code=MaxLimitExceeded`) when the product
  exceeds it — so a default equal to the project limit only validates while at most one
  namespace relies on it. When a namespace quota is in effect, whether from `namespace_quotas`
  or derived for a single-namespace project, the namespace default therefore drops to
  `0` / `0Mi` / `0Gi`: every namespace that needs an allowance has one stated explicitly, the
  product is zero for any namespace count, and a namespace added to the project later without
  a map entry gets nothing rather than silently drawing on the project pool. Set
  `namespace_*_limit` explicitly to override that.

  `namespace_quotas` requires a project-level `cpu_limit`, and every key must be a namespace
  this module creates. A namespace left out of the map is not managed here. If it has no quota
  yet it falls to the zeroed default and is capped at zero — that is how the network namespaces
  passed in `namespaces` are held down. If it already carries a quota stamped from an earlier
  non-zero default it keeps that quota, because Rancher does not re-stamp existing namespaces
  and no block is emitted to overwrite it; that allowance survives as drift the module will not
  correct. List every namespace that needs an allowance, or set `namespace_*_limit` to pick a
  different default for the remainder.
- The network (`-net`) and common (`-common`) namespaces always carry their own zero-limit
  quota and are not configurable through `namespace_quotas`.

### Group Principal ID Format

The `group_principal_id` format depends on your auth provider configured in Rancher:

| Auth Provider | Format example |
|---|---|
| Local | `local://group-id` |
| Generic OIDC (Asgardeo) | `openid://group-claim-value` |
| LDAP / AD | `ldap://cn=team,ou=groups,dc=example,dc=com` |

The exact value is visible in Rancher UI under **Users & Auth → Groups** after the group
has signed in at least once.

## Outputs

| Name | Description |
|------|-------------|
| `project_id` | Rancher project ID — use as input to workload cluster modules |
| `project_name` | Project name |
| `namespace_id` | ID of the primary namespace |
| `namespace_name` | Name of the primary namespace |

## Notes

- Each `tenant-space` module call is independent. Adding a new team = new module block.
- Removing a module block will destroy the project, namespace, and all role bindings.
  Ensure workloads are migrated before removing.
- The `group_role_bindings` list is stable across plan/apply — changing the order of entries
  will cause bindings to be destroyed and recreated. Add new entries at the end.
