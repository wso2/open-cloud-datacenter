import {
  Box,
  Button,
  Card,
  CardActionArea,
  DrawerPanel,
  FormControlLabel,
  FormLabel,
  IconButton,
  Radio,
  RadioGroup,
  Slider,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Container, Pencil, Plus, Trash2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import SubnetCreateDrawer from './SubnetCreateDrawer';
import VnetCreateDrawer from './VnetCreateDrawer';
import { ReviewSummary } from './wizard/ReviewSummary';
import { useCreateWizard, type ValidationIssue } from './wizard/useCreateWizard';
import { SelectField } from './form/SelectField';
import { CreateNewLink } from './form/CreateNewLink';
import { useToast } from './toast/useToast';
import { SizeCardGrid, WorkerPoolForm } from './workerPool/WorkerPoolForm';
import {
  defaultWorkerPoolFormValue,
  workerPoolFormIsValid,
  type WorkerPoolFormValue,
} from './workerPool/workerPoolTypes';
import { useRadioGroupKeys } from './form/useRadioGroupKeys';

// ── Constants ─────────────────────────────────────────────────────────────────

const SIZES = [
  { id: 'small', label: 'Small', specs: '2 vCPU · 4 GB RAM · 40 GB disk' },
  { id: 'medium', label: 'Medium', specs: '4 vCPU · 8 GB RAM · 40 GB disk' },
  { id: 'large', label: 'Large', specs: '8 vCPU · 16 GB RAM · 80 GB disk' },
  { id: 'xlarge', label: 'X-Large', specs: '16 vCPU · 32 GB RAM · 160 GB disk' },
] as const;

type Size = (typeof SIZES)[number]['id'];

const SYSTEM_COUNTS = [
  { value: 1, label: '1 node', hint: 'Development / non-HA' },
  { value: 3, label: '3 nodes', hint: 'High availability (recommended)' },
  { value: 5, label: '5 nodes', hint: 'Large HA' },
] as const;

type SystemCount = 1 | 3 | 5;

const K8S_VERSIONS = [
  { value: 'v1.33.10+rke2r3', label: 'Kubernetes 1.33.10 (recommended)' },
  { value: 'v1.30.5+rke2r1', label: 'Kubernetes 1.30.5' },
  { value: 'v1.29.9+rke2r1', label: 'Kubernetes 1.29.9' },
] as const;

const STEP_BASICS = 'basics';
const STEP_SYSTEM = 'system';
const STEP_WORKERS = 'workers';
const STEP_IMAGE_NET = 'image-net';

const MAX_WORKER_POOLS = 10;

// ── Local types ───────────────────────────────────────────────────────────────

interface Image {
  id: string;
  display_name: string;
  namespace: string;
  /** The image's state in the queried zone; only a ready image can be used. */
  status: 'pending' | 'importing' | 'ready' | 'failed' | 'unknown';
}

interface Network {
  id: string;
  display_name: string;
  namespace: string;
}

interface VNet {
  id: string;
  name: string;
  status: string;
  address_space: string[];
  region: string;
  zone: string;
}

interface Subnet {
  id: string;
  vnet_id: string;
  name: string;
  cidr: string;
  status: string;
}

interface CreateResponse {
  resource: { id: string; name: string };
  note: string;
}

export interface ClusterCreateResult {
  clusterId: string;
  clusterName: string;
}

interface ClusterCreateDrawerProps {
  open: boolean;
  onClose: () => void;
  onCreated: (result: ClusterCreateResult) => void;
}

interface WorkerPoolEntry {
  id: string;
  form: WorkerPoolFormValue;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function localId() {
  return Math.random().toString(36).slice(2);
}

function poolSummary(form: WorkerPoolFormValue): string {
  const sizeLabel = { small: 'Small', medium: 'Medium', large: 'Large', xlarge: 'X-Large' }[
    form.size
  ];
  const parts = [`${sizeLabel} · ${form.count} node${form.count !== 1 ? 's' : ''}`];
  if (form.diskOverride) parts.push(`${form.diskGb} GB disk`);
  if (form.taints.length > 0)
    parts.push(`${form.taints.length} taint${form.taints.length !== 1 ? 's' : ''}`);
  if (form.labels.length > 0)
    parts.push(`${form.labels.length} label${form.labels.length !== 1 ? 's' : ''}`);
  return parts.join(' · ');
}

const sysCpuPerNode: Record<Size, number> = { small: 2, medium: 4, large: 8, xlarge: 16 };
const sysRamPerNode: Record<Size, number> = { small: 4, medium: 8, large: 16, xlarge: 32 };

// ── Component ─────────────────────────────────────────────────────────────────

export default function ClusterCreateDrawer({
  open,
  onClose,
  onCreated,
}: ClusterCreateDrawerProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  // Stable ref so mutation callbacks can call wizard.reset() even though the
  // wizard object is declared later in the render body.
  const wizardResetRef = useRef<() => void>(() => undefined);

  // ── Form state ────────────────────────────────────────────────────────────

  const [name, setName] = useState('');
  const [sysSize, setSysSize] = useState<Size>('large');
  const [sysCount, setSysCount] = useState<SystemCount>(3);
  const sysCountRadio = useRadioGroupKeys(SYSTEM_COUNTS.map((c) => c.value), sysCount, setSysCount);
  const [sysDiskOverride, setSysDiskOverride] = useState(false);
  const [sysDiskGb, setSysDiskGb] = useState(80);
  const [workerPools, setWorkerPools] = useState<WorkerPoolEntry[]>([]);
  const [inlineFormMode, setInlineFormMode] = useState<null | 'new' | string>(null);
  const [inlineFormValue, setInlineFormValue] = useState<WorkerPoolFormValue>(
    defaultWorkerPoolFormValue,
  );
  const [inlineFormShowErrors, setInlineFormShowErrors] = useState(false);
  const [imageId, setImageId] = useState<string>('');
  const [networkMode, setNetworkMode] = useState<'vpc' | 'legacy'>('vpc');
  const [networkId, setNetworkId] = useState<string>('');
  const [vnetId, setVnetId] = useState<string>('');
  const [subnetId, setSubnetId] = useState<string>('');
  const [k8sVersion, setK8sVersion] = useState<string>(K8S_VERSIONS[0].value);
  const [createVnetOpen, setCreateVnetOpen] = useState(false);
  const [createSubnetOpen, setCreateSubnetOpen] = useState(false);

  // ── Data fetching ─────────────────────────────────────────────────────────

  const networksQuery = useQuery({
    queryKey: ['networks', tenantId],
    enabled: open && networkMode === 'legacy' && Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/networks', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Network[];
    },
  });

  const vnetsQuery = useQuery({
    queryKey: ['vnets', tenantId, projectId],
    enabled: open && networkMode === 'vpc' && Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets',
        { params: { path: { tenant_id: tenantId!, project_id: projectId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as VNet[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as VNet[] | undefined;
      return data?.some((v) => v.status === 'PENDING') ? 3000 : false;
    },
  });

  // Image states come from the zone the resource will run in: the selected
  // VNet's zone, else (legacy networks, or no VNet picked yet) the local one.
  const imageVnet =
    networkMode === 'vpc' ? vnetsQuery.data?.find((v) => v.id === vnetId) : undefined;
  const imagesQuery = useQuery({
    queryKey: ['images', tenantId, imageVnet?.region, imageVnet?.zone],
    enabled: open && Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/images', {
        params: {
          path: { tenant_id: tenantId! },
          query: imageVnet ? { region: imageVnet.region, zone: imageVnet.zone } : undefined,
        },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Image[];
    },
    // Poll while an image is still on its way, so it becomes selectable
    // without reopening the drawer.
    refetchInterval: (query) => {
      const data = query.state.data as Image[] | undefined;
      return data?.some((i) => i.status === 'pending' || i.status === 'importing') ? 15000 : false;
    },
  });

  const subnetsQuery = useQuery({
    queryKey: ['subnets', tenantId, projectId, vnetId],
    enabled:
      open &&
      networkMode === 'vpc' &&
      Boolean(tenantId) &&
      Boolean(projectId) &&
      Boolean(vnetId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets',
        {
          params: {
            path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId },
          },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Subnet[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as Subnet[] | undefined;
      return data?.some((s) => s.status === 'PENDING') ? 3000 : false;
    },
  });

  // ── Mutation ──────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: async () => {
      const systemPool: Record<string, unknown> = { size: sysSize, count: sysCount };
      if (sysDiskOverride) systemPool.disk_gb = sysDiskGb;

      const body: Record<string, unknown> = {
        name,
        k8s_version: k8sVersion,
        image_name: imageId,
        system_pool: systemPool,
      };

      if (workerPools.length > 0) {
        body.worker_pools = workerPools.map(({ form }) => {
          const labelMap: Record<string, string> = {};
          for (const { key, value } of form.labels) {
            if (key) labelMap[key] = value;
          }
          const pool: Record<string, unknown> = {
            name: form.name,
            size: form.size,
            count: form.count,
            taints: form.taints,
            labels: labelMap,
          };
          if (form.diskOverride) pool.disk_gb = form.diskGb;
          return pool;
        });
      }

      if (networkMode === 'vpc') {
        body.vnet_id = vnetId;
        body.subnet_id = subnetId;
      } else {
        body.network_name = networkId;
      }

      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId! } },
          body: body as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as CreateResponse;
    },
    onSuccess: (resp) => {
      queryClient.invalidateQueries({ queryKey: ['clusters', tenantId, projectId] });
      onCreated({ clusterId: resp.resource.id, clusterName: resp.resource.name });
      resetFormState();
      wizardResetRef.current();
      onClose();
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  // ── Reset ─────────────────────────────────────────────────────────────────

  // Resets form state only — wizard navigation is reset separately via
  // wizard.reset() at call sites, because wizard is declared after this
  // function in the render body.
  const resetFormState = () => {
    setName('');
    setSysSize('large');
    setSysCount(3);
    setSysDiskOverride(false);
    setSysDiskGb(80);
    setImageId('');
    setNetworkMode('vpc');
    setNetworkId('');
    setVnetId('');
    setSubnetId('');
    setK8sVersion(K8S_VERSIONS[0].value);
    setWorkerPools([]);
    setInlineFormMode(null);
    setInlineFormValue(defaultWorkerPoolFormValue());
    setInlineFormShowErrors(false);
  };

  // ── Worker pool inline form helpers ───────────────────────────────────────

  const takenNames = (editingId?: string) =>
    workerPools.filter((p) => p.id !== editingId).map((p) => p.form.name);

  const openAddForm = () => {
    setInlineFormValue(defaultWorkerPoolFormValue());
    setInlineFormShowErrors(false);
    setInlineFormMode('new');
  };

  const openEditForm = (entry: WorkerPoolEntry) => {
    setInlineFormValue({ ...entry.form });
    setInlineFormShowErrors(false);
    setInlineFormMode(entry.id);
  };

  const cancelInlineForm = () => {
    setInlineFormMode(null);
    setInlineFormShowErrors(false);
  };

  const commitInlineForm = () => {
    const editingId = inlineFormMode === 'new' ? undefined : (inlineFormMode as string);
    const existing = takenNames(editingId);
    if (!workerPoolFormIsValid(inlineFormValue, existing)) {
      setInlineFormShowErrors(true);
      return;
    }
    if (inlineFormMode === 'new') {
      setWorkerPools((prev) => [...prev, { id: localId(), form: inlineFormValue }]);
    } else {
      setWorkerPools((prev) =>
        prev.map((p) => (p.id === inlineFormMode ? { ...p, form: inlineFormValue } : p)),
      );
    }
    setInlineFormMode(null);
    setInlineFormShowErrors(false);
  };

  const removePool = (id: string) => {
    setWorkerPools((prev) => prev.filter((p) => p.id !== id));
    if (inlineFormMode === id) setInlineFormMode(null);
  };

  // ── Derived / validation ──────────────────────────────────────────────────

  const selectedSysSize = SIZES.find((s) => s.id === sysSize)!;
  // A selection counts only while it is ready in the destination zone, whose
  // image list changes with the VNet.
  const selectedImage = imagesQuery.data?.find((i) => i.id === imageId && i.status === 'ready');
  const selectedNetwork = networksQuery.data?.find((n) => n.id === networkId);
  const selectedVnet = vnetsQuery.data?.find((v) => v.id === vnetId);
  const selectedSubnet = subnetsQuery.data?.find((s) => s.id === subnetId);
  const vnets = vnetsQuery.data ?? [];
  const subnets = subnetsQuery.data ?? [];
  const selectedVersion = K8S_VERSIONS.find((v) => v.value === k8sVersion);

  const nameValid = /^[a-z][a-z0-9-]{2,30}$/.test(name);
  const atMaxWorkerPools = workerPools.length >= MAX_WORKER_POOLS;

  const networkReady =
    networkMode === 'vpc'
      ? Boolean(vnetId) &&
        Boolean(subnetId) &&
        selectedVnet?.status === 'ACTIVE' &&
        selectedSubnet?.status === 'ACTIVE'
      : Boolean(networkId);

  const validationIssues: ValidationIssue[] = [];
  if (!nameValid)
    validationIssues.push({ message: 'Cluster name is missing or invalid', targetStep: STEP_BASICS });
  if (!sysSize || ![1, 3, 5].includes(sysCount))
    validationIssues.push({ message: 'System pool configuration is incomplete', targetStep: STEP_SYSTEM });
  if (!selectedImage)
    validationIssues.push({
      message: imageId ? "The selected image isn't ready in this zone" : 'No image selected',
      targetStep: STEP_IMAGE_NET,
    });
  if (!k8sVersion)
    validationIssues.push({ message: 'No Kubernetes version selected', targetStep: STEP_IMAGE_NET });
  if (!networkReady)
    validationIssues.push({
      message:
        networkMode === 'vpc'
          ? 'VNet and subnet must both be Active'
          : 'No bridge network selected',
      targetStep: STEP_IMAGE_NET,
    });
  if (inlineFormMode !== null)
    validationIssues.push({ message: 'Worker pool form has unsaved changes', targetStep: STEP_WORKERS });

  // ── Review summary content ────────────────────────────────────────────────

  const reviewSummaryContent = (
    <>
      <ReviewSummary
        rows={[
          { key: 'Name', value: name || '—' },
          { key: 'K8s version', value: selectedVersion?.label ?? k8sVersion },
          { key: 'System pool size', value: `${selectedSysSize.label} · ${selectedSysSize.specs}` },
          {
            key: 'System pool count',
            value: `${sysCount} node${sysCount !== 1 ? 's' : ''} ${
              sysCount === 1 ? '(dev)' : sysCount === 3 ? '(HA)' : '(large HA)'
            }`,
          },
          {
            key: 'System disk',
            value: `${sysDiskGb} GB per node`,
            hidden: !sysDiskOverride,
          },
          { key: 'Image', value: selectedImage?.display_name ?? (imageId || '—') },
          ...(networkMode === 'vpc'
            ? [
                { key: 'VNet', value: selectedVnet?.name ?? (vnetId || '—') },
                {
                  key: 'Subnet',
                  value: selectedSubnet
                    ? `${selectedSubnet.name} (${selectedSubnet.cidr})`
                    : (subnetId || '—'),
                },
              ]
            : [
                {
                  key: 'Bridge network',
                  value: selectedNetwork?.display_name ?? (networkId || '—'),
                },
              ]),
          {
            key: 'Worker pools',
            value:
              workerPools.length === 0
                ? 'None — add after cluster is Active'
                : `${workerPools.length} pool${workerPools.length !== 1 ? 's' : ''}`,
          },
        ]}
      />

      {workerPools.length > 0 && (
        <Table size="small" aria-label="Worker pools">
          <TableHead>
            <TableRow>
              {['Name', 'Size', 'Count', 'Disk', 'Taints', 'Labels'].map((h) => (
                <TableCell key={h} sx={{ color: 'text.secondary', fontWeight: 400 }}>
                  {h}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {workerPools.map(({ id, form }) => {
              const sizeEntry = SIZES.find((s) => s.id === form.size);
              return (
                <TableRow key={id}>
                  <TableCell>{form.name}</TableCell>
                  <TableCell>{sizeEntry?.label ?? form.size}</TableCell>
                  <TableCell>{form.count}</TableCell>
                  <TableCell>{form.diskOverride ? `${form.diskGb} GB` : 'default'}</TableCell>
                  <TableCell>
                    {form.taints.length > 0
                      ? `${form.taints.length} taint${form.taints.length !== 1 ? 's' : ''}`
                      : '—'}
                  </TableCell>
                  <TableCell>
                    {form.labels.length > 0
                      ? `${form.labels.length} label${form.labels.length !== 1 ? 's' : ''}`
                      : '—'}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </>
  );

  const vnetLabel = (v: VNet) =>
    `${v.name} (${v.address_space.join(', ')})${v.status === 'ACTIVE' ? '' : ' (provisioning…)'}`;
  const subnetLabel = (s: Subnet) =>
    `${s.name} (${s.cidr})${s.status === 'ACTIVE' ? '' : ' (provisioning…)'}`;

  // Neutral explanatory panel at the top of the system and worker pool steps.
  const infoBoxSx = {
    p: 1.5,
    border: 1,
    borderColor: 'divider',
    borderRadius: 1,
    bgcolor: 'action.hover',
  } as const;

  // The bordered panel that holds the add/edit worker pool form.
  const inlineFormSx = {
    p: 2,
    border: 1,
    borderColor: 'primary.main',
    borderRadius: 1,
  } as const;

  const inlineFormActions = (saveLabel: string) => (
    <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end', mt: 2 }}>
      <Button variant="text" size="small" onClick={cancelInlineForm}>
        Cancel
      </Button>
      <Button variant="contained" size="small" onClick={commitInlineForm}>
        {saveLabel}
      </Button>
    </Stack>
  );

  // ── Wizard ────────────────────────────────────────────────────────────────

  const wizard = useCreateWizard({
    steps: [
      {
        id: STEP_BASICS,
        title: 'Basics',
        content: (
          <TextField
            label="Name"
            labelPlacement="top"
            required
            fullWidth
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            placeholder="e.g. web-cluster-prod"
            error={Boolean(name) && !nameValid}
            helperText={
              name && !nameValid
                ? 'Must start with a letter; lowercase letters, numbers, hyphens only; 3-32 chars.'
                : 'Lowercase letters, numbers and hyphens. 3-32 chars. Unique within the project.'
            }
          />
        ),
      },
      {
        id: STEP_SYSTEM,
        title: 'System pool',
        content: (
          <>
            <Box sx={infoBoxSx}>
              <Typography variant="body2" color="text.secondary">
                The <strong>system node pool</strong> runs the cluster&apos;s control plane and
                etcd. User workloads do not schedule here. Use 3 or 5 nodes for high availability.
              </Typography>
            </Box>

            <SizeCardGrid
              label="System node size"
              info="Each node in the system pool uses this size profile."
              value={sysSize}
              onChange={setSysSize}
            />

            <Box>
              <FormLabel component="div" required id="cluster-system-count" sx={{ mb: 1 }}>
                System node count
              </FormLabel>
              <Box
                role="radiogroup"
                aria-labelledby="cluster-system-count"
                sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 1.5 }}
              >
                {SYSTEM_COUNTS.map((c, i) => {
                  const selected = sysCount === c.value;
                  return (
                    <Card
                      key={c.value}
                      variant="outlined"
                      sx={{
                        borderColor: selected ? 'primary.main' : 'divider',
                        bgcolor: selected ? 'action.selected' : 'background.paper',
                      }}
                    >
                      <CardActionArea
                        {...sysCountRadio(i)}
                        onClick={() => setSysCount(c.value)}
                        sx={{ p: 1.5, height: '100%', textAlign: 'center' }}
                      >
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {c.label}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {c.hint}
                        </Typography>
                      </CardActionArea>
                    </Card>
                  );
                })}
              </Box>
              <Typography variant="caption" color="text.secondary">
                etcd quorum requires 1 (dev/test), 3 (HA), or 5 (large HA) nodes.
              </Typography>
            </Box>

            <Box>
              <FormLabel component="div" id="cluster-system-disk">
                Override disk size per node
              </FormLabel>
              <FormControlLabel
                control={
                  <Switch
                    checked={sysDiskOverride}
                    onChange={(e) => setSysDiskOverride(e.target.checked)}
                  />
                }
                label={sysDiskOverride ? 'Custom disk size' : 'Use size default'}
              />
              {sysDiskOverride && (
                <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mt: 1 }}>
                  <Slider
                    min={40}
                    max={500}
                    step={10}
                    value={sysDiskGb}
                    onChange={(_e, v) => setSysDiskGb(v as number)}
                    aria-labelledby="cluster-system-disk"
                    sx={{ flex: 1 }}
                  />
                  <Typography variant="body2" sx={{ minWidth: 80, fontWeight: 600 }}>
                    {sysDiskGb} GB
                  </Typography>
                </Stack>
              )}
            </Box>

            <Typography variant="body2" color="text.secondary">
              {sysCount} × {selectedSysSize.label} = {sysCpuPerNode[sysSize] * sysCount} vCPU ·{' '}
              {sysRamPerNode[sysSize] * sysCount} GB RAM
              {sysDiskOverride ? ` · ${sysDiskGb} GB disk per node` : ''}
            </Typography>
          </>
        ),
      },
      {
        id: STEP_WORKERS,
        title: 'Worker pools',
        content: (
          <>
            <Box sx={infoBoxSx}>
              <Typography variant="body2" color="text.secondary">
                <strong>Worker pools</strong> run your workloads. Add one or more now, or skip and
                add them later from the cluster&apos;s Node pools tab once the cluster is Active.
              </Typography>
            </Box>

            {workerPools.length > 0 && (
              <Stack spacing={1}>
                {workerPools.map((entry) => {
                  const isEditing = inlineFormMode === entry.id;
                  if (isEditing) {
                    return (
                      <Box key={entry.id} sx={inlineFormSx}>
                        <Typography variant="body2" sx={{ fontWeight: 600, mb: 2 }}>
                          Edit worker pool &quot;{entry.form.name}&quot;
                        </Typography>
                        <WorkerPoolForm
                          value={inlineFormValue}
                          onChange={(patch) =>
                            setInlineFormValue((prev) => ({ ...prev, ...patch }))
                          }
                          existingNames={takenNames(entry.id)}
                          showErrors={inlineFormShowErrors}
                        />
                        {inlineFormActions('Save')}
                      </Box>
                    );
                  }
                  return (
                    <Stack
                      key={entry.id}
                      direction="row"
                      sx={{
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        p: 1.5,
                        border: 1,
                        borderColor: 'divider',
                        borderRadius: 1,
                        bgcolor: 'background.paper',
                      }}
                    >
                      <Box>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {entry.form.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {poolSummary(entry.form)}
                        </Typography>
                      </Box>
                      <Stack direction="row" spacing={0.5}>
                        <IconButton
                          size="small"
                          aria-label={`Edit ${entry.form.name}`}
                          onClick={() => openEditForm(entry)}
                          disabled={inlineFormMode !== null}
                        >
                          <Pencil size={18} />
                        </IconButton>
                        <IconButton
                          size="small"
                          aria-label={`Remove ${entry.form.name}`}
                          onClick={() => removePool(entry.id)}
                        >
                          <Trash2 size={18} />
                        </IconButton>
                      </Stack>
                    </Stack>
                  );
                })}
              </Stack>
            )}

            {inlineFormMode === 'new' && (
              <Box sx={inlineFormSx}>
                <Typography variant="body2" sx={{ fontWeight: 600, mb: 2 }}>
                  New worker pool
                </Typography>
                <WorkerPoolForm
                  value={inlineFormValue}
                  onChange={(patch) => setInlineFormValue((prev) => ({ ...prev, ...patch }))}
                  existingNames={takenNames()}
                  showErrors={inlineFormShowErrors}
                />
                {inlineFormActions('Add pool')}
              </Box>
            )}

            {inlineFormMode === null && (
              <Box>
                <Button
                  variant="outlined"
                  startIcon={<Plus size={16} />}
                  onClick={openAddForm}
                  disabled={atMaxWorkerPools}
                >
                  {atMaxWorkerPools
                    ? 'Maximum 10 worker pools reached'
                    : workerPools.length === 0
                      ? 'Add worker pool'
                      : 'Add another worker pool'}
                </Button>
              </Box>
            )}

            {workerPools.length === 0 && inlineFormMode === null && (
              <Typography variant="body2" color="text.secondary">
                No worker pools added. The cluster will have a system pool only.
              </Typography>
            )}
          </>
        ),
      },
      {
        id: STEP_IMAGE_NET,
        title: 'Image & Network',
        content: (
          <>
            <SelectField
              label="Kubernetes version"
              required
              value={k8sVersion}
              onChange={setK8sVersion}
              options={K8S_VERSIONS.map((v) => ({ value: v.value, label: v.label }))}
            />
            <SelectField
              label="Image"
              required
              helperText="Base OS image for every node."
              placeholder={
                imagesQuery.isLoading
                  ? 'Loading images…'
                  : (imagesQuery.data ?? []).some((i) => i.status === 'ready')
                    ? 'Select an image'
                    : 'No images ready yet'
              }
              value={selectedImage ? imageId : ''}
              onChange={setImageId}
              options={(imagesQuery.data ?? [])
                .filter((i) => i.status === 'ready')
                .map((i) => ({ value: i.id, label: i.display_name }))}
            />
            <Box>
              <FormLabel component="div" required id="cluster-network-mode">
                Network
              </FormLabel>
              <RadioGroup
                row
                aria-labelledby="cluster-network-mode"
                value={networkMode}
                onChange={(e) => setNetworkMode(e.target.value as 'vpc' | 'legacy')}
              >
                <FormControlLabel value="vpc" control={<Radio />} label="VPC (recommended)" />
                <FormControlLabel value="legacy" control={<Radio />} label="Legacy bridge network" />
              </RadioGroup>
              <Typography variant="caption" color="text.secondary">
                Where do the cluster nodes live in the network?
              </Typography>
            </Box>

            {networkMode === 'vpc' && (
              <>
                <Box>
                  <SelectField
                    label="VNet"
                    required
                    helperText="Pick the virtual network the cluster nodes join. Freshly-created VNets show as provisioning until ready."
                    placeholder={
                      vnetsQuery.isLoading
                        ? 'Loading VNets…'
                        : vnets.length === 0
                          ? 'No VNets yet — use Create new below'
                          : 'Select a VNet'
                    }
                    value={vnetId}
                    onChange={(v) => {
                      setVnetId(v);
                      setSubnetId('');
                    }}
                    options={vnets.map((v) => ({ value: v.id, label: vnetLabel(v) }))}
                  />
                  <CreateNewLink onClick={() => setCreateVnetOpen(true)} />
                </Box>
                <Box>
                  <SelectField
                    label="Subnet"
                    required
                    helperText="Nodes get an IP from this subnet's CIDR. Freshly-created subnets show as provisioning until ready."
                    placeholder={
                      !vnetId
                        ? 'Pick a VNet first'
                        : selectedVnet?.status !== 'ACTIVE'
                          ? 'Waiting for VNet to be Active…'
                          : subnetsQuery.isLoading
                            ? 'Loading subnets…'
                            : subnets.length === 0
                              ? 'No subnets yet — use Create new below'
                              : 'Select a subnet'
                    }
                    value={subnetId}
                    onChange={setSubnetId}
                    disabled={!vnetId || selectedVnet?.status !== 'ACTIVE'}
                    options={subnets.map((s) => ({ value: s.id, label: subnetLabel(s) }))}
                  />
                  <CreateNewLink
                    onClick={() => setCreateSubnetOpen(true)}
                    disabled={!vnetId || selectedVnet?.status !== 'ACTIVE'}
                  />
                </Box>
              </>
            )}

            {networkMode === 'legacy' && (
              <SelectField
                label="Bridge network"
                required
                helperText="Pre-provisioned bridge networks. Most new clusters should use a VPC instead."
                placeholder={networksQuery.isLoading ? 'Loading networks…' : 'Select a network'}
                value={networkId}
                onChange={setNetworkId}
                options={(networksQuery.data ?? []).map((n) => ({ value: n.id, label: n.display_name }))}
              />
            )}
          </>
        ),
      },
    ],
    issues: validationIssues,
    reviewSummary: reviewSummaryContent,
    onSubmit: () => createMutation.mutate(),
    // onCloseInternal is defined after wizard — safe because it's only
    // called from event handlers, never during synchronous render.
    onCancel: () => onCloseInternal(),
    submitLabel: 'Create cluster',
    submitting: createMutation.isPending,
    submitError: createMutation.isError ? (createMutation.error as Error).message : null,
    extraFooterAction: (goToNext) => (
      <Button variant="text" onClick={goToNext}>
        Skip
      </Button>
    ),
    extraFooterActionStep: 2, // Worker pools step index
  });

  // Keep the ref current every render so mutation callbacks can call it.
  useEffect(() => {
    wizardResetRef.current = wizard.reset;
  });

  // Defined after wizard so it can call wizard.reset().
  const onCloseInternal = () => {
    if (createMutation.isPending) return;
    resetFormState();
    wizard.reset();
    onClose();
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <>
      <DrawerPanel
        open={open}
        onClose={onCloseInternal}
        width={640}
        aria-label="Create Kubernetes cluster"
      >
        <DrawerPanel.Header>
          <DrawerPanel.Title icon={<Container size={20} />}>
            Create Kubernetes cluster
          </DrawerPanel.Title>
          <DrawerPanel.Actions>
            <DrawerPanel.CloseButton />
          </DrawerPanel.Actions>
        </DrawerPanel.Header>
        <DrawerPanel.Body>
          <Typography variant="body2" color="text.secondary">
            Provision a managed Kubernetes cluster. Provisioning is asynchronous and takes ~5
            minutes.
          </Typography>
          {wizard.tabList}
          <Box sx={{ mt: 3 }}>{wizard.stepContent}</Box>
        </DrawerPanel.Body>
        <DrawerPanel.Footer>{wizard.footer}</DrawerPanel.Footer>
      </DrawerPanel>

      <VnetCreateDrawer
        open={createVnetOpen}
        onClose={() => setCreateVnetOpen(false)}
        onCreated={(result) => {
          setVnetId(result.vnetId);
          setSubnetId('');
          setCreateVnetOpen(false);
        }}
      />

      <SubnetCreateDrawer
        open={createSubnetOpen}
        onClose={() => setCreateSubnetOpen(false)}
        onCreated={(result) => {
          setSubnetId(result.subnetId);
          setCreateSubnetOpen(false);
        }}
        vnetId={vnetId}
        vnetAddressSpace={selectedVnet?.address_space ?? []}
      />
    </>
  );
}
