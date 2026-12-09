import {
  Box,
  Button,
  Chip,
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
import { Box as BoxIcon, Plus, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import { SelectField } from '../components/form/SelectField';
import SecretRevealBanner, { type Secret } from '../components/SecretRevealBanner';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface ServiceAccount {
  id: string;
  name: string;
  role: string;
  description?: string;
  created_at: string;
  last_used?: string | null;
}

interface CreateSAResponse extends ServiceAccount {
  token: string;
}

type Role = 'owner' | 'member' | 'viewer';

const ROLE_OPTIONS: { value: Role; label: string }[] = [
  { value: 'owner', label: 'Owner — full control' },
  { value: 'member', label: 'Member — create + manage resources' },
  { value: 'viewer', label: 'Viewer — read-only' },
];

export default function ServiceAccountsPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['authorization/serviceAccounts/write'], projectId);
  const canWrite = can('authorization/serviceAccounts/write');
  const confirmDialog = useConfirmDialog();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [description, setDescription] = useState('');
  const [createdSecrets, setCreatedSecrets] = useState<{
    title: string;
    secrets: Secret[];
  } | null>(null);

  const tenantsQuery = useQuery({
    queryKey: ['tenants'],
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });
  const myRoles = tenantsQuery.data?.find((t) => t.id === tenantId)?.roles ?? [];
  const isOwner = myRoles.includes('owner');

  const sasQuery = useQuery({
    queryKey: ['service-accounts', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/service-accounts', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return ((data as { service_accounts?: ServiceAccount[] }).service_accounts ?? []);
    },
  });

  const nameValid = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(name);

  const createMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { name, role };
      if (description.trim()) body.description = description.trim();
      const { data, error } = await api.POST('/v1/tenants/{tenant_id}/projects/{project_id}/service-accounts', {
        params: { path: { tenant_id: tenantId!, project_id: projectId! } },
        body: body as never,
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as CreateSAResponse;
    },
    onSuccess: (resp) => {
      setCreatedSecrets({
        title: `Service account token for ${resp.name}`,
        secrets: [
          {
            label: 'Bearer token',
            value: resp.token,
            filename: `${resp.name}.token`,
            multiline: false,
          },
        ],
      });
      queryClient.invalidateQueries({ queryKey: ['service-accounts', tenantId, projectId] });
      setCreateOpen(false);
      setName('');
      setRole('member');
      setDescription('');
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: async (saId: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/service-accounts/{sa_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, sa_id: saId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Service account deleted');
      queryClient.invalidateQueries({ queryKey: ['service-accounts', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (sa: ServiceAccount) => {
    const ok = await confirmDialog({
      title: `Delete service account "${sa.name}"?`,
      body: 'The service account token will stop working immediately. Any automation or scripts using it will lose access. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: sa.name,
    });
    if (!ok) return;
    deleteMutation.mutate(sa.id);
  };

  const sas = sasQuery.data ?? [];
  const count = sas.length;

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Service accounts</PageTitle.Header>
        <PageTitle.SubHeader>
          Tokens for automation (CI, scripts, terraform-provider). Each token authenticates as
          its own principal in tenant <strong>{tenantId}</strong>.
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => sasQuery.refetch()}
            disabled={sasQuery.isFetching}
          >
            Refresh
          </Button>
          <PermissionTooltip when={!canWrite} reason="You need write access in this project to create service accounts">
            <Button
              variant="contained"
              startIcon={<Plus size={18} />}
              onClick={() => setCreateOpen(true)}
              disabled={!isOwner || !canWrite}
            >
              Create service account
            </Button>
          </PermissionTooltip>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {createdSecrets && (
          <SecretRevealBanner
            title={createdSecrets.title}
            description="Save this token now — it cannot be retrieved later. Delete and recreate the service account if you lose it."
            secrets={createdSecrets.secrets}
            onDismiss={() => setCreatedSecrets(null)}
            onCopy={(label) => toast.success(`${label} copied`)}
          />
        )}

        {sasQuery.isLoading && <LoadingState label="Loading service accounts…" />}

        {sasQuery.isError && !sasQuery.isLoading && (
          <ErrorState message={listErrorMessage(sasQuery.error, 'service accounts')} />
        )}

        {!sasQuery.isLoading && !sasQuery.isError && count === 0 && (
          <EmptyState
            icon={<BoxIcon />}
            title="No service accounts in this project yet"
            description="Service accounts are non-human principals for automation — one per CI pipeline, Terraform workspace, or script that calls dc-api."
            action={
              isOwner ? (
                <PermissionTooltip when={!canWrite} reason="You need write access in this project to create service accounts">
                  <Button
                    variant="contained"
                    startIcon={<Plus size={18} />}
                    onClick={() => setCreateOpen(true)}
                    disabled={!canWrite}
                  >
                    Create service account
                  </Button>
                </PermissionTooltip>
              ) : undefined
            }
            hint={
              !isOwner
                ? 'Owner role required to create service accounts. Contact the tenant owner.'
                : undefined
            }
          />
        )}

        {!sasQuery.isLoading && !sasQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Service accounts">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Role</ListingTable.Cell>
                  <ListingTable.Cell>Description</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell>Last used</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {sas.map((sa) => (
                  <ListingTable.Row key={sa.id} variant="card">
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <BoxIcon size={20} />
                          </Box>
                        }
                        primary={sa.name}
                        secondary={sa.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Chip size="small" label={sa.role} sx={{ textTransform: 'capitalize' }} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {sa.description ?? '—'}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(sa.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {sa.last_used ? fmtDate(sa.last_used) : 'Never'}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      {isOwner && (
                        <RowActions label={`Actions for ${sa.name}`}>
                          <MenuItem
                            onClick={() => void onDelete(sa)}
                            disabled={!canWrite || deleteMutation.isPending}
                            sx={{ color: 'error.main' }}
                          >
                            Delete
                          </MenuItem>
                        </RowActions>
                      )}
                    </ListingTable.Cell>
                  </ListingTable.Row>
                ))}
              </ListingTable.Body>
            </ListingTable>
          </ListingTable.Container>
        )}
      </Stack>

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Create service account</DialogTitle>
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
              placeholder="e.g. ci-deploy"
              error={Boolean(name) && !nameValid}
              helperText={
                name && !nameValid
                  ? 'Must match [a-z0-9][a-z0-9-]*[a-z0-9].'
                  : 'Lowercase, alphanumeric + hyphens. Unique within the tenant.'
              }
            />
            <SelectField
              label="Role"
              required
              value={role}
              options={ROLE_OPTIONS}
              onChange={(v) => setRole(v as Role)}
            />
            <TextField
              label="Description"
              labelPlacement="top"
              fullWidth
              multiline
              minRows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="GitHub Actions deploy pipeline"
              helperText="Optional. What this account is used for."
            />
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
