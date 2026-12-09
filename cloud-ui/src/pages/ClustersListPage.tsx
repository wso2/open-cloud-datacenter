import {
  Alert,
  Box,
  Button,
  ListingTable,
  MenuItem,
  PageContent,
  PageTitle,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { Container, Plus, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import ClusterCreateDrawer, {
  type ClusterCreateResult,
} from '../components/ClusterCreateDrawer';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import StatusPill from '../components/StatusPill';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface NodePool {
  name: string;
  role: 'system' | 'worker';
  size: string;
  count: number;
  status: string;
}

interface Cluster {
  id: string;
  name: string;
  status: string;
  message?: string;
  created_at: string;
  system_pool: NodePool;
  worker_pool_count: number;
  total_node_count: number;
}

/** Concise "3 × large" system pool summary for the list view. */
function systemPoolSummary(pool: NodePool | undefined): string {
  if (!pool) return '—';
  return `${pool.count} × ${pool.size}`;
}

/** "2 pools, 7 nodes" or "—" for worker pools. */
function workerSummary(workerPoolCount: number, totalNodeCount: number, sysCount: number): string {
  if (workerPoolCount === 0) return '—';
  const workerNodes = totalNodeCount - sysCount;
  return `${workerPoolCount} pool${workerPoolCount !== 1 ? 's' : ''}, ${workerNodes} node${workerNodes !== 1 ? 's' : ''}`;
}

export default function ClustersListPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['compute/clusters/write'], projectId);
  const canWrite = can('compute/clusters/write');
  const confirmDialog = useConfirmDialog();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [created, setCreated] = useState<ClusterCreateResult | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id } },
        },
      );
      if (error) {
        const msg =
          typeof error === 'string'
            ? error
            : typeof (error as { error?: unknown }).error === 'string'
              ? (error as { error: string }).error
              : JSON.stringify(error);
        throw new Error(msg);
      }
    },
    onSuccess: () => {
      toast.success('Delete requested — cluster will transition to DELETING');
      queryClient.invalidateQueries({ queryKey: ['clusters', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (c: Cluster) => {
    const ok = await confirmDialog({
      title: `Delete cluster "${c.name}"?`,
      body: 'All node pools and worker nodes will be deprovisioned. Kubeconfigs for this cluster will stop working immediately. This cannot be undone.',
      confirmLabel: 'Delete cluster',
      destructive: true,
      typeToConfirm: c.name,
    });
    if (!ok) return;
    deleteMutation.mutate(c.id);
  };

  const clustersQuery = useQuery({
    queryKey: ['clusters', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters',
        { params: { path: { tenant_id: tenantId!, project_id: projectId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Cluster[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as Cluster[] | undefined;
      const transitioning = data?.some(
        (c) => c.status === 'PENDING' || c.status === 'DELETING',
      );
      return transitioning ? 5_000 : false;
    },
  });

  const clusters = clustersQuery.data ?? [];
  const count = clusters.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create clusters">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setDrawerOpen(true)}
        disabled={!canWrite}
      >
        Create cluster
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Clusters</PageTitle.Header>
        <PageTitle.SubHeader>
          {clustersQuery.isLoading
            ? 'Loading…'
            : `${count} Kubernetes cluster${count === 1 ? '' : 's'} in this project`}
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => clustersQuery.refetch()}
            disabled={clustersQuery.isFetching}
          >
            Refresh
          </Button>
          {createButton}
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {created && (
          <Alert
            severity="info"
            action={
              <Stack direction="row" spacing={1}>
                <Button
                  color="inherit"
                  size="small"
                  onClick={() =>
                    navigate(
                      `/tenants/${tenantId}/projects/${projectId}/clusters/${created.clusterId}`,
                    )
                  }
                >
                  View cluster
                </Button>
                <Button color="inherit" size="small" onClick={() => setCreated(null)}>
                  Dismiss
                </Button>
              </Stack>
            }
          >
            Cluster <strong>{created.clusterName}</strong> is provisioning. Once it&apos;s Active,
            add worker pools and download the kubeconfig from the cluster&apos;s detail page.
          </Alert>
        )}

        {clustersQuery.isLoading && <LoadingState label="Loading clusters…" />}

        {clustersQuery.isError && !clustersQuery.isLoading && (
          <ErrorState message={listErrorMessage(clustersQuery.error, 'clusters')} />
        )}

        {!clustersQuery.isLoading && !clustersQuery.isError && count === 0 && (
          <EmptyState
            icon={<Container />}
            title={`No Kubernetes clusters in ${projectId ?? 'this project'} yet`}
            description="Provision a fully managed RKE2 cluster. Configure the system pool at creation time — worker pools can be added once the cluster is Active."
            action={createButton}
          />
        )}

        {!clustersQuery.isLoading && !clustersQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Clusters">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>System pool</ListingTable.Cell>
                  <ListingTable.Cell>Workers</ListingTable.Cell>
                  <ListingTable.Cell>Total nodes</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {clusters.map((c) => (
                  <ListingTable.Row
                    key={c.id}
                    variant="card"
                    hover
                    sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/tenants/${tenantId}/projects/${projectId}/clusters/${c.id}`)}
                  >
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <Container size={20} />
                          </Box>
                        }
                        primary={c.name}
                        secondary={c.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={c.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {systemPoolSummary(c.system_pool)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {workerSummary(c.worker_pool_count, c.total_node_count, c.system_pool?.count ?? 0)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {c.total_node_count}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(c.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${c.name}`}>
                        <MenuItem
                          onClick={() => void onDelete(c)}
                          disabled={!canWrite || deleteMutation.isPending || c.status === 'DELETING'}
                          sx={{ color: 'error.main' }}
                        >
                          Delete
                        </MenuItem>
                      </RowActions>
                    </ListingTable.Cell>
                  </ListingTable.Row>
                ))}
              </ListingTable.Body>
            </ListingTable>
          </ListingTable.Container>
        )}
      </Stack>

      <ClusterCreateDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onCreated={(r) => setCreated(r)} />
    </PageContent>
  );
}
