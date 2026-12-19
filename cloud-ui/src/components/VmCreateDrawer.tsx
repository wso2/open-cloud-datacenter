import {
  Alert,
  AlertTitle,
  Box,
  Card,
  CardActionArea,
  DrawerPanel,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Slider,
  Stack,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { KeyRound, Server } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import SubnetCreateDrawer from './SubnetCreateDrawer';
import VnetCreateDrawer from './VnetCreateDrawer';
import { ReviewSummary } from './wizard/ReviewSummary';
import { useCreateWizard, type ValidationIssue } from './wizard/useCreateWizard';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from './PermissionTooltip';
import { SelectField } from './form/SelectField';
import { CreateNewLink } from './form/CreateNewLink';
import { useToast } from './toast/useToast';
import { useRadioGroupKeys } from './form/useRadioGroupKeys';

// ── Constants ─────────────────────────────────────────────────────────────────

const SIZES = [
  { id: 'small', label: 'Small', specs: '2 vCPU · 4 GB RAM · 40 GB disk', desc: 'Light workloads, dev sandboxes' },
  { id: 'medium', label: 'Medium', specs: '4 vCPU · 8 GB RAM · 40 GB disk', desc: 'Standard apps, single-node services' },
  { id: 'large', label: 'Large', specs: '8 vCPU · 16 GB RAM · 80 GB disk', desc: 'API gateways, identity workloads' },
  { id: 'xlarge', label: 'X-Large', specs: '16 vCPU · 32 GB RAM · 160 GB disk', desc: 'Memory-heavy workloads, db nodes' },
] as const;

type Size = (typeof SIZES)[number]['id'];

const STEP_BASICS = 'basics';
const STEP_SIZE = 'size';
const STEP_IMAGE_NET = 'image-net';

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
  private_key: string;
  console_password: string;
  note: string;
}

export interface VmCreateResult {
  vmId: string;
  vmName: string;
  privateKey: string;
  consolePassword: string;
}

interface VmCreateDrawerProps {
  open: boolean;
  onClose: () => void;
  onCreated: (result: VmCreateResult) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function VmCreateDrawer({ open, onClose, onCreated }: VmCreateDrawerProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['network/vnets/write', 'network/subnets/write'], projectId);
  const canCreateVnet = can('network/vnets/write');
  const canCreateSubnet = can('network/subnets/write');

  // Stable ref so mutation callbacks can call wizard.reset() even though the
  // wizard object is declared later in the render body.
  const wizardResetRef = useRef<() => void>(() => undefined);

  // ── Form state ────────────────────────────────────────────────────────────

  const [name, setName] = useState('');
  const [size, setSize] = useState<Size>('medium');
  const sizeRadio = useRadioGroupKeys(SIZES.map((s) => s.id), size, setSize);
  const [diskGb, setDiskGb] = useState(40);
  const [imageId, setImageId] = useState<string>('');
  const [networkMode, setNetworkMode] = useState<'vpc' | 'legacy'>('vpc');
  const [networkId, setNetworkId] = useState<string>('');
  const [vnetId, setVnetId] = useState<string>('');
  const [subnetId, setSubnetId] = useState<string>('');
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

  // Poll while any VNet is PENDING so a freshly-created one flips to ACTIVE
  // without the user refreshing — the "(provisioning…)" suffix disappears
  // on the same render.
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

  // Same auto-refetch trick: poll while any subnet is PENDING.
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
      const body: Record<string, unknown> = {
        name,
        size,
        disk_gb: diskGb,
        image_name: imageId,
      };
      if (networkMode === 'vpc') {
        body.vnet_id = vnetId;
        body.subnet_id = subnetId;
      } else {
        body.network_name = networkId;
      }
      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/virtual-machines',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId! } },
          body: body as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as CreateResponse;
    },
    onSuccess: (resp) => {
      queryClient.invalidateQueries({ queryKey: ['vms', tenantId, projectId] });
      onCreated({
        vmId: resp.resource.id,
        vmName: resp.resource.name,
        privateKey: resp.private_key,
        consolePassword: resp.console_password,
      });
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
    setSize('medium');
    setDiskGb(40);
    setImageId('');
    setNetworkMode('vpc');
    setNetworkId('');
    setVnetId('');
    setSubnetId('');
  };

  // ── Derived / validation ──────────────────────────────────────────────────

  const selectedSize = SIZES.find((s) => s.id === size)!;
  // A selection counts only while it is ready in the destination zone, whose
  // image list changes with the VNet.
  const selectedImage = imagesQuery.data?.find((i) => i.id === imageId && i.status === 'ready');
  const selectedNetwork = networksQuery.data?.find((n) => n.id === networkId);
  const selectedVnet = vnetsQuery.data?.find((v) => v.id === vnetId);
  const selectedSubnet = subnetsQuery.data?.find((s) => s.id === subnetId);
  const vnets = vnetsQuery.data ?? [];
  const subnets = subnetsQuery.data ?? [];

  const nameValid = /^[a-z][a-z0-9-]{2,62}$/.test(name);

  const networkReady =
    networkMode === 'vpc'
      ? Boolean(vnetId) &&
        Boolean(subnetId) &&
        selectedVnet?.status === 'ACTIVE' &&
        selectedSubnet?.status === 'ACTIVE'
      : Boolean(networkId);

  const validationIssues: ValidationIssue[] = [];
  if (!nameValid)
    validationIssues.push({ message: 'VM name is missing or invalid', targetStep: STEP_BASICS });
  if (!size)
    validationIssues.push({ message: 'No size selected', targetStep: STEP_SIZE });
  if (!selectedImage)
    validationIssues.push({
      message: imageId ? "The selected image isn't ready in this zone" : 'No image selected',
      targetStep: STEP_IMAGE_NET,
    });
  if (!networkReady)
    validationIssues.push({
      message:
        networkMode === 'vpc'
          ? 'VNet and subnet must both be Active'
          : 'No bridge network selected',
      targetStep: STEP_IMAGE_NET,
    });

  // ── Review summary content ────────────────────────────────────────────────

  const reviewSummaryContent = (
    <>
      <ReviewSummary
        rows={[
          { key: 'Name', value: name || '—' },
          { key: 'Size', value: `${selectedSize.label} · ${selectedSize.specs}` },
          { key: 'Disk size', value: `${diskGb} GB` },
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
        ]}
      />
      <Alert severity="warning" icon={<KeyRound size={20} />}>
        <AlertTitle>Connection details shown once</AlertTitle>
        After clicking Create, the SSH private key and console password will appear at the top of
        the VMs page. Save them — they cannot be retrieved later.
      </Alert>
    </>
  );

  const vnetLabel = (v: VNet) =>
    `${v.name} (${v.address_space.join(', ')})${v.status === 'ACTIVE' ? '' : ' (provisioning…)'}`;
  const subnetLabel = (s: Subnet) =>
    `${s.name} (${s.cidr})${s.status === 'ACTIVE' ? '' : ' (provisioning…)'}`;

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
            placeholder="e.g. web-server-03"
            error={Boolean(name) && !nameValid}
            helperText={
              name && !nameValid
                ? 'Must start with a letter; only lowercase letters, numbers, hyphens.'
                : 'Lowercase letters, numbers and hyphens. 3-63 chars. Must be unique within the tenant.'
            }
          />
        ),
      },
      {
        id: STEP_SIZE,
        title: 'Size',
        content: (
          <>
            <Box>
              <FormLabel component="div" sx={{ mb: 0.5 }}>
                VM size
              </FormLabel>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                Choose a profile based on your workload.
              </Typography>
              <Box
                role="radiogroup"
                aria-label="VM size"
                sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5 }}
              >
                {SIZES.map((s, i) => {
                  const selected = size === s.id;
                  return (
                    <Card
                      key={s.id}
                      variant="outlined"
                      sx={{
                        borderColor: selected ? 'primary.main' : 'divider',
                        bgcolor: selected ? 'action.selected' : 'background.paper',
                      }}
                    >
                      <CardActionArea
                        {...sizeRadio(i)}
                        onClick={() => setSize(s.id)}
                        sx={{ p: 2 }}
                      >
                        <Typography variant="body1" sx={{ fontWeight: 600 }}>
                          {s.label}
                        </Typography>
                        <Typography variant="body2">{s.specs}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          {s.desc}
                        </Typography>
                      </CardActionArea>
                    </Card>
                  );
                })}
              </Box>
            </Box>
            <Box>
              <FormLabel component="div" id="vm-disk-size">
                Disk size
              </FormLabel>
              <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
                <Slider
                  min={10}
                  max={500}
                  step={10}
                  value={diskGb}
                  onChange={(_e, v) => setDiskGb(v as number)}
                  aria-labelledby="vm-disk-size"
                  sx={{ flex: 1 }}
                />
                <Typography variant="body2" sx={{ minWidth: 60, fontWeight: 600 }}>
                  {diskGb} GB
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary">
                Override the default disk size. 10-500 GB.
              </Typography>
            </Box>
          </>
        ),
      },
      {
        id: STEP_IMAGE_NET,
        title: 'Image & Network',
        content: (
          <>
            <SelectField
              label="Image"
              required
              helperText="Base OS image for the VM."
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
              <FormLabel component="div" required id="vm-network-mode">
                Network
              </FormLabel>
              <RadioGroup
                row
                aria-labelledby="vm-network-mode"
                value={networkMode}
                onChange={(e) => setNetworkMode(e.target.value as 'vpc' | 'legacy')}
              >
                <FormControlLabel value="vpc" control={<Radio />} label="VPC (recommended)" />
                <FormControlLabel value="legacy" control={<Radio />} label="Legacy bridge network" />
              </RadioGroup>
              <Typography variant="caption" color="text.secondary">
                Where does this VM live in the network?
              </Typography>
            </Box>

            {networkMode === 'vpc' && (
              <>
                <Box>
                  <SelectField
                    label="VNet"
                    required
                    helperText="Pick the virtual network the VM joins. Each VNet's address space is shown after the name. Freshly-created VNets show as provisioning until ready."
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
                  <PermissionTooltip
                    when={!canCreateVnet}
                    reason="You need write access in this project to create VNets"
                  >
                    <CreateNewLink onClick={() => setCreateVnetOpen(true)} disabled={!canCreateVnet} />
                  </PermissionTooltip>
                </Box>
                <Box>
                  <SelectField
                    label="Subnet"
                    required
                    helperText="The VM gets an IP from this subnet's CIDR. Freshly-created subnets show as provisioning until ready."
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
                  <PermissionTooltip
                    when={!canCreateSubnet}
                    reason="You need write access in this project to create subnets"
                  >
                    <CreateNewLink onClick={() => setCreateSubnetOpen(true)} disabled={!canCreateSubnet || !vnetId || selectedVnet?.status !== 'ACTIVE'} />
                  </PermissionTooltip>
                </Box>
              </>
            )}

            {networkMode === 'legacy' && (
              <SelectField
                label="Bridge network"
                required
                helperText="Pre-provisioned bridge networks. Most new workloads should use a VPC instead."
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
    submitLabel: 'Create virtual machine',
    submitting: createMutation.isPending,
    submitError: createMutation.isError ? (createMutation.error as Error).message : null,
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
      <DrawerPanel open={open} onClose={onCloseInternal} width={600} aria-label="Create virtual machine">
        <DrawerPanel.Header>
          <DrawerPanel.Title icon={<Server size={20} />}>Create virtual machine</DrawerPanel.Title>
          <DrawerPanel.Actions>
            <DrawerPanel.CloseButton />
          </DrawerPanel.Actions>
        </DrawerPanel.Header>
        <DrawerPanel.Body>
          <Typography variant="body2" color="text.secondary">
            Provision a new VM. Provisioning is asynchronous and takes 2-5 minutes.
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
          // Pre-select the freshly-created VNet. It's PENDING for ~30s;
          // refetchInterval on vnetsQuery polls until it flips ACTIVE,
          // at which point the suffix disappears and Next becomes enabled.
          setVnetId(result.vnetId);
          setSubnetId('');
          setCreateVnetOpen(false);
        }}
      />

      <SubnetCreateDrawer
        open={createSubnetOpen}
        onClose={() => setCreateSubnetOpen(false)}
        onCreated={(result) => {
          // Pre-select the freshly-created subnet. PENDING → ACTIVE in ~30s
          // via subnetsQuery refetchInterval; Next becomes enabled then.
          setSubnetId(result.subnetId);
          setCreateSubnetOpen(false);
        }}
        vnetId={vnetId}
        vnetAddressSpace={selectedVnet?.address_space ?? []}
      />
    </>
  );
}
