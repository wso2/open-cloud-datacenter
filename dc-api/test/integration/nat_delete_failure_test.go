//go:build integration

package integration

// A subnet or VNet delete must not report success while the VNet's NAT
// gateway is still there: a leaked gateway keeps an external IP. These tests
// run the real handlers against the suite's database with a stub NAT
// provisioner, so they need no cluster.

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rs/zerolog"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/wso2/dc-api/internal/api"
	"github.com/wso2/dc-api/internal/api/middleware"
	"github.com/wso2/dc-api/internal/providers"
)

// stubNAT is a VPCNATProvisioner whose DeleteVpcNAT returns deleteErr.
type stubNAT struct{ deleteErr error }

func (stubNAT) EnsureVpcNAT(context.Context, string, string, string, net.IP) (net.IP, error) {
	return nil, errNop
}
func (s stubNAT) DeleteVpcNAT(context.Context, string) error                    { return s.deleteErr }
func (stubNAT) IsVpcNATPresent(context.Context, string) (bool, error)           { return false, nil }
func (stubNAT) WaitVpcNATPodsGone(context.Context, string, time.Duration) error { return nil }

var _ providers.VPCNATProvisioner = stubNAT{}

// recordingNetwork records which backend objects the handlers delete.
type recordingNetwork struct {
	nopNetwork
	mu      sync.Mutex
	deleted []string
}

func (n *recordingNetwork) DeleteSubnet(_ context.Context, uid string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.deleted = append(n.deleted, uid)
	return nil
}

func (n *recordingNetwork) DeleteVNet(_ context.Context, uid string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.deleted = append(n.deleted, uid)
	return nil
}

func (n *recordingNetwork) deletedUIDs() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]string(nil), n.deleted...)
}

// natTestServer serves the API from the suite's database with the given NAT
// and network providers, and returns its URL.
func natTestServer(t *testing.T, nat providers.VPCNATProvisioner, network providers.NetworkProvider) string {
	t.Helper()
	testAuth, err := middleware.NewTestModeAuth(env.JWT.PublicKeyJWKS(), middleware.AuthConfig{AdminGroup: "dc-admin"})
	require.NoError(t, err)
	logger := zerolog.New(zerolog.ConsoleWriter{Out: os.Stderr, NoColor: true}).With().Timestamp().Logger()
	router := api.NewRouter(api.RouterDeps{
		Repo:            env.DB,
		ComputeProvider: &nopComputeProvider{},
		ClusterProvider: &nopClusterProvider{},
		NetworkProvider: network,
		NATProvisioner:  nat,
		AuthMiddleware:  middleware.NewCompositeAuth(middleware.NewServiceAccountAuth(env.DB, logger), testAuth),
		LocalRegion:     "lk",
		Log:             logger,
	})
	srv := httptest.NewServer(router)
	t.Cleanup(srv.Close)
	return srv.URL
}

// seedVNet inserts an ACTIVE VNet in project p1, with one ACTIVE subnet if
// withSubnet, and returns their IDs and backend names.
func seedVNet(t *testing.T, tenantID string, projectUUID uuid.UUID, withSubnet bool) (vnetID, subnetID uuid.UUID, vpc, subnetUID string) {
	t.Helper()
	ctx := context.Background()
	vpc, subnetUID = "vnet-"+tenantID+"-p1-v1", "subnet-"+tenantID+"-p1-v1-app"
	require.NoError(t, env.DB.Pool().QueryRow(ctx, `
		INSERT INTO vnets (tenant_id, tenant_uuid, project_id, project_uuid, name, region, address_space, status, backend_uid)
		SELECT id, tenant_uuid, 'p1', $2, 'v1', 'lk', ARRAY['10.20.0.0/16'], 'ACTIVE', $3 FROM tenants WHERE id = $1
		RETURNING id`, tenantID, projectUUID, vpc).Scan(&vnetID))
	if withSubnet {
		require.NoError(t, env.DB.Pool().QueryRow(ctx, `
			INSERT INTO subnets (vnet_id, tenant_id, tenant_uuid, project_id, project_uuid, name, cidr, status, backend_uid)
			SELECT $2, id, tenant_uuid, 'p1', $3, 'app', '10.20.1.0/24', 'ACTIVE', $4 FROM tenants WHERE id = $1
			RETURNING id`, tenantID, vnetID, projectUUID, subnetUID).Scan(&subnetID))
	}
	return vnetID, subnetID, vpc, subnetUID
}

// waitStatus polls query (one id argument) until it returns want, or "gone"
// once the row no longer exists.
func waitStatus(t *testing.T, query string, id uuid.UUID, want string) (string, string) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		var status, message string
		err := env.DB.Pool().QueryRow(context.Background(), query, id).Scan(&status, &message)
		if errors.Is(err, pgx.ErrNoRows) {
			status = "gone"
		} else {
			require.NoError(t, err)
		}
		if status == want || time.Now().After(deadline) {
			return status, message
		}
		time.Sleep(100 * time.Millisecond)
	}
}

const (
	subnetStatusQuery = `SELECT status::text, COALESCE(message, '') FROM subnets WHERE id = $1`
	vnetStatusQuery   = `SELECT status::text, COALESCE(message, '') FROM vnets WHERE id = $1`
)

var errNATStuck = errors.New(`delete vpc nat: IptablesSnatRule "snat-x": still present after 1m0s`)

func TestNATDelete_LastSubnetFailsWhileNATStays(t *testing.T) {
	tenantID, owner := deleteTestTenant(t, "natsub")
	projectUUID := createDeleteTestProject(t, owner)
	vnetID, subnetID, _, _ := seedVNet(t, tenantID, projectUUID, true)
	network := &recordingNetwork{}
	client := NewAPIClientForProject(natTestServer(t, stubNAT{deleteErr: errNATStuck}, network), owner.token, tenantID, "p1")

	body, status, err := client.DeleteSubnet(context.Background(), vnetID.String(), subnetID.String())
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "%s", body)

	got, msg := waitStatus(t, subnetStatusQuery, subnetID, "FAILED")
	assert.Equal(t, "FAILED", got)
	assert.Contains(t, msg, "NAT gateway")
	assert.Empty(t, network.deletedUIDs(), "the subnet must not be deleted under a NAT gateway")
}

func TestNATDelete_LastSubnetDeletedOnceNATIsGone(t *testing.T) {
	tenantID, owner := deleteTestTenant(t, "natsubok")
	projectUUID := createDeleteTestProject(t, owner)
	vnetID, subnetID, _, subnetUID := seedVNet(t, tenantID, projectUUID, true)
	network := &recordingNetwork{}
	client := NewAPIClientForProject(natTestServer(t, stubNAT{}, network), owner.token, tenantID, "p1")

	body, status, err := client.DeleteSubnet(context.Background(), vnetID.String(), subnetID.String())
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "%s", body)

	got, _ := waitStatus(t, subnetStatusQuery, subnetID, "gone")
	assert.Equal(t, "gone", got)
	assert.Equal(t, []string{subnetUID}, network.deletedUIDs())
}

func TestNATDelete_VNetFailsWhileNATStays(t *testing.T) {
	tenantID, owner := deleteTestTenant(t, "natvnet")
	projectUUID := createDeleteTestProject(t, owner)
	vnetID, _, _, _ := seedVNet(t, tenantID, projectUUID, false)
	network := &recordingNetwork{}
	client := NewAPIClientForProject(natTestServer(t, stubNAT{deleteErr: errNATStuck}, network), owner.token, tenantID, "p1")

	body, status, err := client.DeleteVNet(context.Background(), vnetID.String())
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "%s", body)

	got, msg := waitStatus(t, vnetStatusQuery, vnetID, "FAILED")
	assert.Equal(t, "FAILED", got)
	assert.Contains(t, msg, "NAT gateway")
	assert.Empty(t, network.deletedUIDs(), "the VPC must not be deleted while its NAT gateway stays")
}

// A subnet whose delete failed still exists on the cluster, so it blocks the
// VNet delete; one that failed before reaching the cluster does not.
func TestNATDelete_VNetRefusedWhileFailedSubnetRemains(t *testing.T) {
	tenantID, owner := deleteTestTenant(t, "natfailed")
	projectUUID := createDeleteTestProject(t, owner)
	vnetID, subnetID, _, _ := seedVNet(t, tenantID, projectUUID, true)
	_, err := env.DB.Pool().Exec(context.Background(),
		`UPDATE subnets SET status = 'FAILED', message = 'deletion failed' WHERE id = $1`, subnetID)
	require.NoError(t, err)
	network := &recordingNetwork{}
	client := NewAPIClientForProject(natTestServer(t, stubNAT{}, network), owner.token, tenantID, "p1")

	body, status, err := client.DeleteVNet(context.Background(), vnetID.String())
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, status, "%s", body)
	assert.Contains(t, string(body), subnetID.String())

	// Never reached the cluster: no backend_uid.
	_, err = env.DB.Pool().Exec(context.Background(),
		`UPDATE subnets SET backend_uid = NULL WHERE id = $1`, subnetID)
	require.NoError(t, err)
	body, status, err = client.DeleteVNet(context.Background(), vnetID.String())
	require.NoError(t, err)
	require.Equal(t, http.StatusAccepted, status, "%s", body)
	got, _ := waitStatus(t, vnetStatusQuery, vnetID, "gone")
	assert.Equal(t, "gone", got)
}
