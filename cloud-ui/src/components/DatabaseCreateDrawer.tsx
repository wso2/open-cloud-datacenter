import {
  Alert,
  Box,
  DrawerPanel,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Database } from '@wso2/oxygen-ui-icons-react';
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
import { NumberField } from './form/NumberField';
import { useToast } from './toast/useToast';

// RDS-style instance classes supported by the dbaas controller.
const INSTANCE_CLASSES = [
  'db.t3.micro',
  'db.t3.small',
  'db.t3.medium',
  'db.t3.large',
  'db.t3.xlarge',
  'db.t3.2xlarge',
  'db.m5.large',
  'db.m5.xlarge',
  'db.m5.2xlarge',
  'db.r5.large',
  'db.r5.xlarge',
  'db.r5.2xlarge',
] as const;

type InstanceClass = typeof INSTANCE_CLASSES[number];

interface VNet {
  id: string;
  name: string;
  status: string;
  address_space: string[];
}

interface Subnet {
  id: string;
  vnet_id: string;
  name: string;
  cidr: string;
  status: string;
}

interface Network {
  id: string;
  display_name: string;
  namespace: string;
}

export interface DatabaseCreated {
  id: string;
  name: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (db: DatabaseCreated) => void;
}

const STEP_BASICS = 'basics';
const STEP_NETWORK = 'network';

export default function DatabaseCreateDrawer({ open, onClose, onCreated }: Props) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  const wizardResetRef = useRef<() => void>(() => undefined);

  // ── Form state ─────────────────────────────────────────────────────────────

  const [name, setName] = useState('');
  const [instanceClass, setInstanceClass] = useState<InstanceClass>('db.t3.medium');
  const [storageGb, setStorageGb] = useState(50);
  const [networkMode, setNetworkMode] = useState<'vpc' | 'legacy'>('vpc');
  const [vnetId, setVnetId] = useState('');
  const [subnetId, setSubnetId] = useState('');
  const [nadRef, setNadRef] = useState('');
  const [createVnetOpen, setCreateVnetOpen] = useState(false);
  const [createSubnetOpen, setCreateSubnetOpen] = useState(false);

  // ── Data fetching ──────────────────────────────────────────────────────────

  // Poll while any VNet is PENDING so a freshly-created one flips to ACTIVE
  // without the user refreshing.
  const vnetsQuery = useQuery({
    queryKey: ['vnets', tenantId, projectId],
    enabled: open && networkMode === 'vpc' && Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets',
        { params: { path: { tenant_id: tenantId!, project_id: projectId! } } },
      );
      if (error) throw new Error(JSON.stringify(error));
      return (data ?? []) as VNet[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as VNet[] | undefined;
      return data?.some((v) => v.status === 'PENDING') ? 3000 : false;
    },
  });

  const subnetsQuery = useQuery({
    queryKey: ['subnets', tenantId, projectId, vnetId],
    enabled: open && networkMode === 'vpc' && Boolean(tenantId) && Boolean(projectId) && Boolean(vnetId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId } } },
      );
      if (error) throw new Error(JSON.stringify(error));
      return (data ?? []) as Subnet[];
    },
    refetchInterval: (query) => {
      const data = query.state.data as Subnet[] | undefined;
      return data?.some((s) => s.status === 'PENDING') ? 3000 : false;
    },
  });

  const networksQuery = useQuery({
    queryKey: ['networks', tenantId],
    enabled: open && networkMode === 'legacy' && Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/networks', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(JSON.stringify(error));
      return (data ?? []) as Network[];
    },
  });

  // ── Derived ────────────────────────────────────────────────────────────────

  const vnets = vnetsQuery.data ?? [];
  const subnets = subnetsQuery.data ?? [];
  const selectedVnet = vnets.find((v) => v.id === vnetId);
  const selectedSubnet = subnets.find((s) => s.id === subnetId);
  const selectedNetwork = networksQuery.data?.find((n) => n.id === nadRef);

  // ── Reset ──────────────────────────────────────────────────────────────────

  const resetFormState = () => {
    setName('');
    setInstanceClass('db.t3.medium');
    setStorageGb(50);
    setNetworkMode('vpc');
    setVnetId('');
    setSubnetId('');
    setNadRef('');
  };

  // ── Validation ─────────────────────────────────────────────────────────────

  const nameValid = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(name);
  const storageValid = storageGb >= 1;

  const validationIssues: ValidationIssue[] = [];
  if (!nameValid)
    validationIssues.push({ message: 'Database name is missing or invalid', targetStep: STEP_BASICS });
  if (!storageValid)
    validationIssues.push({ message: 'Storage must be at least 1 GB', targetStep: STEP_BASICS });
  if (networkMode === 'legacy' && !nadRef)
    validationIssues.push({ message: 'Select a bridge network', targetStep: STEP_NETWORK });

  // ── Mutation ───────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: async () => {
      let network: Record<string, unknown> | undefined;
      if (networkMode === 'vpc' && vnetId && subnetId) {
        network = { mode: 'vpc', vnet_id: vnetId, subnet_id: subnetId };
      } else if (networkMode === 'legacy' && nadRef) {
        network = { mode: 'legacy', nad_ref: nadRef };
      }

      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/databases',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId! } },
          body: {
            name,
            engine: 'postgres',
            instance_class: instanceClass,
            allocated_storage_gb: storageGb,
            ...(network ? { network: network as never } : {}),
          },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data!;
    },
    onSuccess: (db) => {
      queryClient.invalidateQueries({ queryKey: ['databases', tenantId, projectId] });
      onCreated({ id: db.id, name: db.name });
      resetFormState();
      wizardResetRef.current();
      onClose();
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  // ── Review summary ─────────────────────────────────────────────────────────

  const reviewSummaryContent = (
    <>
      <ReviewSummary
        rows={[
          { key: 'Name', value: name || '—' },
          { key: 'Engine', value: 'PostgreSQL' },
          { key: 'Instance class', value: instanceClass },
          { key: 'Storage', value: `${storageGb} GB` },
          ...(networkMode === 'vpc'
            ? [
                { key: 'VNet', value: selectedVnet?.name ?? '(auto)' },
                {
                  key: 'Subnet',
                  value: selectedSubnet
                    ? `${selectedSubnet.name} (${selectedSubnet.cidr})`
                    : '(auto)',
                },
              ]
            : [
                { key: 'Bridge network', value: selectedNetwork?.display_name ?? (nadRef || '—') },
              ]),
        ]}
      />
      <Alert severity="info">
        After the database becomes <strong>Active</strong>, retrieve its master credentials from
        the database detail page. The credentials are shown <em>once</em> — save them immediately.
      </Alert>
    </>
  );

  const vnetLabel = (v: VNet) =>
    `${v.name} (${v.address_space.join(', ')})${v.status === 'ACTIVE' ? '' : ' (provisioning…)'}`;
  const subnetLabel = (s: Subnet) =>
    `${s.name} (${s.cidr})${s.status === 'ACTIVE' ? '' : ' (provisioning…)'}`;

  // ── Wizard ─────────────────────────────────────────────────────────────────

  const wizard = useCreateWizard({
    steps: [
      {
        id: STEP_BASICS,
        title: 'Basics',
        content: (
          <>
            <Typography variant="body2" color="text.secondary">
              Creates a managed PostgreSQL database on a dedicated VM. Provisioning takes 2–5
              minutes; the page refreshes automatically while the database is starting up.
            </Typography>

            <TextField
              label="Name"
              labelPlacement="top"
              required
              fullWidth
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              placeholder="e.g. orders-db"
              error={Boolean(name) && !nameValid}
              helperText={
                name && !nameValid
                  ? 'Must match [a-z0-9][a-z0-9-]*[a-z0-9].'
                  : 'Lowercase + hyphens, 2–32 chars. Unique within the project.'
              }
            />

            <SelectField
              label="Instance class"
              required
              helperText="Controls CPU and memory allocated to the database VM."
              value={instanceClass}
              onChange={(v) => setInstanceClass(v as InstanceClass)}
              options={INSTANCE_CLASSES.map((cls) => ({ value: cls, label: cls }))}
            />

            <NumberField
              label="Storage (GB)"
              helperText={
                !storageValid
                  ? 'Must be at least 1 GB.'
                  : 'Data volume size. Cannot be reduced after creation.'
              }
              error={!storageValid}
              min={1}
              max={16000}
              value={storageGb}
              onChange={setStorageGb}
            />
          </>
        ),
      },
      {
        id: STEP_NETWORK,
        title: 'Network',
        content: (
          <>
            <Box>
              <FormLabel component="div" required id="db-network-mode">
                Network mode
              </FormLabel>
              <RadioGroup
                row
                aria-labelledby="db-network-mode"
                value={networkMode}
                onChange={(e) => {
                  setNetworkMode(e.target.value as 'vpc' | 'legacy');
                  setVnetId('');
                  setSubnetId('');
                  setNadRef('');
                }}
              >
                <FormControlLabel value="vpc" control={<Radio />} label="VPC (recommended)" />
                <FormControlLabel value="legacy" control={<Radio />} label="Legacy bridge network" />
              </RadioGroup>
              <Typography variant="caption" color="text.secondary">
                Where does this database live in the network?
              </Typography>
            </Box>

            {networkMode === 'vpc' && (
              <>
                <Box>
                  <SelectField
                    label="VNet"
                    helperText="Optional — leave blank to auto-select the project default. Freshly-created VNets show as provisioning until ready."
                    placeholder={
                      vnetsQuery.isLoading
                        ? 'Loading VNets…'
                        : vnets.length === 0
                          ? 'No VNets yet — use Create new below'
                          : 'Auto-select (recommended)'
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
                    helperText="Optional — leave blank to auto-select. Freshly-created subnets show as provisioning until ready."
                    placeholder={
                      !vnetId
                        ? 'Pick a VNet first'
                        : selectedVnet?.status !== 'ACTIVE'
                          ? 'Waiting for VNet to be Active…'
                          : subnetsQuery.isLoading
                            ? 'Loading subnets…'
                            : subnets.length === 0
                              ? 'No subnets yet — use Create new below'
                              : 'Auto-select (recommended)'
                    }
                    value={subnetId}
                    onChange={setSubnetId}
                    disabled={!vnetId || selectedVnet?.status !== 'ACTIVE'}
                    options={subnets.map((s) => ({ value: s.id, label: subnetLabel(s) }))}
                  />
                  <CreateNewLink onClick={() => setCreateSubnetOpen(true)} disabled={!vnetId || selectedVnet?.status !== 'ACTIVE'} />
                </Box>
              </>
            )}

            {networkMode === 'legacy' && (
              <SelectField
                label="Bridge network"
                required
                helperText="Pre-provisioned bridge network (Multus NAD). Most new databases should use VPC instead."
                placeholder={networksQuery.isLoading ? 'Loading networks…' : 'Select a network'}
                value={nadRef}
                onChange={setNadRef}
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
    onCancel: () => onCloseInternal(),
    submitLabel: 'Create database',
    submitting: createMutation.isPending,
    submitError: createMutation.isError ? (createMutation.error as Error).message : null,
  });

  useEffect(() => {
    wizardResetRef.current = wizard.reset;
  });

  const onCloseInternal = () => {
    if (createMutation.isPending) return;
    resetFormState();
    wizard.reset();
    onClose();
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <>
      <DrawerPanel open={open} onClose={onCloseInternal} width={600} aria-label="Create database">
        <DrawerPanel.Header>
          <DrawerPanel.Title icon={<Database size={20} />}>Create database</DrawerPanel.Title>
          <DrawerPanel.Actions>
            <DrawerPanel.CloseButton />
          </DrawerPanel.Actions>
        </DrawerPanel.Header>
        <DrawerPanel.Body>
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
