import {
  Box,
  Button,
  Link,
  ListingTable,
  MenuItem,
  PageContent,
  PageTitle,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { Lock, Plus, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import KeyVaultCreateDrawer, { type KeyVaultCreated } from '../components/KeyVaultCreateDrawer';
import StatusPill from '../components/StatusPill';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface KeyVault {
  id: string;
  name: string;
  status: string;
  soft_delete_days: number;
  mount_path?: string;
  created_at: string;
}

export default function KeyVaultsListPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['keyvault/vaults/write'], projectId);
  const canWrite = can('keyvault/vaults/write');
  const navigate = useNavigate();
  const confirmDialog = useConfirmDialog();

  const [createOpen, setCreateOpen] = useState(false);

  const kvsQuery = useQuery({
    queryKey: ['keyvaults', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults',
        { params: { path: { tenant_id: tenantId!, project_id: projectId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as KeyVault[];
    },
    // Poll while any vault is PENDING / DELETING so the row flips without a manual refresh.
    refetchInterval: (query) => {
      const data = query.state.data as KeyVault[] | undefined;
      return data?.some((kv) => kv.status === 'PENDING' || kv.status === 'DELETING')
        ? 5000
        : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}',
        {
          params: {
            path: { tenant_id: tenantId!, project_id: projectId!, id },
          },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Key vault deletion started');
      queryClient.invalidateQueries({ queryKey: ['keyvaults', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (kv: KeyVault) => {
    const ok = await confirmDialog({
      title: `Delete key vault "${kv.name}"?`,
      body: "This permanently deletes the vault and every secret in it. Unlike a deleted secret, a deleted vault cannot be restored. Workloads using this vault's credentials lose access immediately.",
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: kv.name,
    });
    if (!ok) return;
    deleteMutation.mutate(kv.id);
  };

  const onCreated = (kv: KeyVaultCreated) => {
    toast.success(`Key vault "${kv.name}" created — provisioning in background…`);
    navigate(`${kv.id}`);
  };

  const kvs = kvsQuery.data ?? [];
  const count = kvs.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create key vaults">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setCreateOpen(true)}
        disabled={!canWrite}
      >
        Create key vault
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Key vaults</PageTitle.Header>
        <PageTitle.SubHeader>
          Per-project secret stores. Each vault is isolated with its own access credentials.
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => kvsQuery.refetch()}
            disabled={kvsQuery.isFetching}
          >
            Refresh
          </Button>
          {createButton}
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {kvsQuery.isLoading && <LoadingState label="Loading key vaults…" />}

        {kvsQuery.isError && !kvsQuery.isLoading && (
          <ErrorState message={listErrorMessage(kvsQuery.error, 'key vaults')} />
        )}

        {!kvsQuery.isLoading && !kvsQuery.isError && count === 0 && (
          <EmptyState
            icon={<Lock />}
            title="No key vaults in this project yet"
            description="A key vault stores per-project secrets (DB passwords, API keys, certificates). Workloads read them at runtime using the vault's credentials."
            action={createButton}
          />
        )}

        {!kvsQuery.isLoading && !kvsQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Key vaults">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>Soft-delete</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {kvs.map((kv) => (
                  <ListingTable.Row key={kv.id} variant="card">
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <Lock size={20} />
                          </Box>
                        }
                        primary={
                          <Link component={RouterLink} to={`${kv.id}`} underline="hover" sx={{ fontWeight: 600 }}>
                            {kv.name}
                          </Link>
                        }
                        secondary={kv.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={kv.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {kv.soft_delete_days} days
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(kv.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${kv.name}`}>
                        <MenuItem onClick={() => navigate(`${kv.id}`)}>Open</MenuItem>
                        <MenuItem
                          onClick={() => void onDelete(kv)}
                          disabled={!canWrite || deleteMutation.isPending || kv.status === 'DELETING'}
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

      <KeyVaultCreateDrawer open={createOpen} onClose={() => setCreateOpen(false)} onCreated={onCreated} />
    </PageContent>
  );
}
