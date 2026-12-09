import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  IconButton,
  MenuItem,
  PageContent,
  PageTitle,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Plus, RefreshCw, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { detailErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { ErrorState, LoadingState } from '../components/list/PageStates';
import { PropertyGrid } from '../components/detail/PropertyGrid';
import { SelectField } from '../components/form/SelectField';
import StatusPill from '../components/StatusPill';
import { useToast } from '../components/toast/useToast';

type Direction = 'inbound' | 'outbound';
type Protocol = 'tcp' | 'udp' | 'icmp' | '*';
type Action = 'allow' | 'deny';

interface NSGRule {
  name: string;
  direction: Direction;
  priority: number;
  protocol: Protocol;
  source_address_prefix: string;
  source_port_range: string;
  destination_address_prefix: string;
  destination_port_range: string;
  action: Action;
}

interface NSGAttachment {
  id: string;
  sg_id: string;
  target_type: 'subnet' | 'nic';
  target_id: string;
  created_at: string;
}

interface NSG {
  id: string;
  tenant_id: string;
  name: string;
  description?: string;
  rules: NSGRule[];
  attachments: NSGAttachment[];
  status: string;
  created_at: string;
  updated_at: string;
}

interface VNet {
  id: string;
  name: string;
  status: string;
}

interface Subnet {
  id: string;
  vnet_id: string;
  name: string;
  cidr: string;
  status: string;
}

type NSGTab = 'inbound' | 'outbound' | 'attachments';

/** The dashed box shown when a section has nothing in it yet. */
const emptyBoxSx = {
  p: 2,
  border: 1,
  borderStyle: 'dashed',
  borderColor: 'divider',
  borderRadius: 1,
  color: 'text.secondary',
} as const;

/** Section heading inside a card. */
function CardHeading({ children }: { children: string }) {
  return (
    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
      {children}
    </Typography>
  );
}

export default function NSGDetailPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId, nsgId } = useParams<{ tenantId: string; nsgId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();
  const [tab, setTab] = useState<NSGTab>('inbound');
  const listPath = `/tenants/${tenantId}/projects/${projectId}/nsgs`;

  const nsgQuery = useQuery({
    queryKey: ['nsg', tenantId, projectId, nsgId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(nsgId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups/{sg_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, sg_id: nsgId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as NSG;
    },
  });

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: `Delete security group "${nsgQuery.data?.name}"?`,
      body: 'All subnet attachments will be removed and the inbound/outbound rules discarded. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups/{sg_id}', {
      params: { path: { tenant_id: tenantId!, project_id: projectId!, sg_id: nsgId! } },
    });
    if (error) {
      toast.error(`Delete failed: ${typeof error === 'string' ? error : JSON.stringify(error)}`);
    } else {
      toast.success('Deleted');
      queryClient.invalidateQueries({ queryKey: ['nsgs', tenantId, projectId] });
      navigate(listPath);
    }
  };

  const backButton = (
    <PageTitle.BackButton component={<RouterLink to={listPath} />}>Back to security groups</PageTitle.BackButton>
  );

  if (!nsgId) {
    return (
      <PageContent>
        <ErrorState message="No NSG ID in URL" />
      </PageContent>
    );
  }
  if (nsgQuery.isLoading) {
    return (
      <PageContent>
        <LoadingState label="Loading security group…" />
      </PageContent>
    );
  }
  if (nsgQuery.isError) {
    return (
      <PageContent>
        <PageTitle>
          {backButton}
          <PageTitle.Header>Security group</PageTitle.Header>
        </PageTitle>
        <Alert severity="error">
          <AlertTitle>Security group not found</AlertTitle>
          {detailErrorMessage(nsgQuery.error, 'security group')}
        </Alert>
      </PageContent>
    );
  }

  const nsg = nsgQuery.data!;

  return (
    <PageContent>
      <PageTitle>
        {backButton}
        <PageTitle.Header>{nsg.name}</PageTitle.Header>
        <PageTitle.SubHeader>
          <StatusPill status={nsg.status} />
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button variant="outlined" startIcon={<RefreshCw size={18} />} onClick={() => nsgQuery.refetch()}>
            Refresh
          </Button>
          <Button variant="outlined" color="error" startIcon={<Trash2 size={18} />} onClick={onDelete}>
            Delete
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3}>
        <PropertyGrid
          items={[
            { label: 'ID', value: nsg.id, mono: true },
            { label: 'Description', value: nsg.description ?? '—' },
            { label: 'Created', value: fmtDate(nsg.created_at) },
          ]}
        />

        <Tabs value={tab} onChange={(_e, value: NSGTab) => setTab(value)} variant="scrollable">
          <Tab value="inbound" label="Inbound rules" />
          <Tab value="outbound" label="Outbound rules" />
          <Tab value="attachments" label="Attachments" />
        </Tabs>

        {(tab === 'inbound' || tab === 'outbound') && (
          <RulesTab nsg={nsg} direction={tab as Direction} tenantId={tenantId!} projectId={projectId!} />
        )}

        {tab === 'attachments' && <AttachmentsTab nsg={nsg} tenantId={tenantId!} projectId={projectId!} />}
      </Stack>
    </PageContent>
  );
}

// ─── Rules editor (per-direction view of the full rule list) ──────────────────

function RulesTab({ nsg, direction, tenantId, projectId }: { nsg: NSG; direction: Direction; tenantId: string; projectId: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();

  // Edit state holds the FULL rule set (PUT replaces all). Filter only for
  // display. The rules-source-of-truth is the server; useEffect would risk
  // reverting in-flight edits, so we use a key-style "reset on nsg.id change"
  // pattern by reading the latest rules via state initialiser when the
  // NSG identity changes.
  const [draftHolder, setDraftHolder] = useState<{ id: string; rules: NSGRule[] }>({
    id: nsg.id,
    rules: nsg.rules ?? [],
  });
  if (draftHolder.id !== nsg.id) {
    setDraftHolder({ id: nsg.id, rules: nsg.rules ?? [] });
  }
  const draft = draftHolder.rules;
  const setDraft = (next: NSGRule[] | ((prev: NSGRule[]) => NSGRule[])) =>
    setDraftHolder((h) => ({
      id: h.id,
      rules: typeof next === 'function' ? (next as (p: NSGRule[]) => NSGRule[])(h.rules) : next,
    }));

  const visible = draft
    .map((r, i) => ({ rule: r, idx: i }))
    .filter(({ rule }) => rule.direction === direction)
    .sort((a, b) => a.rule.priority - b.rule.priority);

  const updateRule = (idx: number, patch: Partial<NSGRule>) => {
    setDraft((rs) => rs.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const addRule = () => {
    const usedPriorities = new Set(
      draft.filter((r) => r.direction === direction).map((r) => r.priority)
    );
    let p = 100;
    while (usedPriorities.has(p) && p <= 4096) p += 10;
    setDraft((rs) => [
      ...rs,
      {
        name: '',
        direction,
        priority: p,
        protocol: 'tcp',
        source_address_prefix: '*',
        source_port_range: '*',
        destination_address_prefix: '*',
        destination_port_range: '*',
        action: 'allow',
      },
    ]);
  };

  const removeRule = (idx: number) => setDraft((rs) => rs.filter((_, i) => i !== idx));

  // Validation per rule
  const errors: (string | null)[] = visible.map(({ rule }) => {
    if (!/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(rule.name))
      return 'Name must be lowercase letters, numbers, hyphens.';
    if (rule.priority < 100 || rule.priority > 4096)
      return 'Priority must be between 100 and 4096.';
    return null;
  });
  // Priority must be unique per direction
  const seenPriorities = new Set<number>();
  visible.forEach(({ rule }, i) => {
    if (seenPriorities.has(rule.priority)) errors[i] = 'Priority must be unique within direction.';
    seenPriorities.add(rule.priority);
  });
  const allValid = errors.every((e) => e === null);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.PUT('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups/{sg_id}/rules', {
        params: { path: { tenant_id: tenantId, project_id: projectId, sg_id: nsg.id } },
        body: { rules: draft } as never,
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Rules saved');
      queryClient.invalidateQueries({ queryKey: ['nsg', tenantId, projectId, nsg.id] });
    },
    onError: (e: Error) => toast.error(`Save failed: ${e.message}`),
  });

  const heading = direction === 'inbound' ? 'Inbound rules' : 'Outbound rules';

  return (
    <Card>
      <CardContent>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
          <CardHeading>{heading}</CardHeading>
          <Stack direction="row" spacing={1}>
            <Button variant="text" startIcon={<Plus size={18} />} onClick={addRule}>
              Add rule
            </Button>
            <Button
              variant="contained"
              onClick={() => saveMutation.mutate()}
              disabled={!allValid || saveMutation.isPending}
            >
              {saveMutation.isPending ? 'Saving…' : 'Save'}
            </Button>
          </Stack>
        </Stack>

        {visible.length === 0 ? (
          <Box sx={emptyBoxSx}>
            <Typography variant="body2">
              No {direction} rules yet. Default behaviour applies — typically allow all egress,
              deny all ingress that&apos;s not explicitly allowed elsewhere.
            </Typography>
          </Box>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table
              size="small"
              aria-label={heading}
              sx={{ tableLayout: 'fixed', minWidth: 960, '& th, & td': { px: 0.5 } }}
            >
              <TableHead>
                <TableRow>
                  <TableCell sx={{ width: '16%' }}>Name</TableCell>
                  <TableCell sx={{ width: 96 }}>Priority</TableCell>
                  <TableCell sx={{ width: '11%' }}>Protocol</TableCell>
                  <TableCell sx={{ width: '16%' }}>Source</TableCell>
                  <TableCell sx={{ width: '11%' }}>Src port</TableCell>
                  <TableCell sx={{ width: '16%' }}>Destination</TableCell>
                  <TableCell sx={{ width: '11%' }}>Dst port</TableCell>
                  <TableCell sx={{ width: 104 }}>Action</TableCell>
                  <TableCell sx={{ width: 48 }} />
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map(({ rule, idx }, vIdx) => (
                  <Fragment key={idx}>
                    <TableRow sx={errors[vIdx] ? { '& td': { borderBottom: 'none' } } : undefined}>
                      <TableCell>
                        <TextField
                          size="small"
                          fullWidth
                          value={rule.name}
                          onChange={(e) =>
                            updateRule(idx, { name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })
                          }
                          slotProps={{ htmlInput: { 'aria-label': 'Name' } }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          fullWidth
                          type="number"
                          value={String(rule.priority)}
                          onChange={(e) => updateRule(idx, { priority: Number(e.target.value) || 100 })}
                          slotProps={{ htmlInput: { 'aria-label': 'Priority' } }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          select
                          size="small"
                          fullWidth
                          value={rule.protocol}
                          onChange={(e) => updateRule(idx, { protocol: (e.target.value as Protocol) ?? 'tcp' })}
                          slotProps={{ select: { SelectDisplayProps: { 'aria-label': 'Protocol' } } }}
                        >
                          <MenuItem value="tcp">tcp</MenuItem>
                          <MenuItem value="udp">udp</MenuItem>
                          <MenuItem value="icmp">icmp</MenuItem>
                          <MenuItem value="*">any (*)</MenuItem>
                        </TextField>
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          fullWidth
                          value={rule.source_address_prefix}
                          onChange={(e) => updateRule(idx, { source_address_prefix: e.target.value })}
                          placeholder="* / CIDR / VnetLocal"
                          slotProps={{ htmlInput: { 'aria-label': 'Source' } }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          fullWidth
                          value={rule.source_port_range}
                          onChange={(e) => updateRule(idx, { source_port_range: e.target.value })}
                          placeholder="* / 443 / 1024-65535"
                          slotProps={{ htmlInput: { 'aria-label': 'Source port' } }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          fullWidth
                          value={rule.destination_address_prefix}
                          onChange={(e) => updateRule(idx, { destination_address_prefix: e.target.value })}
                          placeholder="* / CIDR / VnetLocal"
                          slotProps={{ htmlInput: { 'aria-label': 'Destination' } }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          fullWidth
                          value={rule.destination_port_range}
                          onChange={(e) => updateRule(idx, { destination_port_range: e.target.value })}
                          placeholder="* / 443 / 1024-65535"
                          slotProps={{ htmlInput: { 'aria-label': 'Destination port' } }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          select
                          size="small"
                          fullWidth
                          value={rule.action}
                          onChange={(e) => updateRule(idx, { action: (e.target.value as Action) ?? 'allow' })}
                          slotProps={{ select: { SelectDisplayProps: { 'aria-label': 'Action' } } }}
                        >
                          <MenuItem value="allow">allow</MenuItem>
                          <MenuItem value="deny">deny</MenuItem>
                        </TextField>
                      </TableCell>
                      <TableCell>
                        <IconButton size="small" aria-label="Remove rule" onClick={() => removeRule(idx)}>
                          <Trash2 size={18} />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                    {errors[vIdx] && (
                      <TableRow>
                        <TableCell colSpan={9} sx={{ pt: 0 }}>
                          <Typography variant="caption" color="error">
                            {errors[vIdx]}
                          </Typography>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}

        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          Lower priority numbers evaluate first. Use <code>*</code> for any. Use a CIDR
          like <code>10.0.0.0/8</code> or the special value <code>VnetLocal</code> for
          the parent VNet&apos;s address space.
        </Typography>
      </CardContent>
    </Card>
  );
}

// ─── Attachments tab ──────────────────────────────────────────────────────────

function AttachmentsTab({ nsg, tenantId, projectId }: { nsg: NSG; tenantId: string; projectId: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirmDialog = useConfirmDialog();

  const [pickedVnetId, setPickedVnetId] = useState('');
  const [pickedSubnetId, setPickedSubnetId] = useState('');

  const vnetsQuery = useQuery({
    queryKey: ['vnets', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets', {
        params: { path: { tenant_id: tenantId, project_id: projectId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as VNet[];
    },
  });

  const subnetsQuery = useQuery({
    queryKey: ['subnets', tenantId, projectId, pickedVnetId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(pickedVnetId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets', {
        params: { path: { tenant_id: tenantId, project_id: projectId, vnet_id: pickedVnetId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Subnet[];
    },
  });

  // Need ALL subnets across all VNets for the existing-attachments display.
  // Lazy: ask for them on demand (one VNet's subnets at a time isn't enough
  // because attachments list contains subnet IDs from any VNet). For now, just
  // show the subnet UUID if we don't have it cached.
  const allSubnetsByVnet = useQuery({
    queryKey: ['all-subnets', tenantId, projectId],
    queryFn: async () => {
      const vnets = vnetsQuery.data ?? [];
      const out: Subnet[] = [];
      for (const v of vnets) {
        const { data } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets', {
          params: { path: { tenant_id: tenantId, project_id: projectId, vnet_id: v.id } },
        });
        if (data) out.push(...((data ?? []) as Subnet[]));
      }
      return out;
    },
    enabled: (vnetsQuery.data?.length ?? 0) > 0,
  });
  const subnetById = new Map((allSubnetsByVnet.data ?? []).map((s) => [s.id, s]));
  const vnetById = new Map((vnetsQuery.data ?? []).map((v) => [v.id, v]));

  const attachMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups/{sg_id}/attachments', {
        params: { path: { tenant_id: tenantId, project_id: projectId, sg_id: nsg.id } },
        body: { target_type: 'subnet', target_id: pickedSubnetId } as never,
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Subnet attached');
      queryClient.invalidateQueries({ queryKey: ['nsg', tenantId, projectId, nsg.id] });
      setPickedVnetId('');
      setPickedSubnetId('');
    },
    onError: (e: Error) => toast.error(`Attach failed: ${e.message}`),
  });

  const detachMutation = useMutation({
    mutationFn: async (attachmentId: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/security-groups/{sg_id}/attachments/{attachment_id}', {
        params: { path: { tenant_id: tenantId, project_id: projectId, sg_id: nsg.id, attachment_id: attachmentId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Detached');
      queryClient.invalidateQueries({ queryKey: ['nsg', tenantId, projectId, nsg.id] });
    },
    onError: (e: Error) => toast.error(`Detach failed: ${e.message}`),
  });

  // Filter candidate subnets to ACTIVE and not already attached.
  const attachedIds = new Set((nsg.attachments ?? []).map((a) => a.target_id));
  const candidateSubnets = (subnetsQuery.data ?? []).filter(
    (s) => s.status === 'ACTIVE' && !attachedIds.has(s.id)
  );

  return (
    <Card>
      <CardContent>
        <Box sx={{ mb: 2 }}>
          <CardHeading>Attachments</CardHeading>
        </Box>

        {(nsg.attachments ?? []).length === 0 ? (
          <Box sx={emptyBoxSx}>
            <Typography variant="body2">
              Not attached to any subnet yet. Attach to a subnet to apply these rules to its
              traffic.
            </Typography>
          </Box>
        ) : (
          <Table size="small" aria-label="Attachments">
            <TableHead>
              <TableRow>
                <TableCell>VNet</TableCell>
                <TableCell>Subnet</TableCell>
                <TableCell>CIDR</TableCell>
                <TableCell>Attached</TableCell>
                <TableCell sx={{ width: 40 }} />
              </TableRow>
            </TableHead>
            <TableBody>
              {(nsg.attachments ?? []).map((a) => {
                const s = subnetById.get(a.target_id);
                const v = s ? vnetById.get(s.vnet_id) : null;
                return (
                  <TableRow key={a.id}>
                    <TableCell>{v?.name ?? '—'}</TableCell>
                    <TableCell>{s?.name ?? a.target_id}</TableCell>
                    <TableCell sx={{ fontFamily: 'monospace' }}>{s?.cidr ?? '—'}</TableCell>
                    <TableCell sx={{ color: 'text.secondary' }}>{fmtDate(a.created_at)}</TableCell>
                    <TableCell>
                      <IconButton
                        size="small"
                        aria-label="Detach"
                        onClick={async () => {
                          const ok = await confirmDialog({
                            title: 'Detach subnet?',
                            body: `Remove the association between "${s?.name ?? a.target_id}" and this security group. Rules will no longer apply to that subnet.`,
                            confirmLabel: 'Detach',
                            destructive: true,
                          });
                          if (ok) detachMutation.mutate(a.id);
                        }}
                        disabled={detachMutation.isPending}
                      >
                        <Trash2 size={18} />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end', mt: 3 }}>
          <Box sx={{ flex: 1 }}>
            <SelectField
              label="VNet"
              value={pickedVnetId}
              onChange={(value) => {
                setPickedVnetId(value);
                setPickedSubnetId('');
              }}
              placeholder={vnetsQuery.isLoading ? 'Loading…' : 'Select a VNet'}
              options={(vnetsQuery.data ?? [])
                .filter((v) => v.status === 'ACTIVE')
                .map((v) => ({ value: v.id, label: v.name }))}
            />
          </Box>
          <Box sx={{ flex: 1 }}>
            <SelectField
              label="Subnet"
              value={pickedSubnetId}
              onChange={setPickedSubnetId}
              placeholder={
                !pickedVnetId
                  ? 'Pick a VNet first'
                  : candidateSubnets.length === 0
                  ? 'No eligible subnets'
                  : 'Select a subnet'
              }
              options={candidateSubnets.map((s) => ({ value: s.id, label: `${s.name} (${s.cidr})` }))}
              disabled={!pickedVnetId}
            />
          </Box>
          <Button
            variant="contained"
            onClick={() => attachMutation.mutate()}
            disabled={!pickedSubnetId || attachMutation.isPending}
          >
            {attachMutation.isPending ? 'Attaching…' : 'Attach'}
          </Button>
        </Stack>
      </CardContent>
    </Card>
  );
}
