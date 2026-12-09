import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  CodeBlock,
  PageContent,
  PageTitle,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@wso2/oxygen-ui';
import { Copy, Download, RefreshCw, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import NodePoolsTab from '../components/NodePoolsTab';
import StatusPill from '../components/StatusPill';
import { LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import { useToast } from '../components/toast/useToast';
import { useCopyToClipboard } from '../components/toast/useCopyToClipboard';
import { fmtDate } from '../lib/date';
import { detailErrorMessage } from '../lib/apiError';
import MembersPage from './MembersPage';

// A muted note for states that are not errors, e.g. "available once Active".
const noteSx = {
  p: 2,
  bgcolor: 'action.hover',
  color: 'text.secondary',
  typography: 'body2',
  border: '1px dashed',
  borderColor: 'divider',
  borderRadius: 1,
} as const;

interface NodePool {
  name: string;
  role: 'system' | 'worker';
  size: string;
  count: number;
  disk_gb?: number;
  status: string;
}

interface Cluster {
  id: string;
  name: string;
  status: string;
  tenant_id: string;
  provider_type: string;
  message?: string;
  created_at: string;
  system_pool: NodePool;
  worker_pool_count: number;
  total_node_count: number;
}

function PoolStat({ label, value }: { label: string; value: string | number }) {
  return (
    <Stack spacing={0.5}>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ textTransform: 'uppercase', letterSpacing: '0.05em' }}
      >
        {label}
      </Typography>
      <Typography variant="body1" sx={{ fontWeight: 600 }}>
        {value}
      </Typography>
    </Stack>
  );
}

export default function ClusterDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, clusterId } = useParams<{ tenantId: string; clusterId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const [tab, setTab] = useState<'overview' | 'node-pools' | 'kubeconfig' | 'activity' | 'access'>(
    'overview',
  );
  const listPath = `/tenants/${tenantId}/projects/${projectId}/clusters`;

  const clusterQuery = useQuery({
    queryKey: ['cluster', tenantId, projectId, clusterId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(clusterId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: clusterId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as Cluster;
    },
    refetchInterval: (q) => {
      const d = q.state.data as Cluster | undefined;
      return d?.status === 'PENDING' || d?.status === 'DELETING' ? 5_000 : false;
    },
  });

  const kubeconfigQuery = useQuery({
    queryKey: ['cluster-kubeconfig', tenantId, projectId, clusterId],
    enabled:
      Boolean(tenantId) &&
      Boolean(projectId) &&
      Boolean(clusterId) &&
      tab === 'kubeconfig' &&
      clusterQuery.data?.status === 'ACTIVE',
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}/kubeconfig',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id: clusterId! } },
          parseAs: 'text',
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as string;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: clusterId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete requested');
      queryClient.invalidateQueries({ queryKey: ['clusters', tenantId, projectId] });
      navigate(listPath);
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete cluster "${clusterQuery.data?.name}"?`,
      body: 'All node pools and worker nodes will be deprovisioned. Kubeconfigs for this cluster will stop working immediately. This cannot be undone.',
      confirmLabel: 'Delete cluster',
      destructive: true,
      typeToConfirm: clusterQuery.data?.name,
    });
    if (!ok) return;
    deleteMutation.mutate();
  };

  const copy = useCopyToClipboard();
  const onCopy = (text: string) => void copy(text);

  const onDownloadKubeconfig = () => {
    if (!kubeconfigQuery.data) return;
    const blob = new Blob([kubeconfigQuery.data], { type: 'text/yaml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${clusterQuery.data?.name ?? 'cluster'}.kubeconfig`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const backButton = (
    <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to clusters</PageTitle.BackButton>
  );

  if (!clusterId) {
    return (
      <PageContent>
        <Typography variant="body1">No cluster ID in URL</Typography>
      </PageContent>
    );
  }

  if (clusterQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading cluster…" />
      </PageContent>
    );
  }

  if (clusterQuery.isError || !clusterQuery.data) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>Cluster</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>Cluster not found</AlertTitle>
          {detailErrorMessage(clusterQuery.error, 'cluster')}
        </Alert>
      </PageContent>
    );
  }

  const cluster = clusterQuery.data;
  const sysPool = cluster.system_pool;
  const sysPoolSummary = sysPool
    ? `${sysPool.count} × ${sysPool.size}`
    : '—';
  const isDeleting = cluster.status === 'DELETING';

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{cluster.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <Stack component="span" direction="row" spacing={1.5} sx={{ alignItems: 'center', display: 'inline-flex' }}>
            <StatusPill status={cluster.status} />
            <span>
              <Box component="span" sx={{ fontFamily: 'monospace' }}>
                {cluster.id}
              </Box>
              {' · created '}
              {fmtDate(cluster.created_at)}
            </span>
          </Stack>
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          {/* The span lets the tooltip show while the button is disabled. */}
          <Tooltip title="Refetch cluster">
            <span style={{ display: 'inline-flex' }}>
              <Button
                variant="outlined"
                startIcon={<RefreshCw size={18} />}
                onClick={() => clusterQuery.refetch()}
                disabled={clusterQuery.isFetching}
              >
                Refresh
              </Button>
            </span>
          </Tooltip>
          <Button
            variant="outlined"
            color="error"
            startIcon={<Trash2 size={18} />}
            onClick={onDelete}
            disabled={deleteMutation.isPending || isDeleting}
          >
            {isDeleting ? 'Deleting…' : 'Delete'}
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3}>
        <Tabs value={tab} onChange={(_e, value: typeof tab) => setTab(value)} variant="scrollable">
          <Tab value="overview" label="Overview" />
          <Tab value="node-pools" label="Node pools" />
          <Tab value="kubeconfig" label="Kubeconfig" />
          <Tab value="activity" label="Activity" />
          <Tab value="access" label="Access control" />
        </Tabs>

        {tab === 'overview' && (
          <>
            <PropertyGrid
              items={[
                { label: 'Resource ID', value: cluster.id, mono: true },
                { label: 'Tenant', value: cluster.tenant_id },
                { label: 'Status', value: <StatusPill status={cluster.status} /> },
                { label: 'System pool', value: sysPoolSummary },
                { label: 'Worker pools', value: cluster.worker_pool_count },
                { label: 'Total nodes', value: cluster.total_node_count },
                { label: 'Created', value: fmtDate(cluster.created_at) },
                cluster.message && { label: 'Message', value: cluster.message },
              ]}
            />

            {sysPool && (
              <Card>
                <CardContent>
                  <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 1.5 }}>
                    System pool
                  </Typography>
                  <Stack direction="row" spacing={3} useFlexGap sx={{ flexWrap: 'wrap' }}>
                    <PoolStat label="Size" value={sysPool.size} />
                    <PoolStat label="Nodes" value={sysPool.count} />
                    {sysPool.disk_gb && <PoolStat label="Disk" value={`${sysPool.disk_gb} GB`} />}
                    <PoolStat label="Pool status" value={sysPool.status} />
                  </Stack>
                </CardContent>
              </Card>
            )}
          </>
        )}

        {tab === 'node-pools' && (
          <NodePoolsTab clusterId={clusterId} clusterStatus={cluster.status} />
        )}

        {tab === 'kubeconfig' && (
          <Card>
            <CardContent>
              <Stack
                direction="row"
                spacing={2}
                sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}
              >
                <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                  Kubeconfig
                </Typography>
                {kubeconfigQuery.data && (
                  <Stack direction="row" spacing={1}>
                    <Button
                      variant="contained"
                      startIcon={<Download size={18} />}
                      onClick={onDownloadKubeconfig}
                    >
                      Download
                    </Button>
                    <Button
                      variant="text"
                      startIcon={<Copy size={18} />}
                      onClick={() => onCopy(kubeconfigQuery.data!)}
                    >
                      Copy
                    </Button>
                  </Stack>
                )}
              </Stack>
              {cluster.status !== 'ACTIVE' ? (
                <Box sx={noteSx}>
                  Kubeconfig is downloadable once the cluster is Active. Currently {cluster.status}.
                </Box>
              ) : kubeconfigQuery.isLoading ? (
                <LoadingState label="Fetching kubeconfig…" />
              ) : kubeconfigQuery.isError ? (
                <Alert severity="error">
                  Failed to fetch kubeconfig: {(kubeconfigQuery.error as Error).message}
                </Alert>
              ) : (
                <>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                    Use this kubeconfig with kubectl to access the cluster.
                  </Typography>
                  {/* CodeBlock has no YAML grammar; 'markup' leaves the YAML
                      uncoloured. Long lines (certificate data) wrap, and the
                      block scrolls past 500px. */}
                  <Box
                    sx={{
                      '& pre': { maxHeight: 500, whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
                    }}
                  >
                    <CodeBlock language="markup" code={kubeconfigQuery.data ?? ''} />
                  </Box>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'activity' && (
          <Card>
            <CardContent>
              <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 1.5 }}>
                Audit timeline
              </Typography>
              <Typography variant="body1">
                Provisioning requested at <strong>{fmtDate(cluster.created_at)}</strong> · current
                status <StatusPill status={cluster.status} />
              </Typography>
              {cluster.message && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {cluster.message}
                </Typography>
              )}
              <Box sx={{ ...noteSx, mt: 2 }}>
                Full audit timeline arrives once dc-api exposes <code>GET /v1/audit-events</code>.
              </Box>
            </CardContent>
          </Card>
        )}

        {tab === 'access' && (
          <MembersPage
            resourceBase={`/v1/tenants/${tenantId}/projects/${projectId}/clusters/${clusterId}`}
            scopeLabel={cluster.name}
          />
        )}
      </Stack>
    </PageContent>
  );
}
