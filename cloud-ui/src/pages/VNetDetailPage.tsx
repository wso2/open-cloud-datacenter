import {
  Alert,
  AlertTitle,
  Box,
  Button,
  PageContent,
  PageTitle,
  Stack,
  Tab,
  Tabs,
  Typography,
} from '@wso2/oxygen-ui';
import { RefreshCw, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { detailErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { ErrorState, LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import PeeringsTab from '../components/PeeringsTab';
import StatusPill from '../components/StatusPill';
import SubnetsTab from '../components/SubnetsTab';
import { useToast } from '../components/toast/useToast';

interface VNet {
  id: string;
  tenant_id: string;
  name: string;
  region: string;
  zone?: string;
  address_space: string[];
  description?: string;
  status: string;
  provider_type: string;
  message?: string;
  created_at: string;
  updated_at: string;
}

type VNetTab = 'overview' | 'subnets' | 'peerings' | 'route-tables';

export default function VNetDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, vnetId } = useParams<{ tenantId: string; vnetId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const [tab, setTab] = useState<VNetTab>('overview');
  const listPath = `/tenants/${tenantId}/projects/${projectId}/vnets`;

  const vnetQuery = useQuery({
    queryKey: ['vnet', tenantId, vnetId],
    enabled: Boolean(tenantId) && Boolean(vnetId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as VNet;
    },
    refetchInterval: (q) => {
      const d = q.state.data as VNet | undefined;
      return d?.status === 'PENDING' || d?.status === 'DELETING' ? 5_000 : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('VNet delete requested');
      queryClient.invalidateQueries({ queryKey: ['vnets'] });
      navigate(listPath);
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete VNet "${vnetQuery.data?.name}"?`,
      body: 'All subnets, peerings, and associated route tables must be removed before this can complete. If any remain, the delete will be rejected.',
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: vnetQuery.data?.name,
    });
    if (!ok) return;
    deleteMutation.mutate();
  };

  const backButton = (
    <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to VNets</PageTitle.BackButton>
  );

  if (!vnetId) {
    return (
      <PageContent>
        <ErrorState message="No VNet ID in URL" />
      </PageContent>
    );
  }

  if (vnetQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading VNet…" />
      </PageContent>
    );
  }

  if (vnetQuery.isError || !vnetQuery.data) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>VNet</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>VNet not found</AlertTitle>
          {detailErrorMessage(vnetQuery.error, 'VNet')}
        </Alert>
      </PageContent>
    );
  }

  const v = vnetQuery.data;

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{v.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <StatusPill status={v.status} />
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => vnetQuery.refetch()}
            disabled={vnetQuery.isFetching}
          >
            Refresh
          </Button>
          <Button
            variant="outlined"
            color="error"
            startIcon={<Trash2 size={18} />}
            onClick={onDelete}
            disabled={deleteMutation.isPending || v.status === 'DELETING'}
          >
            {v.status === 'DELETING' ? 'Deleting…' : 'Delete'}
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3}>
        <Tabs value={tab} onChange={(_e, value: VNetTab) => setTab(value)} variant="scrollable">
          <Tab value="overview" label="Overview" />
          <Tab value="subnets" label="Subnets" />
          <Tab value="peerings" label="Peerings" />
          <Tab value="route-tables" label="Route tables" />
        </Tabs>

        {tab === 'overview' && (
          <PropertyGrid
            items={[
              { label: 'Resource ID', value: v.id, mono: true },
              { label: 'Tenant', value: v.tenant_id },
              { label: 'Status', value: <StatusPill status={v.status} /> },
              { label: 'Region', value: v.region },
              v.zone && { label: 'Zone', value: v.zone },
              {
                label: 'Address space',
                mono: true,
                value: v.address_space.map((c, i) => (
                  <Box component="span" key={i} sx={{ display: 'block' }}>
                    {c}
                  </Box>
                )),
              },
              v.description && { label: 'Description', value: v.description },
              { label: 'Created', value: fmtDate(v.created_at) },
              v.message && { label: 'Message', value: v.message },
            ]}
          />
        )}

        {tab === 'subnets' && <SubnetsTab vnetId={v.id} vnetAddressSpace={v.address_space} />}

        {tab === 'peerings' && <PeeringsTab vnetId={v.id} tenantId={tenantId!} projectId={projectId!} />}

        {tab === 'route-tables' && (
          <Box
            sx={{
              p: 3,
              border: 1,
              borderStyle: 'dashed',
              borderColor: 'divider',
              borderRadius: 1,
              bgcolor: 'action.hover',
              color: 'text.secondary',
            }}
          >
            <Typography variant="body2">
              Route tables become available once the platform offers a managed VPN gateway or bastion to
              route traffic through. Today, all subnets in a VNet share the default VPC-wide routing, so
              there is nothing to route to yet.
            </Typography>
          </Box>
        )}
      </Stack>
    </PageContent>
  );
}
