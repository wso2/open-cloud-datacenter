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
import { Plus, RefreshCw, ShieldUser } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import BastionCreateDrawer, { type BastionCreateResult } from '../components/BastionCreateDrawer';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import SecretRevealBanner, { type Secret } from '../components/SecretRevealBanner';
import StatusPill from '../components/StatusPill';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface Bastion {
  id: string;
  name: string;
  status: string;
  vnet_id?: string;
  subnet_id?: string;
  mgmt_ip?: string;
  internal_ip?: string;
  description?: string;
  message?: string;
  created_at: string;
}

export default function BastionsListPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['compute/bastions/write'], projectId);
  const canWrite = can('compute/bastions/write');
  const confirmDialog = useConfirmDialog();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [createdSecrets, setCreatedSecrets] = useState<{
    title: string;
    secrets: Secret[];
  } | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/bastions/{id}', {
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
      toast.success('Delete requested — bastion will transition to DELETING');
      queryClient.invalidateQueries({ queryKey: ['bastions', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (b: Bastion) => {
    const ok = await confirmDialog({
      title: `Delete bastion "${b.name}"?`,
      body: 'The bastion VM will be terminated. Any active SSH tunnels through it will be dropped. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(b.id);
  };

  const onCreated = (r: BastionCreateResult) => {
    setCreatedSecrets({
      title: `Connection details for ${r.name}`,
      secrets: [
        {
          label: 'SSH private key',
          value: r.privateKey,
          filename: `${r.name}.pem`,
          multiline: true,
        },
        {
          label: 'Console password',
          value: r.consolePassword,
        },
      ],
    });
  };

  const bastionsQuery = useQuery({
    queryKey: ['bastions', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/bastions', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Bastion[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as Bastion[] | undefined;
      const hasTransitioning = data?.some(
        (b) => b.status === 'PENDING' || b.status === 'DELETING' || !b.mgmt_ip
      );
      return hasTransitioning ? 5_000 : false;
    },
  });

  const items = bastionsQuery.data ?? [];
  const count = items.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create bastions">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setDrawerOpen(true)}
        disabled={!canWrite}
      >
        Create bastion
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Bastions</PageTitle.Header>
        <PageTitle.SubHeader>
          {bastionsQuery.isLoading
            ? 'Loading…'
            : `${count} bastion${count === 1 ? '' : 's'} in this project`}
        </PageTitle.SubHeader>
        <PageTitle.SubHeader>
          A bastion is a small SSH jump-host VM that gives you a reachable entry point into
          a VPC. SSH to the bastion, then ProxyJump to VMs on the private subnet.
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => bastionsQuery.refetch()}
            disabled={bastionsQuery.isFetching}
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

        {bastionsQuery.isLoading && <LoadingState label="Loading bastions…" />}

        {bastionsQuery.isError && !bastionsQuery.isLoading && (
          <ErrorState message={listErrorMessage(bastionsQuery.error, 'bastions')} />
        )}

        {!bastionsQuery.isLoading && !bastionsQuery.isError && count === 0 && (
          <EmptyState
            icon={<ShieldUser />}
            title="No bastions in this project yet"
            description="A bastion is a small jump-host VM with a reachable IP. SSH to the bastion, then ProxyJump to VMs on the private subnet."
            action={createButton}
          />
        )}

        {!bastionsQuery.isLoading && !bastionsQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Bastions">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>SSH endpoint</ListingTable.Cell>
                  <ListingTable.Cell>Private IP</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {items.map((b) => (
                  <ListingTable.Row
                    key={b.id}
                    variant="card"
                    hover
                    sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/tenants/${tenantId}/projects/${projectId}/bastions/${b.id}`)}
                  >
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <ShieldUser size={20} />
                          </Box>
                        }
                        primary={b.name}
                        secondary={b.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={b.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                        {b.mgmt_ip ?? '—'}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                        {b.internal_ip ?? '—'}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(b.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${b.name}`}>
                        <MenuItem
                          onClick={() => void onDelete(b)}
                          disabled={!canWrite || deleteMutation.isPending || b.status === 'DELETING'}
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

      <BastionCreateDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onCreated={onCreated} />
    </PageContent>
  );
}
