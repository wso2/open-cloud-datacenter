// Package db — teardown.go
//
// Tenant and project delete. A delete is two steps:
//
//  1. Mark*Deleting refuses a tenant or project that still holds anything
//     (NotEmptyError lists what), and otherwise flips its status to DELETING.
//     From then on the middleware refuses writes to it.
//  2. WithDeleting* locks the row and runs one teardown step (deleting the
//     Kubernetes namespace, see internal/teardown). Once the namespace is gone
//     it removes, in the same transaction, the rows that only make sense with
//     the tenant or project (service accounts, role assignments, quotas) and
//     then the row itself.
//
// Audit events are never deleted.
package db

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/wso2/dc-api/internal/models"
)

// ErrProjectNotFound and ErrTenantNotFound are returned by Mark*Deleting when
// the slug is not registered.
var (
	ErrProjectNotFound = errors.New("project not found")
	ErrTenantNotFound  = errors.New("tenant not found")
)

// Remaining names one thing that blocks a delete.
type Remaining struct {
	Kind string
	Name string
}

// NotEmptyError is returned by Mark*Deleting when the tenant or project still
// holds something that must be deleted first.
type NotEmptyError struct {
	What      string // "project" or "tenant"
	Remaining []Remaining
}

func (e *NotEmptyError) Error() string {
	parts := make([]string, len(e.Remaining))
	for i, r := range e.Remaining {
		parts[i] = r.Kind + " " + r.Name
	}
	return fmt.Sprintf("%s is not empty; delete these first: %s", e.What, strings.Join(parts, ", "))
}

// remainingPerKind caps how many rows of one kind a NotEmptyError lists.
const remainingPerKind = 10

// blockingTables are the tables whose rows block a delete, with the kind name
// and the column shown in the error. Every one carries project_uuid and
// tenant_uuid. Service accounts are absent on purpose: they are removed with
// their tenant or project.
var blockingTables = []struct {
	table string
	kind  string // empty: derived from resources.type
	label string
}{
	{"resources", "", "name"},
	{"databases", "database", "name"},
	{"key_vaults", "key vault", "name"},
	{"private_endpoints", "private endpoint", "name"},
	{"vnets", "VNet", "name"},
	{"subnets", "subnet", "name"},
	{"peerings", "peering", "name"},
	{"route_tables", "route table", "name"},
	{"route_table_associations", "route table association", "id::text"},
	{"network_security_groups", "network security group", "name"},
	{"nsg_attachments", "NSG attachment", "id::text"},
	{"private_dns_zones", "private DNS zone", "zone_name"},
	{"dns_records", "DNS record", "name"},
}

// listBlocking returns what in blockingTables still references the given
// scope column (project_uuid or tenant_uuid).
func listBlocking(ctx context.Context, tx pgx.Tx, scopeCol string, scopeUUID uuid.UUID) ([]Remaining, error) {
	var out []Remaining
	for _, bt := range blockingTables {
		kindExpr := "'" + bt.kind + "'"
		if bt.kind == "" {
			// VIRTUAL_MACHINE -> virtual machine
			kindExpr = "lower(replace(type::text, '_', ' '))"
		}
		q := fmt.Sprintf(`SELECT %s, %s FROM %s WHERE %s = $1 ORDER BY 2 LIMIT %d`,
			kindExpr, bt.label, bt.table, scopeCol, remainingPerKind)
		rows, err := tx.Query(ctx, q, scopeUUID)
		if err != nil {
			return nil, fmt.Errorf("db list %s: %w", bt.table, err)
		}
		for rows.Next() {
			var rem Remaining
			if err := rows.Scan(&rem.Kind, &rem.Name); err != nil {
				rows.Close()
				return nil, fmt.Errorf("db scan %s: %w", bt.table, err)
			}
			out = append(out, rem)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("db list %s: %w", bt.table, err)
		}
	}
	return out, nil
}

// MarkProjectDeleting refuses a non-empty project and otherwise sets it to
// DELETING. A project already DELETING is returned unchanged, so a repeated
// delete is accepted again.
func (r *Repository) MarkProjectDeleting(ctx context.Context, tenantID, projectID string) (*models.Project, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("db begin tx (mark project deleting): %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	var p models.Project
	err = scanProject(tx.QueryRow(ctx,
		`SELECT `+projectCols+` FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
		tenantID, projectID), &p)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrProjectNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("db lock project: %w", err)
	}
	if p.Status != models.LifecycleDeleting {
		remaining, err := listBlocking(ctx, tx, "project_uuid", p.ProjectUUID)
		if err != nil {
			return nil, err
		}
		if len(remaining) > 0 {
			return nil, &NotEmptyError{What: "project", Remaining: remaining}
		}
		if err := scanProject(tx.QueryRow(ctx,
			`UPDATE projects SET status = $2 WHERE project_uuid = $1 RETURNING `+projectCols,
			p.ProjectUUID, models.LifecycleDeleting), &p); err != nil {
			return nil, fmt.Errorf("db mark project deleting: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("db commit tx (mark project deleting): %w", err)
	}
	return &p, nil
}

// WithDeletingProject coordinates one teardown step for a DELETING project.
// It locks the project row (FOR UPDATE) and runs step while holding the lock;
// step deletes the namespace and reports whether it is gone. Once it is, the
// project's service accounts, role assignments and row (its project_quotas
// row cascades) are removed in the same transaction.
//
// If the project is no longer DELETING, because another worker already
// finished it, it returns done without running step: stale work stops before
// touching Kubernetes. Holding the row lock also means no project with the
// same id can be created until this step commits.
//
// A resource created in the project after it was marked DELETING (the insert
// trigger makes this very unlikely) makes the row delete fail on the foreign
// key; the project then stays DELETING until that resource is deleted.
func (r *Repository) WithDeletingProject(ctx context.Context, projectUUID uuid.UUID, step func(context.Context) (bool, error)) (bool, error) {
	return r.withDeleting(ctx, `SELECT true FROM projects WHERE project_uuid = $1 AND status = 'DELETING' FOR UPDATE`,
		projectUUID, step, []finishStep{
			{"service account role assignments", `
				DELETE FROM role_assignments
				WHERE  principal_type = 'service_account'
				  AND  principal_id IN (SELECT id::text FROM service_accounts WHERE project_uuid = $1)`},
			{"service accounts", `DELETE FROM service_accounts WHERE project_uuid = $1`},
			{"role assignments", `DELETE FROM role_assignments WHERE scope_type = 'project' AND scope_uuid = $1`},
			{"project", `DELETE FROM projects WHERE project_uuid = $1`},
		})
}

type finishStep struct{ what, sql string }

// withDeleting is the shared body of WithDeletingProject/WithDeletingTenant.
func (r *Repository) withDeleting(ctx context.Context, lockQ string, id uuid.UUID,
	step func(context.Context) (bool, error), finish []finishStep) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("db begin tx (teardown %s): %w", id, err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	var locked bool
	if err := tx.QueryRow(ctx, lockQ, id).Scan(&locked); errors.Is(err, pgx.ErrNoRows) {
		return true, nil // finished by another worker
	} else if err != nil {
		return false, fmt.Errorf("db lock %s for teardown: %w", id, err)
	}
	gone, err := step(ctx)
	if err != nil || !gone {
		return false, err
	}
	for _, f := range finish {
		if _, err := tx.Exec(ctx, f.sql, id); err != nil {
			return false, fmt.Errorf("db delete %s %s: %w", id, f.what, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("db commit tx (teardown %s): %w", id, err)
	}
	return true, nil
}

// ListDeletingProjects returns every project in DELETING, oldest first.
func (r *Repository) ListDeletingProjects(ctx context.Context) ([]models.Project, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT `+projectCols+` FROM projects WHERE status = $1 ORDER BY updated_at`,
		models.LifecycleDeleting)
	if err != nil {
		return nil, fmt.Errorf("db list deleting projects: %w", err)
	}
	defer rows.Close()
	var out []models.Project
	for rows.Next() {
		var p models.Project
		if err := scanProject(rows, &p); err != nil {
			return nil, fmt.Errorf("db scan deleting project: %w", err)
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// MarkTenantDeleting refuses a tenant that still has projects (in any state)
// or resources, and otherwise sets it to DELETING. A tenant already DELETING
// is returned unchanged.
func (r *Repository) MarkTenantDeleting(ctx context.Context, tenantID string) (*models.Tenant, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("db begin tx (mark tenant deleting): %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	var t models.Tenant
	err = scanTenant(tx.QueryRow(ctx,
		`SELECT `+tenantCols+` FROM tenants WHERE id = $1 FOR UPDATE`, tenantID), &t)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrTenantNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("db lock tenant: %w", err)
	}
	if t.Status != models.LifecycleDeleting {
		remaining, err := tenantProjects(ctx, tx, t.TenantUUID)
		if err != nil {
			return nil, err
		}
		// Projects own every resource, so this only finds rows written
		// before resources carried a project.
		orphans, err := listBlocking(ctx, tx, "tenant_uuid", t.TenantUUID)
		if err != nil {
			return nil, err
		}
		remaining = append(remaining, orphans...)
		if len(remaining) > 0 {
			return nil, &NotEmptyError{What: "tenant", Remaining: remaining}
		}
		if err := scanTenant(tx.QueryRow(ctx,
			`UPDATE tenants SET status = $2 WHERE tenant_uuid = $1 RETURNING `+tenantCols,
			t.TenantUUID, models.LifecycleDeleting), &t); err != nil {
			return nil, fmt.Errorf("db mark tenant deleting: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("db commit tx (mark tenant deleting): %w", err)
	}
	return &t, nil
}

// tenantProjects lists a tenant's projects as Remaining entries; a project
// still being deleted says so.
func tenantProjects(ctx context.Context, tx pgx.Tx, tenantUUID uuid.UUID) ([]Remaining, error) {
	rows, err := tx.Query(ctx,
		`SELECT id, status FROM projects WHERE tenant_uuid = $1 ORDER BY id`, tenantUUID)
	if err != nil {
		return nil, fmt.Errorf("db list tenant projects: %w", err)
	}
	defer rows.Close()
	var out []Remaining
	for rows.Next() {
		var id, status string
		if err := rows.Scan(&id, &status); err != nil {
			return nil, fmt.Errorf("db scan tenant project: %w", err)
		}
		if status == models.LifecycleDeleting {
			id += " (still deleting)"
		}
		out = append(out, Remaining{Kind: "project", Name: id})
	}
	return out, rows.Err()
}

// WithDeletingTenant is WithDeletingProject for a tenant. Once step reports
// the namespace gone, it removes the tenant's service accounts, role
// assignments, legacy quota row and the tenant row. While the lock is held no
// tenant with the same id can be registered.
func (r *Repository) WithDeletingTenant(ctx context.Context, tenantUUID uuid.UUID, step func(context.Context) (bool, error)) (bool, error) {
	return r.withDeleting(ctx, `SELECT true FROM tenants WHERE tenant_uuid = $1 AND status = 'DELETING' FOR UPDATE`,
		tenantUUID, step, []finishStep{
			{"service account role assignments", `
				DELETE FROM role_assignments
				WHERE  principal_type = 'service_account'
				  AND  principal_id IN (SELECT id::text FROM service_accounts WHERE tenant_uuid = $1)`},
			{"service accounts", `DELETE FROM service_accounts WHERE tenant_uuid = $1`},
			{"role assignments", `DELETE FROM role_assignments WHERE scope_type = 'tenant' AND scope_uuid = $1`},
			{"quota", `DELETE FROM quotas WHERE tenant_uuid = $1`},
			{"tenant", `DELETE FROM tenants WHERE tenant_uuid = $1`},
		})
}

// ListDeletingTenants returns every tenant in DELETING.
func (r *Repository) ListDeletingTenants(ctx context.Context) ([]models.Tenant, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT `+tenantCols+` FROM tenants WHERE status = $1 ORDER BY id`, models.LifecycleDeleting)
	if err != nil {
		return nil, fmt.Errorf("db list deleting tenants: %w", err)
	}
	defer rows.Close()
	var out []models.Tenant
	for rows.Next() {
		var t models.Tenant
		if err := scanTenant(rows, &t); err != nil {
			return nil, fmt.Errorf("db scan deleting tenant: %w", err)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// GetProjectStateByTenantAndSlug is the middleware lookup: the project's
// UUID and status, or uuid.Nil when the slug is not registered.
func (r *Repository) GetProjectStateByTenantAndSlug(ctx context.Context, tenantID, projectSlug string) (uuid.UUID, string, error) {
	var u uuid.UUID
	var status string
	err := r.pool.QueryRow(ctx,
		`SELECT project_uuid, status FROM projects WHERE tenant_id = $1 AND id = $2`,
		tenantID, projectSlug).Scan(&u, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, "", nil
	}
	if err != nil {
		return uuid.Nil, "", fmt.Errorf("db get project state: %w", err)
	}
	return u, status, nil
}

// GetTenantStateBySlug is the middleware lookup: the tenant's UUID and
// status, or uuid.Nil when the slug is not registered.
func (r *Repository) GetTenantStateBySlug(ctx context.Context, slug string) (uuid.UUID, string, error) {
	var u uuid.UUID
	var status string
	err := r.pool.QueryRow(ctx,
		`SELECT tenant_uuid, status FROM tenants WHERE id = $1`, slug).Scan(&u, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, "", nil
	}
	if err != nil {
		return uuid.Nil, "", fmt.Errorf("db get tenant state: %w", err)
	}
	return u, status, nil
}

// ProjectUUIDExists reports whether a project row with this UUID exists, in
// any state. Teardown uses it to tell a stray namespace (its labelled owner is
// gone) from one that belongs to a live project.
func (r *Repository) ProjectUUIDExists(ctx context.Context, u uuid.UUID) (bool, error) {
	var ok bool
	if err := r.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM projects WHERE project_uuid = $1)`, u).Scan(&ok); err != nil {
		return false, fmt.Errorf("db project exists: %w", err)
	}
	return ok, nil
}

// TenantUUIDExists is ProjectUUIDExists for tenants.
func (r *Repository) TenantUUIDExists(ctx context.Context, u uuid.UUID) (bool, error) {
	var ok bool
	if err := r.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM tenants WHERE tenant_uuid = $1)`, u).Scan(&ok); err != nil {
		return false, fmt.Errorf("db tenant exists: %w", err)
	}
	return ok, nil
}

// WithActiveProject runs fn while holding a share lock on the project row, if
// the project with this UUID is ACTIVE; it reports whether fn ran. Background
// namespace provisioning uses it: MarkProjectDeleting and teardown take the
// row FOR UPDATE, so a delete waits until provisioning has finished, and
// provisioning that starts after a delete finds no ACTIVE row and does
// nothing. No provisioning step can therefore act for a project that is being
// deleted or has been replaced. Resource inserts are not blocked: their
// foreign-key check takes FOR KEY SHARE, which is compatible.
func (r *Repository) WithActiveProject(ctx context.Context, projectUUID uuid.UUID, fn func(context.Context) error) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("db begin tx (active project %s): %w", projectUUID, err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	var active bool
	err = tx.QueryRow(ctx,
		`SELECT true FROM projects WHERE project_uuid = $1 AND status = 'ACTIVE' FOR SHARE`,
		projectUUID).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("db lock active project %s: %w", projectUUID, err)
	}
	if err := fn(ctx); err != nil {
		return true, err
	}
	if err := tx.Commit(ctx); err != nil {
		return true, fmt.Errorf("db commit tx (active project %s): %w", projectUUID, err)
	}
	return true, nil
}
