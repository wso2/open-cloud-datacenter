import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  PageContent,
  PageTitle,
  Stack,
  Tab,
  Tabs,
  Typography,
} from '@wso2/oxygen-ui';
import { KeyRound, RotateCcwKey, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import KeyVaultSecretsTab from '../components/KeyVaultSecretsTab';
import SecretRevealBanner, { type Secret } from '../components/SecretRevealBanner';
import StatusPill from '../components/StatusPill';
import { LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import { useToast } from '../components/toast/useToast';
import { fmtDate } from '../lib/date';
import { detailErrorMessage } from '../lib/apiError';
import MembersPage from './MembersPage';

interface KeyVault {
  id: string;
  name: string;
  status: string;
  soft_delete_days: number;
  mount_path?: string;
  endpoint_address?: string;
  endpoint_port?: number;
  message?: string;
  created_at: string;
  updated_at: string;
}

interface Credentials {
  role_id: string;
  secret_id: string;
  mount_path: string;
  backend_address: string;
  backend_port: string;
}

export default function KeyVaultDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, kvId } = useParams<{ tenantId: string; kvId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const listPath = `/tenants/${tenantId}/projects/${projectId}/keyvaults`;

  const [tab, setTab] = useState<'overview' | 'secrets' | 'access'>('overview');
  const [revealedSecrets, setRevealedSecrets] = useState<Secret[] | null>(null);
  // Track whether the GET /credentials returned 410 — sets a sticky banner
  // even if the user refreshes the page.
  const [credsAlreadyTakenAt, setCredsAlreadyTakenAt] = useState<string | null>(null);

  const kvQuery = useQuery({
    queryKey: ['keyvault', tenantId, projectId, kvId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(kvId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id: kvId! } },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as KeyVault;
    },
    refetchInterval: (q) => {
      const d = q.state.data as KeyVault | undefined;
      return d && (d.status === 'PENDING' || d.status === 'DELETING') ? 5_000 : false;
    },
  });

  const credsMutation = useMutation({
    mutationFn: async () => {
      const { data, error, response } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/credentials',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id: kvId! } },
        },
      );
      if (error) {
        // Extract the dc-api timestamp if this was a 410 Gone.
        if (response?.status === 410) {
          const msg =
            typeof error === 'object' && error && 'message' in error
              ? String((error as { message: unknown }).message)
              : String(error);
          const m = msg.match(/retrieved at (\S+)/);
          if (m) setCredsAlreadyTakenAt(m[1]);
          throw new Error(
            'Credentials were already retrieved for this vault and cannot be shown again. Rotate via the operator if you need fresh ones.',
          );
        }
        throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      }
      return data as Credentials;
    },
    onSuccess: (c) => {
      setRevealedSecrets([
        {
          label: 'Role ID',
          value: c.role_id,
          filename: `${kvQuery.data?.name ?? 'keyvault'}-role-id.txt`,
        },
        {
          label: 'Secret ID (sensitive)',
          value: c.secret_id,
          filename: `${kvQuery.data?.name ?? 'keyvault'}-secret-id.txt`,
        },
        { label: 'Vault path', value: c.mount_path },
        {
          label: 'Vault endpoint',
          value: `${c.backend_address}:${c.backend_port}`,
        },
      ]);
    },
    onError: (e: Error) => toast.show(e.message, 'warning'),
  });

  const rotateMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/credentials/rotate',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: kvId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as Credentials;
    },
    onSuccess: (c) => {
      // Same reveal-banner shape as credsMutation onSuccess. We also clear
      // the "already taken" sticky banner — rotation is a fresh shown-once
      // event so the prior 410-state is irrelevant.
      setCredsAlreadyTakenAt(null);
      setRevealedSecrets([
        { label: 'Role ID', value: c.role_id,
          filename: `${kvQuery.data?.name ?? 'keyvault'}-role-id.txt` },
        { label: 'Secret ID (sensitive — NEW)', value: c.secret_id,
          filename: `${kvQuery.data?.name ?? 'keyvault'}-secret-id.txt` },
        { label: 'Vault path', value: c.mount_path },
        { label: 'Vault endpoint', value: `${c.backend_address}:${c.backend_port}` },
      ]);
      toast.success('Credentials rotated — old credentials are now invalid');
    },
    onError: (e: Error) => toast.error(`Rotate failed: ${e.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id: kvId! } },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete requested — vault transitioning to DELETING');
      queryClient.invalidateQueries({ queryKey: ['keyvaults', tenantId, projectId] });
      navigate(listPath);
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete key vault "${kvQuery.data?.name}"?`,
      body: "This permanently deletes the vault and every secret in it. Unlike a deleted secret, a deleted vault cannot be restored. Workloads using this vault's credentials lose access immediately.",
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: kvQuery.data?.name,
    });
    if (!ok) return;
    deleteMutation.mutate();
  };

  const backButton = (
    <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to key vaults</PageTitle.BackButton>
  );

  if (kvQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading key vault…" />
      </PageContent>
    );
  }

  if (kvQuery.isError || !kvQuery.data) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>Key vault</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>Failed to load key vault</AlertTitle>
          {detailErrorMessage(kvQuery.error, 'key vault')}
        </Alert>
      </PageContent>
    );
  }

  const kv = kvQuery.data;
  const isDeleting = kv.status === 'DELETING' || deleteMutation.isPending;
  const isActive = kv.status === 'ACTIVE';

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{kv.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <Stack component="span" direction="row" spacing={1.5} sx={{ alignItems: 'center', display: 'inline-flex' }}>
            <StatusPill status={kv.status} />
            {kv.message && <span>{kv.message}</span>}
          </Stack>
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            color="error"
            startIcon={<Trash2 size={18} />}
            onClick={onDelete}
            disabled={isDeleting}
          >
            Delete
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3}>
        {kv.status === 'PENDING' && (
          <Alert severity="info">
            <AlertTitle>Provisioning</AlertTitle>
            The first vault in a tenant takes ~2–3 minutes to set up; subsequent vaults
            are ready in seconds. This page refreshes every 5s.
          </Alert>
        )}

        {kv.status === 'FAILED' && (
          <Alert severity="error">
            <AlertTitle>Provisioning failed</AlertTitle>
            {kv.message ?? 'The key vault controller reported an error.'} Delete and recreate.
          </Alert>
        )}

        <Tabs value={tab} onChange={(_e, value: typeof tab) => setTab(value)} variant="scrollable">
          <Tab value="overview" label="Overview" />
          <Tab value="secrets" label="Secrets" disabled={!isActive} />
          <Tab value="access" label="Access control" />
        </Tabs>

        {tab === 'secrets' && <KeyVaultSecretsTab vaultId={kv.id} />}

        {tab === 'access' && (
          <MembersPage
            resourceBase={`/v1/tenants/${tenantId}/projects/${projectId}/keyvaults/${kvId}`}
            scopeLabel={kv.name}
          />
        )}

        {tab === 'overview' && (
          <>
            <PropertyGrid
              items={[
                { label: 'Vault ID', value: kv.id, mono: true },
                { label: 'Tenant / Project', value: `${tenantId} / ${projectId}` },
                { label: 'Soft-delete window', value: `${kv.soft_delete_days} days` },
                { label: 'Created', value: fmtDate(kv.created_at) },
              ]}
            />

            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 0.5 }}>
                  Workload credentials
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  Credentials scoped to this vault. Workloads use them to read and write secrets
                  at runtime.{' '}
                  <Box component="strong" sx={{ color: 'warning.main', fontWeight: 700 }}>
                    Shown once
                  </Box>{' '}
                  — they are not stored after retrieval.
                </Typography>

                {revealedSecrets && (
                  <Box sx={{ mb: 2 }}>
                    <SecretRevealBanner
                      title={`Credentials for ${kv.name}`}
                      description="Save these values now — they will not be shown again. If you lose them, click Rotate to mint a fresh set."
                      secrets={revealedSecrets}
                      onDismiss={() => setRevealedSecrets(null)}
                      onCopy={(label) => toast.success(`Copied ${label}`)}
                    />
                  </Box>
                )}

                {credsAlreadyTakenAt && !revealedSecrets && (
                  <Alert severity="warning" sx={{ mb: 1.5 }}>
                    Credentials were already retrieved on {fmtDate(credsAlreadyTakenAt)}.
                    Rotate via the operator if you need fresh ones.
                  </Alert>
                )}

                <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                  <Button
                    variant="contained"
                    startIcon={<KeyRound size={18} />}
                    onClick={() => credsMutation.mutate()}
                    disabled={!isActive || credsMutation.isPending || Boolean(credsAlreadyTakenAt)}
                  >
                    {credsMutation.isPending ? 'Retrieving…' : 'Retrieve credentials'}
                  </Button>
                  <Button
                    variant="outlined"
                    startIcon={<RotateCcwKey size={18} />}
                    onClick={async () => {
                      const ok = await confirmDialog({
                        title: `Rotate credentials for "${kv.name}"?`,
                        body: 'Invalidates the current credentials and mints a fresh set. Old credentials stop working IMMEDIATELY — any workload still using them will fail to authenticate. The new credentials are shown ONCE.',
                        confirmLabel: 'Rotate',
                        destructive: true,
                      });
                      if (!ok) return;
                      rotateMutation.mutate();
                    }}
                    disabled={!isActive || rotateMutation.isPending}
                  >
                    {rotateMutation.isPending ? 'Rotating…' : 'Rotate credentials'}
                  </Button>
                  {!isActive && (
                    <Typography variant="body2" color="text.secondary">
                      Available once the vault is Active.
                    </Typography>
                  )}
                </Stack>
              </CardContent>
            </Card>
          </>
        )}
      </Stack>
    </PageContent>
  );
}
