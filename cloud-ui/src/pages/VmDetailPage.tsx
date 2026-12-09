import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  CodeBlock,
  PageContent,
  PageTitle,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@wso2/oxygen-ui';
import { Copy, RefreshCw, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { detailErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import StatusPill from '../components/StatusPill';
import { useToast } from '../components/toast/useToast';
import { useCopyToClipboard } from '../components/toast/useCopyToClipboard';
import MembersPage from './MembersPage';

interface VirtualMachine {
  id: string;
  name: string;
  size?: string;
  status: string;
  tenant_id: string;
  provider_type: string;
  ip_address?: string;
  message?: string;
  created_at: string;
}

type VmTab = 'overview' | 'activity' | 'configuration' | 'access';

/** A card's title row, with an optional action (e.g. Copy) on the right. */
function CardHeading({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}>
      <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
        {title}
      </Typography>
      {action}
    </Stack>
  );
}

/** A muted, dashed-border box for "not available yet" notes. */
function Note({ children }: { children: ReactNode }) {
  return (
    <Typography
      variant="body2"
      color="text.secondary"
      component="div"
      sx={{ p: 2, bgcolor: 'action.hover', border: '1px dashed', borderColor: 'divider', borderRadius: 1 }}
    >
      {children}
    </Typography>
  );
}

function TimelineItem({ title, description, time }: { title: string; description: string; time: string }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 1.5, alignItems: 'start' }}>
      <Box
        sx={(theme) => ({
          width: 24,
          height: 24,
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          fontSize: 12,
          color: 'primary.main',
          bgcolor: theme.alpha((theme.vars ?? theme).palette.primary.main, 0.12),
        })}
      >
        •
      </Box>
      <Box>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {description}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary">
        {time}
      </Typography>
    </Box>
  );
}

export default function VmDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, vmId } = useParams<{ tenantId: string; vmId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const [tab, setTab] = useState<VmTab>('overview');
  const listPath = `/tenants/${tenantId}/projects/${projectId}/vms`;

  const vmQuery = useQuery({
    queryKey: ['vm', tenantId, vmId],
    enabled: Boolean(tenantId) && Boolean(vmId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/virtual-machines/{id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, id: vmId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as VirtualMachine;
    },
    refetchInterval: (q) => {
      const d = q.state.data as VirtualMachine | undefined;
      return d?.status === 'PENDING' || d?.status === 'DELETING' ? 5_000 : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/virtual-machines/{id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, id: vmId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete requested — VM will transition to DELETING');
      queryClient.invalidateQueries({ queryKey: ['vms', tenantId, projectId] });
      navigate(listPath);
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete VM "${vmQuery.data?.name}"?`,
      body: 'The VM will be stopped and all allocated resources released. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate();
  };

  const copy = useCopyToClipboard();
  const onCopy = (text: string) => void copy(text);

  const copyButton = (text: string) => (
    <Button size="small" startIcon={<Copy size={16} />} onClick={() => onCopy(text)}>
      Copy
    </Button>
  );

  const backButton = <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to VMs</PageTitle.BackButton>;

  if (!vmId) {
    return (
      <PageContent>
        <Typography variant="body2">No VM ID in URL</Typography>
      </PageContent>
    );
  }

  if (vmQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading VM…" />
      </PageContent>
    );
  }

  if (vmQuery.isError || !vmQuery.data) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>Virtual machine</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>VM not found</AlertTitle>
          {detailErrorMessage(vmQuery.error, 'VM')}
        </Alert>
      </PageContent>
    );
  }

  const vm = vmQuery.data;
  const sshCommand = vm.ip_address ? `ssh -i ${vm.name}.pem ubuntu@${vm.ip_address}` : null;
  // The VM exactly as the API returns it, not a hand-built manifest.
  const vmJson = JSON.stringify(vm, null, 2);

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{vm.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <Stack direction="row" component="span" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <StatusPill status={vm.status} />
            <span>
              <Box component="span" sx={{ fontFamily: 'monospace' }}>
                {vm.id}
              </Box>
              {' · created '}
              {fmtDate(vm.created_at)}
            </span>
          </Stack>
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Tooltip title="Refetch VM">
            <span style={{ display: 'inline-flex' }}>
              <Button
                variant="outlined"
                startIcon={<RefreshCw size={18} />}
                onClick={() => vmQuery.refetch()}
                disabled={vmQuery.isFetching}
              >
                Refresh
              </Button>
            </span>
          </Tooltip>
          <Button
            variant="outlined"
            color="error"
            startIcon={<Trash2 size={18} />}
            onClick={onDelete}
            disabled={deleteMutation.isPending || vm.status === 'DELETING'}
          >
            {vm.status === 'DELETING' ? 'Deleting…' : 'Delete'}
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3}>
        <Tabs value={tab} onChange={(_e, value: VmTab) => setTab(value)} variant="scrollable">
          <Tab value="overview" label="Overview" />
          <Tab value="activity" label="Activity" />
          <Tab value="configuration" label="Configuration" />
          <Tab value="access" label="Access control" />
        </Tabs>

        {tab === 'overview' && (
          <>
            <PropertyGrid
              items={[
                { label: 'Resource ID', value: vm.id, mono: true },
                { label: 'Tenant', value: vm.tenant_id },
                { label: 'Status', value: <StatusPill status={vm.status} /> },
                { label: 'Size', value: vm.size ?? '—' },
                { label: 'IP address', value: vm.ip_address ?? '— (pending)', mono: true },
                { label: 'Created', value: fmtDate(vm.created_at) },
                vm.message && { label: 'Message', value: vm.message },
              ]}
            />

            <Card>
              <CardContent>
                <CardHeading title="SSH connection" action={sshCommand && copyButton(sshCommand)} />
                {sshCommand ? (
                  <>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                      Connect using the private key downloaded at creation time.
                    </Typography>
                    <CodeBlock language="bash" code={sshCommand} />
                  </>
                ) : (
                  <Note>
                    IP address not yet assigned. Once the VM reaches Active and the qemu-guest-agent reports an IP, the
                    SSH command appears here.
                  </Note>
                )}
              </CardContent>
            </Card>
          </>
        )}

        {tab === 'activity' && (
          <Card>
            <CardContent>
              <CardHeading title="Audit timeline" />
              <Stack spacing={2}>
                <TimelineItem
                  title="Provisioning requested"
                  description={`Size: ${vm.size ?? 'unknown'}`}
                  time={fmtDate(vm.created_at)}
                />
                <TimelineItem title={`Current status: ${vm.status}`} description={vm.message ?? '—'} time="now" />
              </Stack>
              <Box sx={{ mt: 2 }}>
                <Note>
                  This tab shows only when the VM was requested and its current status. It does not yet show the
                  VM's full history: every state change, who triggered it, and when.
                </Note>
              </Box>
            </CardContent>
          </Card>
        )}

        {tab === 'configuration' && (
          <Card>
            <CardContent>
              <CardHeading title="JSON view" action={copyButton(vmJson)} />
              <CodeBlock language="json" code={vmJson} />
            </CardContent>
          </Card>
        )}

        {tab === 'access' && (
          <MembersPage
            resourceBase={`/v1/tenants/${tenantId}/projects/${projectId}/virtual-machines/${vmId}`}
            scopeLabel={vm.name}
          />
        )}
      </Stack>
    </PageContent>
  );
}
