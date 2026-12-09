import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  ListingTable,
  MenuItem,
  PageContent,
  PageTitle,
  Stack,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Plus, RefreshCw, ShieldCheck } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import StatusPill from '../components/StatusPill';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface NSG {
  id: string;
  name: string;
  description?: string;
  rules: unknown[];
  attachments: unknown[];
  status: string;
  created_at: string;
}

export default function NSGsListPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['network/nsgs/write'], projectId);
  const canWrite = can('network/nsgs/write');
  const confirmDialog = useConfirmDialog();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const nsgsQuery = useQuery({
    queryKey: ['nsgs', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as NSG[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as NSG[] | undefined;
      return data?.some((n) => n.status === 'PENDING' || n.status === 'DELETING') ? 5_000 : false;
    },
  });

  const nameValid = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name);

  const createMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { name, rules: [] };
      if (description.trim()) body.description = description.trim();
      const { data, error } = await api.POST('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
        body: body as never,
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as { id: string };
    },
    onSuccess: (resp) => {
      toast.success('Security group created');
      queryClient.invalidateQueries({ queryKey: ['nsgs', tenantId, projectId] });
      setCreateOpen(false);
      setName('');
      setDescription('');
      if (resp?.id) navigate(`/tenants/${tenantId}/projects/${projectId}/nsgs/${resp.id}`);
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups/{sg_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, sg_id: id } },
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
      toast.success('Delete requested');
      queryClient.invalidateQueries({ queryKey: ['nsgs', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (n: NSG) => {
    const ok = await confirmDialog({
      title: `Delete security group "${n.name}"?`,
      body: 'All subnet attachments will be removed and the inbound/outbound rules discarded. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(n.id);
  };

  const nsgs = nsgsQuery.data ?? [];
  const count = nsgs.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create security groups">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setCreateOpen(true)}
        disabled={!canWrite}
      >
        Create security group
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Security groups</PageTitle.Header>
        <PageTitle.SubHeader>
          {nsgsQuery.isLoading
            ? 'Loading…'
            : `${count} security group${count === 1 ? '' : 's'} in this project`}
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => nsgsQuery.refetch()}
            disabled={nsgsQuery.isFetching}
          >
            Refresh
          </Button>
          {createButton}
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {nsgsQuery.isLoading && <LoadingState label="Loading security groups…" />}

        {nsgsQuery.isError && !nsgsQuery.isLoading && (
          <ErrorState message={listErrorMessage(nsgsQuery.error, 'security groups')} />
        )}

        {!nsgsQuery.isLoading && !nsgsQuery.isError && count === 0 && (
          <EmptyState
            icon={<ShieldCheck />}
            title="No security groups in this project yet"
            description="A security group holds inbound and outbound firewall rules. Create one, define rules, then attach it to a subnet."
            action={createButton}
          />
        )}

        {!nsgsQuery.isLoading && !nsgsQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Security groups">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>Rules</ListingTable.Cell>
                  <ListingTable.Cell>Attachments</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {nsgs.map((n) => (
                  <ListingTable.Row
                    key={n.id}
                    variant="card"
                    hover
                    sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/tenants/${tenantId}/projects/${projectId}/nsgs/${n.id}`)}
                  >
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <ShieldCheck size={20} />
                          </Box>
                        }
                        primary={n.name}
                        secondary={n.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={n.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>{n.rules?.length ?? 0}</ListingTable.Cell>
                    <ListingTable.Cell>{n.attachments?.length ?? 0}</ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(n.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${n.name}`}>
                        <MenuItem
                          onClick={() => void onDelete(n)}
                          disabled={!canWrite || deleteMutation.isPending || n.status === 'DELETING'}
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

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Create security group</DialogTitle>
        <DialogContent>
          <Stack spacing={3}>
            <TextField
              label="Name"
              labelPlacement="top"
              required
              fullWidth
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              placeholder="e.g. web-sg"
              error={Boolean(name) && !nameValid}
              helperText={
                name && !nameValid
                  ? 'Must start with a letter; only lowercase letters, numbers, hyphens.'
                  : 'Lowercase letters, numbers, hyphens. Unique within the tenant.'
              }
            />
            <TextField
              label="Description"
              labelPlacement="top"
              fullWidth
              multiline
              minRows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Allow HTTPS in, deny everything else"
              helperText="Optional, max 256 chars."
            />
            <Typography variant="body2" color="text.secondary">
              Rules and subnet attachments are added from the security group&apos;s detail page.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setCreateOpen(false)} disabled={createMutation.isPending}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => createMutation.mutate()}
            disabled={!nameValid || createMutation.isPending}
          >
            {createMutation.isPending ? 'Creating…' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>
    </PageContent>
  );
}
