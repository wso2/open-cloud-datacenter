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
import { KeyRound, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import SecretRevealBanner, { type Secret } from '../components/SecretRevealBanner';
import StatusPill from '../components/StatusPill';
import { useToast } from '../components/toast/useToast';
import { fmtDate } from '../lib/date';
import { detailErrorMessage } from '../lib/apiError';
import MembersPage from './MembersPage';

interface Database {
  id: string;
  name: string;
  engine: string;
  engine_version?: string;
  instance_class: string;
  allocated_storage_gb: number;
  network_mode: string;
  status: string;
  message?: string;
  endpoint_address?: string;
  endpoint_port?: number;
  created_at: string;
  updated_at: string;
}

interface DatabaseCredentials {
  username: string;
  password: string;
  ca_cert?: string;
}

type DatabaseTab = 'overview' | 'access';

export default function DatabaseDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, dbId } = useParams<{ tenantId: string; dbId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const listPath = `/tenants/${tenantId}/projects/${projectId}/databases`;

  const [tab, setTab] = useState<DatabaseTab>('overview');
  const [revealedSecrets, setRevealedSecrets] = useState<Secret[] | null>(null);
  // Tracks whether credentials were already retrieved (410 Gone response).
  const [credsAlreadyTaken, setCredsAlreadyTaken] = useState(false);

  const dbQuery = useQuery({
    queryKey: ['database', tenantId, projectId, dbId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(dbId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/databases/{id}',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: dbId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as Database;
    },
    refetchInterval: (q) => {
      const d = q.state.data as Database | undefined;
      return d && (d.status === 'PENDING' || d.status === 'DELETING') ? 5_000 : false;
    },
  });

  const credsMutation = useMutation({
    mutationFn: async () => {
      const { data, error, response } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/databases/{id}/credentials',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: dbId! } } },
      );
      if (error) {
        if (response?.status === 410) {
          setCredsAlreadyTaken(true);
          throw new Error(
            'Credentials were already retrieved for this database and cannot be shown again.',
          );
        }
        if (response?.status === 409) {
          throw new Error('Database is not ready yet. Wait until status is Active.');
        }
        throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      }
      return data as DatabaseCredentials;
    },
    onSuccess: (c) => {
      const secrets: Secret[] = [
        {
          label: 'Username',
          value: c.username,
          filename: `${dbQuery.data?.name ?? 'database'}-username.txt`,
        },
        {
          label: 'Password (sensitive)',
          value: c.password,
          filename: `${dbQuery.data?.name ?? 'database'}-password.txt`,
        },
      ];
      if (c.ca_cert) {
        secrets.push({
          label: 'CA Certificate',
          value: c.ca_cert,
          filename: `${dbQuery.data?.name ?? 'database'}-ca.pem`,
          multiline: true,
        });
      }
      setRevealedSecrets(secrets);
    },
    onError: (e: Error) => toast.show(e.message, 'warning'),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/databases/{id}',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: dbId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete requested — database transitioning to DELETING');
      queryClient.invalidateQueries({ queryKey: ['databases', tenantId, projectId] });
      navigate(listPath);
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete database "${dbQuery.data?.name}"?`,
      body: 'The VM, data volumes, and credentials will be permanently destroyed. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: dbQuery.data?.name,
    });
    if (!ok) return;
    deleteMutation.mutate();
  };

  const backButton = (
    <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to databases</PageTitle.BackButton>
  );

  if (dbQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading database…" />
      </PageContent>
    );
  }

  if (dbQuery.isError || !dbQuery.data) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>Database</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>Failed to load database</AlertTitle>
          {detailErrorMessage(dbQuery.error, 'database')}
        </Alert>
      </PageContent>
    );
  }

  const db = dbQuery.data;
  const isDeleting = db.status === 'DELETING' || deleteMutation.isPending;
  const isActive = db.status === 'ACTIVE';

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{db.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <StatusPill status={db.status} />
          {db.message && (
            <Box component="span" sx={{ ml: 1.5 }}>
              {db.message}
            </Box>
          )}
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
        {db.status === 'PENDING' && (
          <Alert severity="info">
            <AlertTitle>Provisioning</AlertTitle>
            The dbaas controller is creating the PostgreSQL VM. This typically takes 2–5 minutes.
            This page refreshes every 5 seconds.
          </Alert>
        )}

        {db.status === 'FAILED' && (
          <Alert severity="error">
            <AlertTitle>Provisioning failed</AlertTitle>
            {db.message ?? 'The dbaas controller reported an error.'} Delete and recreate.
          </Alert>
        )}

        <Tabs value={tab} onChange={(_e, value: DatabaseTab) => setTab(value)} variant="scrollable">
          <Tab value="overview" label="Overview" />
          <Tab value="access" label="Access control" />
        </Tabs>

        {tab === 'overview' && (
          <>
            <PropertyGrid
              items={[
                { label: 'Database ID', value: db.id, mono: true },
                { label: 'Tenant / Project', value: <>{tenantId} / {projectId}</> },
                {
                  label: 'Engine',
                  value: `${db.engine}${db.engine_version ? ` ${db.engine_version}` : ''}`,
                },
                { label: 'Instance class', value: db.instance_class },
                { label: 'Storage', value: `${db.allocated_storage_gb} GB` },
                { label: 'Network mode', value: db.network_mode },
                {
                  label: 'Endpoint',
                  value:
                    db.endpoint_address && db.endpoint_port
                      ? `${db.endpoint_address}:${db.endpoint_port}`
                      : '—',
                  mono: true,
                },
                { label: 'Created', value: fmtDate(db.created_at) },
                { label: 'Updated', value: fmtDate(db.updated_at) },
              ]}
            />

            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                  Master credentials
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 2 }}>
                  Username and password for the database master user.{' '}
                  <Box component="strong" sx={{ color: 'warning.dark', fontWeight: 700 }}>
                    Shown once
                  </Box>{' '}
                  — they are not stored after retrieval. Use them to seed your application's secret store.
                </Typography>

                {revealedSecrets && (
                  <Box sx={{ mb: 2 }}>
                    <SecretRevealBanner
                      title={`Credentials for ${db.name}`}
                      description="Save these values now — they will not be shown again."
                      secrets={revealedSecrets}
                      onDismiss={() => setRevealedSecrets(null)}
                      onCopy={(label) => toast.success(`Copied ${label}`)}
                    />
                  </Box>
                )}

                {credsAlreadyTaken && !revealedSecrets && (
                  <Alert severity="warning" sx={{ mb: 1.5 }}>
                    Credentials were already retrieved for this database and cannot be shown again.
                    Delete and recreate the database if you need fresh credentials.
                  </Alert>
                )}

                <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                  <Button
                    variant="contained"
                    startIcon={<KeyRound size={18} />}
                    onClick={() => credsMutation.mutate()}
                    disabled={!isActive || credsMutation.isPending || credsAlreadyTaken}
                  >
                    {credsMutation.isPending ? 'Retrieving…' : 'Retrieve credentials'}
                  </Button>
                  {!isActive && !credsAlreadyTaken && (
                    <Typography variant="body2" color="text.secondary">
                      Available once the database is Active.
                    </Typography>
                  )}
                </Stack>
              </CardContent>
            </Card>
          </>
        )}

        {tab === 'access' && (
          <MembersPage
            resourceBase={`/v1/tenants/${tenantId}/projects/${projectId}/databases/${dbId}`}
            scopeLabel={db.name}
          />
        )}
      </Stack>
    </PageContent>
  );
}
