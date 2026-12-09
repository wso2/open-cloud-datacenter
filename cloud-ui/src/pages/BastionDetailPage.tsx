import {
  Alert,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CodeBlock,
  PageContent,
  PageTitle,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { detailErrorMessage } from '../lib/apiError';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import StatusPill from '../components/StatusPill';
import { useToast } from '../components/toast/useToast';

interface Bastion {
  id: string;
  name: string;
  status: string;
  tenant_id: string;
  vnet_id?: string;
  subnet_id?: string;
  provider_type: string;
  mgmt_ip?: string;
  internal_ip?: string;
  description?: string;
  message?: string;
  created_at: string;
}

export default function BastionDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, bastionId } = useParams<{ tenantId: string; bastionId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const listPath = `/tenants/${tenantId}/projects/${projectId}/bastions`;

  const bastionQuery = useQuery({
    queryKey: ['bastion', tenantId, projectId, bastionId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(bastionId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/bastions/{id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, id: bastionId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as Bastion;
    },
    refetchInterval: (q) => {
      const d = q.state.data as Bastion | undefined;
      return d && (d.status === 'PENDING' || d.status === 'DELETING' || !d.mgmt_ip) ? 5_000 : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/bastions/{id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, id: bastionId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete requested — bastion will transition to DELETING');
      queryClient.invalidateQueries({ queryKey: ['bastions', tenantId, projectId] });
      // Navigate back to the list before the detail-page query refetches —
      // otherwise it 404s and renders "Failed to load bastion" in place.
      // Matches VmDetailPage.tsx delete-flow.
      navigate(listPath);
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete bastion "${bastionQuery.data?.name}"?`,
      body: 'The bastion VM will be terminated. Any active SSH tunnels through it will be dropped. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate();
  };

  const backButton = (
    <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to bastions</PageTitle.BackButton>
  );

  if (bastionQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading bastion…" />
      </PageContent>
    );
  }

  if (bastionQuery.isError || !bastionQuery.data) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>Bastion</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>Failed to load bastion</AlertTitle>
          {detailErrorMessage(bastionQuery.error, 'bastion')}
        </Alert>
      </PageContent>
    );
  }

  const b = bastionQuery.data;
  const isDeleting = b.status === 'DELETING' || deleteMutation.isPending;

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{b.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <StatusPill status={b.status} />
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            color="error"
            startIcon={<Trash2 size={18} />}
            onClick={onDelete}
            disabled={isDeleting}
          >
            {isDeleting ? 'Deleting…' : 'Delete'}
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3}>
        <PropertyGrid
          items={[
            { label: 'ID', value: b.id, mono: true },
            { label: 'SSH endpoint', value: b.mgmt_ip ?? '—', mono: true },
            { label: 'Private IP', value: b.internal_ip ?? '—', mono: true },
            { label: 'VNet', value: b.vnet_id ?? '—', mono: true },
            { label: 'Subnet', value: b.subnet_id ?? '—', mono: true },
            { label: 'Provider', value: b.provider_type },
            { label: 'Created', value: new Date(b.created_at).toLocaleString() },
            b.description && { label: 'Description', value: b.description },
            b.message && { label: 'Message', value: b.message },
          ]}
        />

        {b.mgmt_ip && (
          <Card>
            <CardContent>
              <Typography variant="body2" sx={{ mb: 1 }}>
                To connect from your workstation:
              </Typography>
              <CodeBlock language="bash" code={`ssh -i ${b.name}.pem -A ubuntu@${b.mgmt_ip}`} />
            </CardContent>
          </Card>
        )}
      </Stack>
    </PageContent>
  );
}
