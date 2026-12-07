//go:build integration

package integration

// tenant_project_delete_test.go — tenant and project delete.
//
//  1. A project that still holds a resource is refused with 409, and the
//     message names the resource.
//  2. An empty project is accepted with 202, then disappears together with
//     its project-scoped role assignments.
//  3. A DELETING project refuses writes (409) but still answers reads and a
//     repeated delete.
//  4. A tenant with a project is refused with 409 naming the project; only a
//     platform admin may delete a tenant; an empty tenant is accepted with
//     202 and disappears together with its tenant-scoped role assignments.
//  5. A DELETING tenant refuses writes such as creating a project.
//  6. Names that would share a Kubernetes namespace are refused at create.
//  7. The database refuses a row added to a DELETING project, and a project
//     added to a DELETING tenant, even past the middleware.
//
// Runs in cluster-free (nop) mode: the delete flow is decided in the database
// and handlers. Against a live cluster the same tests also remove the
// namespaces.

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/wso2/dc-api/internal/db"
	"github.com/wso2/dc-api/internal/models"
)

// deleteTestTenant registers a fresh tenant with an owner and returns the
// tenant ID and the owner's client.
func deleteTestTenant(t *testing.T, label string) (string, *APIClient) {
	t.Helper()
	tenantID := randomTenantID(label)
	mustGrantOwner(t, tenantID, tenantID)
	token, err := env.JWT.MintToken(tenantID, tenantID+"-email")
	require.NoError(t, err)
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM vnets WHERE tenant_id = $1`, tenantID)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM projects WHERE tenant_id = $1`, tenantID)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM role_assignments WHERE scope_id = $1`, tenantID)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM tenants WHERE id = $1`, tenantID)
	})
	return tenantID, NewAPIClientForTenant(env.BaseURL, token, tenantID)
}

// deleteTestAdmin returns a platform-admin client for tenantID.
func deleteTestAdmin(t *testing.T, tenantID string) *APIClient {
	t.Helper()
	sub := "sub-delete-admin-" + randomName("u")
	token, err := env.JWT.MintTokenWithGroups(sub, sub+"@test.dc", []string{"dc-admin"})
	require.NoError(t, err)
	return NewAPIClientForTenant(env.BaseURL, token, tenantID)
}

// createDeleteTestProject creates project p1 and returns its UUID.
func createDeleteTestProject(t *testing.T, client *APIClient) uuid.UUID {
	t.Helper()
	p, body, status, err := client.CreateProject(context.Background(), CreateProjectRequest{
		ID: "p1", Name: "P1", CPUCores: 4, MemoryGB: 8, StorageGB: 100,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusCreated, status, "create project: %s", body)
	u, err := uuid.Parse(p.ProjectUUID)
	require.NoError(t, err)
	return u
}

// waitGone polls path until it returns 404.
func waitGone(t *testing.T, client *APIClient, path string) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		body, status, err := client.do(context.Background(), http.MethodGet, path, nil)
		require.NoError(t, err)
		if status == http.StatusNotFound {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s still answers %d after 20s: %s", path, status, body)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func countRows(t *testing.T, query string, args ...interface{}) int {
	t.Helper()
	var n int
	require.NoError(t, env.DB.Pool().QueryRow(context.Background(), query, args...).Scan(&n))
	return n
}

func TestProjectDelete_RefusesNonEmpty(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-nonempty")
	projectUUID := createDeleteTestProject(t, owner)

	tenantUUID, err := env.DB.GetTenantUUIDBySlug(ctx, tenantID)
	require.NoError(t, err)
	_, err = env.DB.Pool().Exec(ctx,
		`INSERT INTO vnets (id, tenant_id, tenant_uuid, project_id, project_uuid, name, region, address_space, status, provider_type)
		 VALUES ($1, $2, $3, 'p1', $4, 'web-vnet', 'lk', ARRAY['10.91.0.0/16'], 'ACTIVE', 'kubeovn')`,
		uuid.New(), tenantID, tenantUUID, projectUUID)
	require.NoError(t, err, "seed VNet")

	body, status, err := owner.DeleteProject(ctx, "p1")
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "non-empty project: %s", body)
	require.Contains(t, string(body), "VNet web-vnet", "409 must name what is left")

	p, _, status, err := owner.GetProject(ctx, "p1")
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, status)
	require.Equal(t, "ACTIVE", p.Status, "a refused delete must leave the project ACTIVE")
}

func TestProjectDelete_EmptyProject(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-empty")
	projectUUID := createDeleteTestProject(t, owner)

	_, err := env.DB.Pool().Exec(ctx,
		`INSERT INTO role_assignments (principal_type, principal_id, scope_type, scope_id, scope_uuid, role_definition, granted_by)
		 VALUES ('user', 'someone', 'project', 'p1', $1, 'viewer', 'test')`, projectUUID)
	require.NoError(t, err, "seed project role assignment")

	body, status, err := owner.DeleteProject(ctx, "p1")
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "empty project: %s", body)

	waitGone(t, owner, "/v1/tenants/"+tenantID+"/projects/p1")
	require.Zero(t, countRows(t, `SELECT count(*) FROM role_assignments WHERE scope_uuid = $1`, projectUUID),
		"project role assignments must go with the project")
	require.Zero(t, countRows(t, `SELECT count(*) FROM project_quotas WHERE project_uuid = $1`, projectUUID))
}

func TestProjectDelete_DeletingRefusesWrites(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-writes")
	projectUUID := createDeleteTestProject(t, owner)

	// Put the project in DELETING without starting the teardown.
	_, err := env.DB.Pool().Exec(ctx, `UPDATE projects SET status = 'DELETING' WHERE project_uuid = $1`, projectUUID)
	require.NoError(t, err)

	cpu := 6
	_, body, status, err := owner.PatchProject(ctx, "p1", PatchProjectRequest{CPUCores: &cpu})
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "write to a DELETING project: %s", body)
	require.Contains(t, string(body), "being deleted")

	p, _, status, err := owner.GetProject(ctx, "p1")
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, status, "reads still work while DELETING")
	require.Equal(t, "DELETING", p.Status)

	// A repeated delete is accepted and finishes the job.
	body, status, err = owner.DeleteProject(ctx, "p1")
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "repeat delete: %s", body)
	waitGone(t, owner, "/v1/tenants/"+tenantID+"/projects/p1")
}

func TestTenantDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-tenant")
	createDeleteTestProject(t, owner)
	admin := deleteTestAdmin(t, tenantID)
	adminPath := "/v1/admin/tenants/" + tenantID

	// Only a platform admin may delete a tenant.
	body, status, err := owner.do(ctx, http.MethodDelete, adminPath, nil)
	require.NoError(t, err)
	require.Equal(t, http.StatusForbidden, status, "owner deleting the tenant: %s", body)

	// A tenant with a project is refused, naming the project.
	body, status, err = admin.do(ctx, http.MethodDelete, adminPath, nil)
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "tenant with a project: %s", body)
	require.Contains(t, string(body), "project p1")

	// Empty it, then delete it.
	_, status, err = owner.DeleteProject(ctx, "p1")
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status)
	waitGone(t, owner, "/v1/tenants/"+tenantID+"/projects/p1")

	tenantUUID, err := env.DB.GetTenantUUIDBySlug(ctx, tenantID)
	require.NoError(t, err)
	body, status, err = admin.do(ctx, http.MethodDelete, adminPath, nil)
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "empty tenant: %s", body)

	waitGone(t, admin, "/v1/tenants/"+tenantID+"/cap-usage")
	require.Zero(t, countRows(t, `SELECT count(*) FROM tenants WHERE id = $1`, tenantID))
	require.Zero(t, countRows(t, `SELECT count(*) FROM role_assignments WHERE scope_uuid = $1`, tenantUUID),
		"tenant role assignments must go with the tenant")

	// Deleting a tenant that no longer exists is a 404.
	_, status, err = admin.do(ctx, http.MethodDelete, adminPath, nil)
	require.NoError(t, err)
	require.Equal(t, http.StatusNotFound, status)
}

func TestTenantDelete_DeletingRefusesWrites(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-twrites")

	_, err := env.DB.Pool().Exec(ctx, `UPDATE tenants SET status = 'DELETING' WHERE id = $1`, tenantID)
	require.NoError(t, err)

	_, body, status, err := owner.CreateProject(ctx, CreateProjectRequest{ID: "p2", Name: "P2"})
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "project create in a DELETING tenant: %s", body)
	require.True(t, strings.Contains(string(body), "being deleted"), "body: %s", body)
}

// TestProjectCreate_RefusesNamespaceCollision: tenant X project "b-c" and
// tenant "X-b" project "c" would share namespace dc-X-b-c, so one delete could
// remove the other's workloads. The second create is refused.
func TestProjectCreate_RefusesNamespaceCollision(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantA, ownerA := deleteTestTenant(t, "col")
	tenantB := tenantA + "-b"
	mustGrantOwner(t, tenantB, tenantB)
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM projects WHERE tenant_id = $1`, tenantB)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM role_assignments WHERE scope_id = $1`, tenantB)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM tenants WHERE id = $1`, tenantB)
	})
	tokenB, err := env.JWT.MintToken(tenantB, tenantB+"-email")
	require.NoError(t, err)
	ownerB := NewAPIClientForTenant(env.BaseURL, tokenB, tenantB)

	_, body, status, err := ownerA.CreateProject(ctx, CreateProjectRequest{ID: "b-c", Name: "BC", CPUCores: 2, MemoryGB: 4, StorageGB: 50})
	require.NoError(t, err)
	require.Equal(t, http.StatusCreated, status, "first project: %s", body)

	_, body, status, err = ownerB.CreateProject(ctx, CreateProjectRequest{ID: "c", Name: "C", CPUCores: 2, MemoryGB: 4, StorageGB: 50})
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "colliding project: %s", body)
	require.Contains(t, string(body), "collides")
}

// TestTenantCreate_RefusesNamespaceCollision: project P of tenant "tenant" and
// tenant P would share namespace dc-tenant-P. Registering tenant P is refused.
// Not parallel: it uses the fixed slug "tenant".
func TestTenantCreate_RefusesNamespaceCollision(t *testing.T) {
	ctx := context.Background()
	const host = "tenant"
	mustGrantOwner(t, host, host)
	token, err := env.JWT.MintToken(host, host+"-email")
	require.NoError(t, err)
	owner := NewAPIClientForTenant(env.BaseURL, token, host)
	projectID := "p" + strings.ReplaceAll(uuid.NewString()[:8], "-", "")
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM projects WHERE tenant_id = $1 AND id = $2`, host, projectID)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM tenants WHERE id = $1`, projectID)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM role_assignments WHERE scope_id = $1`, host)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM tenants WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM projects WHERE tenant_id = $1)`, host)
	})

	_, body, status, err := owner.CreateProject(ctx, CreateProjectRequest{ID: projectID, Name: "P", CPUCores: 2, MemoryGB: 4, StorageGB: 50})
	require.NoError(t, err)
	require.Equal(t, http.StatusCreated, status, "project: %s", body)

	admin := deleteTestAdmin(t, projectID)
	body, status, err = admin.do(ctx, http.MethodPost, "/v1/admin/tenants", map[string]string{"id": projectID})
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "colliding tenant: %s", body)
	require.Contains(t, string(body), "collides")
}

// TestProjectDelete_LateInsertRefused: a row added to a project after it was
// marked DELETING is refused by the database, even when the request got past
// the middleware before the delete was accepted.
func TestProjectDelete_LateInsertRefused(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-late")
	projectUUID := createDeleteTestProject(t, owner)
	tenantUUID, err := env.DB.GetTenantUUIDBySlug(ctx, tenantID)
	require.NoError(t, err)

	_, err = env.DB.Pool().Exec(ctx, `UPDATE projects SET status = 'DELETING' WHERE project_uuid = $1`, projectUUID)
	require.NoError(t, err)

	_, err = env.DB.Pool().Exec(ctx,
		`INSERT INTO vnets (id, tenant_id, tenant_uuid, project_id, project_uuid, name, region, address_space, status, provider_type)
		 VALUES ($1, $2, $3, 'p1', $4, 'late-vnet', 'lk', ARRAY['10.92.0.0/16'], 'ACTIVE', 'kubeovn')`,
		uuid.New(), tenantID, tenantUUID, projectUUID)
	require.Error(t, err, "insert into a DELETING project must fail")
	require.Contains(t, err.Error(), "being deleted")
}

// TestProjectCreate_TenantDeletingRefusedInDB: project create checks the tenant
// status under its tenant-row lock, not only in the middleware.
func TestProjectCreate_TenantDeletingRefusedInDB(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, _ := deleteTestTenant(t, "del-tlock")
	tenantUUID, err := env.DB.GetTenantUUIDBySlug(ctx, tenantID)
	require.NoError(t, err)
	_, err = env.DB.Pool().Exec(ctx, `UPDATE tenants SET status = 'DELETING' WHERE id = $1`, tenantID)
	require.NoError(t, err)

	_, _, _, err = env.DB.CreateProject(ctx,
		models.Project{ID: "p3", TenantID: tenantID, TenantUUID: tenantUUID, Name: "P3",
			CPUCores: 2, MemoryGB: 4, StorageGB: 50, CreatedBy: "test"},
		models.ProjectQuota{MaxVNets: 1, MaxClusters: 1, MaxVolumes: 1, MaxPublicIPs: 1})
	require.ErrorIs(t, err, db.ErrTenantDeleting)
}

// TestProjectCreate_ConcurrentCollision: two colliding creates in different
// tenants, racing, must not both succeed. Without the namespace-name lock both
// could pass the collision check before either commits.
func TestProjectCreate_ConcurrentCollision(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantA, ownerA := deleteTestTenant(t, "race")
	tenantB := tenantA + "-b"
	mustGrantOwner(t, tenantB, tenantB)
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM projects WHERE tenant_id = $1`, tenantB)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM role_assignments WHERE scope_id = $1`, tenantB)
		_, _ = env.DB.Pool().Exec(ctx, `DELETE FROM tenants WHERE id = $1`, tenantB)
	})
	tokenB, err := env.JWT.MintToken(tenantB, tenantB+"-email")
	require.NoError(t, err)
	ownerB := NewAPIClientForTenant(env.BaseURL, tokenB, tenantB)

	statuses := make(chan int, 2)
	create := func(c *APIClient, id string) {
		_, _, status, err := c.CreateProject(ctx, CreateProjectRequest{ID: id, Name: id, CPUCores: 2, MemoryGB: 4, StorageGB: 50})
		if err != nil {
			status = -1
		}
		statuses <- status
	}
	go create(ownerA, "b-c") // dc-<A>-b-c
	go create(ownerB, "c")   // dc-<A>-b-c
	got := []int{<-statuses, <-statuses}
	require.ElementsMatch(t, []int{http.StatusCreated, http.StatusConflict}, got,
		"exactly one of two colliding creates may succeed")
}

// TestProjectDelete_TriggerWaitsForDelete: an insert that starts while the
// delete transaction holds the project row waits for it, then fails once the
// project is DELETING.
func TestProjectDelete_TriggerWaitsForDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-lock")
	projectUUID := createDeleteTestProject(t, owner)
	tenantUUID, err := env.DB.GetTenantUUIDBySlug(ctx, tenantID)
	require.NoError(t, err)

	// What MarkProjectDeleting does: lock the row, then flip the status.
	tx, err := env.DB.Pool().Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx) //nolint:errcheck
	_, err = tx.Exec(ctx, `SELECT 1 FROM projects WHERE project_uuid = $1 FOR UPDATE`, projectUUID)
	require.NoError(t, err)
	_, err = tx.Exec(ctx, `UPDATE projects SET status = 'DELETING' WHERE project_uuid = $1`, projectUUID)
	require.NoError(t, err)

	insertErr := make(chan error, 1)
	go func() {
		_, err := env.DB.Pool().Exec(ctx,
			`INSERT INTO vnets (id, tenant_id, tenant_uuid, project_id, project_uuid, name, region, address_space, status, provider_type)
			 VALUES ($1, $2, $3, 'p1', $4, 'racing-vnet', 'lk', ARRAY['10.93.0.0/16'], 'ACTIVE', 'kubeovn')`,
			uuid.New(), tenantID, tenantUUID, projectUUID)
		insertErr <- err
	}()

	// Prove the insert is actually waiting on the delete's lock before
	// committing, rather than just not having started yet.
	deadline := time.Now().Add(10 * time.Second)
	for {
		select {
		case err := <-insertErr:
			t.Fatalf("insert finished (err=%v) while the delete still held the project row; it must wait", err)
		default:
		}
		if countRows(t, `SELECT count(*) FROM pg_stat_activity
			WHERE cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE '%racing-vnet%'`) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the insert never showed up as blocked on the delete")
		}
		time.Sleep(50 * time.Millisecond)
	}
	require.NoError(t, tx.Commit(ctx))
	select {
	case err := <-insertErr:
		require.Error(t, err, "the waiting insert must fail once the project is DELETING")
		require.Contains(t, err.Error(), "being deleted")
	case <-time.After(10 * time.Second):
		t.Fatal("insert still blocked 10s after the delete committed")
	}
}

// TestTenantCreate_ReservedID: "tenant" can't be registered, since its
// projects would share namespace names with other tenants.
func TestTenantCreate_ReservedID(t *testing.T) {
	t.Parallel()
	admin := deleteTestAdmin(t, "tenant")
	body, status, err := admin.do(context.Background(), http.MethodPost, "/v1/admin/tenants", map[string]string{"id": "tenant"})
	require.NoError(t, err)
	require.Equal(t, http.StatusBadRequest, status, "reserved id: %s", body)
	require.Contains(t, string(body), "reserved")
}

// TestTenantCreate_DuplicateSaysAlreadyExists: the collision check must not
// count a tenant as colliding with itself.
func TestTenantCreate_DuplicateSaysAlreadyExists(t *testing.T) {
	t.Parallel()
	tenantID, _ := deleteTestTenant(t, "dup")
	admin := deleteTestAdmin(t, tenantID)
	body, status, err := admin.do(context.Background(), http.MethodPost, "/v1/admin/tenants", map[string]string{"id": tenantID})
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "duplicate tenant: %s", body)
	require.Contains(t, string(body), "already exists")
}

// TestProjectDelete_WaitsForProvisioning: background namespace provisioning
// holds a share lock on the ACTIVE project row. A delete must wait for it, and
// provisioning that starts after the delete must not run, so no provisioning
// step ever acts for a deleted or replaced project.
func TestProjectDelete_WaitsForProvisioning(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tenantID, owner := deleteTestTenant(t, "del-prov")
	projectUUID := createDeleteTestProject(t, owner)

	inFn, release := make(chan struct{}), make(chan struct{})
	provisioned := make(chan error, 1)
	go func() {
		_, err := env.DB.WithActiveProject(ctx, projectUUID, func(context.Context) error {
			close(inFn)
			<-release
			return nil
		})
		provisioned <- err
	}()
	<-inFn

	marked := make(chan error, 1)
	go func() {
		_, err := env.DB.MarkProjectDeleting(ctx, tenantID, "p1")
		marked <- err
	}()
	// Prove the delete is blocked on the provisioning lock.
	deadline := time.Now().Add(10 * time.Second)
	for countRows(t, `SELECT count(*) FROM pg_stat_activity
		WHERE cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE '%FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE%'`) == 0 {
		select {
		case err := <-marked:
			t.Fatalf("delete finished (err=%v) while provisioning held the project", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("the delete never showed up as blocked on provisioning")
		}
		time.Sleep(50 * time.Millisecond)
	}

	close(release)
	require.NoError(t, <-provisioned)
	require.NoError(t, <-marked, "the delete proceeds once provisioning is done")

	ran, err := env.DB.WithActiveProject(ctx, projectUUID, func(context.Context) error {
		t.Error("provisioning ran for a project that is being deleted")
		return nil
	})
	require.NoError(t, err)
	require.False(t, ran)
}
