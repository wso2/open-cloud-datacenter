import {
  Box,
  Button,
  ListingTable,
  MenuItem,
  PageContent,
  PageTitle,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { Plus, RefreshCw, Server } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import SecretRevealBanner, { type Secret } from '../components/SecretRevealBanner';
import StatusPill from '../components/StatusPill';
import VmCreateDrawer, { type VmCreateResult } from '../components/VmCreateDrawer';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface VirtualMachine {
  id: string;
  name: string;
  size?: string;
  status: string;
  ip_address?: string;
  message?: string;
  created_at: string;
}

export default function VmsListPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['compute/virtualMachines/write'], projectId);
  const canWrite = can('compute/virtualMachines/write');
  const confirmDialog = useConfirmDialog();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [createdSecrets, setCreatedSecrets] = useState<{
    title: string;
    secrets: Secret[];
  } | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/virtual-machines/{id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, id } },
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
      toast.success('Delete requested — VM will transition to DELETING');
      queryClient.invalidateQueries({ queryKey: ['vms', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (vm: VirtualMachine) => {
    const ok = await confirmDialog({
      title: `Delete VM "${vm.name}"?`,
      body: 'The VM will be stopped and all allocated resources released. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(vm.id);
  };

  const onCreated = (r: VmCreateResult) => {
    setCreatedSecrets({
      title: `Connection details for ${r.vmName}`,
      secrets: [
        {
          label: 'SSH private key',
          value: r.privateKey,
          filename: `${r.vmName}.pem`,
          multiline: true,
        },
        {
          label: 'Console password',
          value: r.consolePassword,
        },
      ],
    });
  };

  const vmsQuery = useQuery({
    queryKey: ['vms', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/virtual-machines', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as VirtualMachine[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as VirtualMachine[] | undefined;
      const hasTransitioning = data?.some(
        (v) => v.status === 'PENDING' || v.status === 'DELETING'
      );
      return hasTransitioning ? 5_000 : false;
    },
  });

  const vms = vmsQuery.data ?? [];
  const count = vms.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create VMs">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setDrawerOpen(true)}
        disabled={!canWrite}
      >
        Create virtual machine
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Virtual machines</PageTitle.Header>
        <PageTitle.SubHeader>
          {vmsQuery.isLoading
            ? 'Loading…'
            : `${count} machine${count === 1 ? '' : 's'} in this project`}
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => vmsQuery.refetch()}
            disabled={vmsQuery.isFetching}
          >
            Refresh
          </Button>
          {createButton}
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {createdSecrets && (
          <SecretRevealBanner
            title={createdSecrets.title}
            description="These are shown only once and cannot be recovered. Save them now."
            secrets={createdSecrets.secrets}
            onDismiss={() => setCreatedSecrets(null)}
            onCopy={(label) => toast.success(`${label} copied`)}
          />
        )}

        {vmsQuery.isLoading && <LoadingState label="Loading virtual machines…" />}

        {vmsQuery.isError && !vmsQuery.isLoading && (
          <ErrorState message={listErrorMessage(vmsQuery.error, 'virtual machines')} />
        )}

        {!vmsQuery.isLoading && !vmsQuery.isError && count === 0 && (
          <EmptyState
            icon={<Server />}
            title="No virtual machines in this project yet"
            description="Create a VM by picking a size, an image, and the subnet it should join."
            action={createButton}
          />
        )}

        {!vmsQuery.isLoading && !vmsQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Virtual machines">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>Size</ListingTable.Cell>
                  <ListingTable.Cell>IP address</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {vms.map((vm) => (
                  <ListingTable.Row
                    key={vm.id}
                    variant="card"
                    hover
                    sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/tenants/${tenantId}/projects/${projectId}/vms/${vm.id}`)}
                  >
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <Server size={20} />
                          </Box>
                        }
                        primary={vm.name}
                        secondary={vm.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={vm.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>{vm.size ?? '—'}</ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                        {vm.ip_address ?? '—'}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(vm.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${vm.name}`}>
                        <MenuItem
                          onClick={() => void onDelete(vm)}
                          disabled={!canWrite || deleteMutation.isPending || vm.status === 'DELETING'}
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

      <VmCreateDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onCreated={onCreated} />
    </PageContent>
  );
}
