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
import { Network, Plus, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import StatusPill from '../components/StatusPill';
import VnetCreateDrawer, { type VnetCreateResult } from '../components/VnetCreateDrawer';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { fmtDate } from '../lib/date';

interface VNet {
  id: string;
  name: string;
  region: string;
  zone?: string;
  address_space: string[];
  description?: string;
  status: string;
  created_at: string;
}

export default function VNetsListPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['network/vnets/write'], projectId);
  const canWrite = can('network/vnets/write');
  const confirmDialog = useConfirmDialog();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [created, setCreated] = useState<VnetCreateResult | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: id } },
      });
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
      toast.success('Delete requested — VNet will transition to DELETING');
      queryClient.invalidateQueries({ queryKey: ['vnets', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (v: VNet) => {
    const ok = await confirmDialog({
      title: `Delete VNet "${v.name}"?`,
      body: 'All subnets, peerings, and associated route tables must be removed before this can complete. If any remain, the delete will be rejected.',
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: v.name,
    });
    if (!ok) return;
    deleteMutation.mutate(v.id);
  };

  const vnetsQuery = useQuery({
    queryKey: ['vnets', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as VNet[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as VNet[] | undefined;
      const transitioning = data?.some((v) => v.status === 'PENDING' || v.status === 'DELETING');
      return transitioning ? 5_000 : false;
    },
  });

  const vnets = vnetsQuery.data ?? [];
  const count = vnets.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create VNets">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setDrawerOpen(true)}
        disabled={!canWrite}
      >
        Create VNet
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Virtual networks</PageTitle.Header>
        <PageTitle.SubHeader>
          {vnetsQuery.isLoading
            ? 'Loading…'
            : `${count} VNet${count === 1 ? '' : 's'} in this project`}
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => vnetsQuery.refetch()}
            disabled={vnetsQuery.isFetching}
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
                  onClick={() => navigate(`/tenants/${tenantId}/projects/${projectId}/vnets/${created.vnetId}`)}
                >
                  View VNet
                </Button>
                <Button color="inherit" size="small" onClick={() => setCreated(null)}>
                  Dismiss
                </Button>
              </Stack>
            }
          >
            VNet <strong>{created.vnetName}</strong> is provisioning.
          </Alert>
        )}

        {vnetsQuery.isLoading && <LoadingState label="Loading VNets…" />}

        {vnetsQuery.isError && !vnetsQuery.isLoading && (
          <ErrorState message={`Failed to load VNets: ${(vnetsQuery.error as Error).message}`} />
        )}

        {!vnetsQuery.isLoading && !vnetsQuery.isError && count === 0 && (
          <EmptyState
            icon={<Network />}
            title="No virtual networks in this project yet"
            description="A virtual network is the isolated L3 boundary for your tenant. Create one first — subnets, bastions, and VMs attach to it."
            action={createButton}
          />
        )}

        {!vnetsQuery.isLoading && !vnetsQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="VNets">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>Address space</ListingTable.Cell>
                  <ListingTable.Cell>Region</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {vnets.map((v) => (
                  <ListingTable.Row
                    key={v.id}
                    variant="card"
                    hover
                    sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/tenants/${tenantId}/projects/${projectId}/vnets/${v.id}`)}
                  >
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <Network size={20} />
                          </Box>
                        }
                        primary={v.name}
                        secondary={v.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={v.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                        {v.address_space.join(', ')}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {v.zone ? `${v.region} · ${v.zone}` : v.region}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(v.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${v.name}`}>
                        <MenuItem
                          onClick={() => void onDelete(v)}
                          disabled={!canWrite || deleteMutation.isPending || v.status === 'DELETING'}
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

      <VnetCreateDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onCreated={(r) => setCreated(r)} />
    </PageContent>
  );
}
