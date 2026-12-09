import { Box, DrawerPanel, TextField, Typography } from '@wso2/oxygen-ui';
import { Split } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { cidrsOverlap, findReservedOverlap, parseCidr, validateCidr } from '../lib/cidr';
import { ReviewSummary } from './wizard/ReviewSummary';
import { useCreateWizard, type ValidationIssue } from './wizard/useCreateWizard';
import { CidrPreview } from './form/CidrPreview';
import { useToast } from './toast/useToast';
import { useFocusOnOpen } from './form/useFocusOnOpen';

// Single region today (`lk`); once regions are dynamic, plumb the parent
// VNet's region through as a prop.
const REGION = 'lk';



interface ExistingSubnet {
  id: string;
  name: string;
  cidr: string;
  status: string;
}

interface CreateResponse {
  resource: { id: string; name: string };
  note: string;
}

export interface SubnetCreateResult {
  subnetId: string;
  subnetName: string;
}

interface SubnetCreateDrawerProps {
  open: boolean;
  onClose: () => void;
  onCreated: (result: SubnetCreateResult) => void;
  /** Parent VNet's id — the subnet is created inside this VNet. */
  vnetId: string;
  /** Parent VNet's address_space — used to enforce subnet ⊂ VNet. */
  vnetAddressSpace: string[];
}

const STEP_BASICS = 'basics';

export default function SubnetCreateDrawer({
  open,
  onClose,
  onCreated,
  vnetId,
  vnetAddressSpace,
}: SubnetCreateDrawerProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const nameRef = useFocusOnOpen<HTMLInputElement>(open);
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  // Stable ref so mutation callbacks can call wizard.reset() even though the
  // wizard object is declared later in the render body.
  const wizardResetRef = useRef<() => void>(() => undefined);

  // ── Form state ────────────────────────────────────────────────────────────

  const [name, setName] = useState('');
  const [cidr, setCidr] = useState('');
  const [gateway, setGateway] = useState('');
  const [description, setDescription] = useState('');

  // ── Data fetching ─────────────────────────────────────────────────────────

  // We need to check the proposed CIDR against existing subnets in this VNet
  // to refuse overlaps. Re-uses the cache key the rest of the app already
  // populates so opening this drawer doesn't always force a network round-trip.
  const existingSubnetsQuery = useQuery({
    queryKey: ['subnets', tenantId, projectId, vnetId],
    enabled: open && Boolean(tenantId) && Boolean(projectId) && Boolean(vnetId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as ExistingSubnet[];
    },
  });
  const existingSubnets = existingSubnetsQuery.data ?? [];

  // ── Validation ────────────────────────────────────────────────────────────

  // Validation: CIDR must be a valid RFC1918 /8-/28, contained within one of
  // the parent VNet's address_space entries, and not overlap any existing
  // subnet or reserved range. Mirrors the rules in SubnetsTab.
  const nameValid = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name);
  const cidrCheck = validateCidr(cidr, { minPrefix: 8, maxPrefix: 28, requireRFC1918: true });
  let containmentError: string | null = null;
  if (cidr && cidrCheck.ok) {
    const clash = findReservedOverlap(cidrCheck.parsed, REGION);
    if (clash) {
      containmentError = `Overlaps reserved CIDR ${clash.cidr} (${clash.label}) in region ${REGION}.`;
    }
  }
  if (cidr && cidrCheck.ok && !containmentError) {
    const contained = vnetAddressSpace.some((vc) => {
      const v = parseCidr(vc);
      if (!v) return false;
      return cidrsOverlap(v, cidrCheck.parsed) && cidrCheck.parsed.prefix >= v.prefix;
    });
    if (!contained) {
      containmentError = `CIDR must be contained within the VNet's address space (${vnetAddressSpace.join(', ')}).`;
    }
    const overlapsExisting = existingSubnets.some((s) => {
      const sParsed = parseCidr(s.cidr);
      return sParsed && cidrsOverlap(sParsed, cidrCheck.parsed);
    });
    if (overlapsExisting) {
      containmentError =
        (containmentError ? containmentError + ' ' : '') +
        'Overlaps an existing subnet in this VNet.';
    }
  }
  const cidrError = cidr ? (cidrCheck.ok ? containmentError : cidrCheck.reason) : null;

  let gatewayError: string | null = null;
  if (gateway && cidrCheck.ok) {
    const g = parseCidr(`${gateway}/32`);
    if (!g || !cidrsOverlap(g, cidrCheck.parsed)) {
      gatewayError = 'Gateway must be inside the CIDR.';
    }
  }

  const validationIssues: ValidationIssue[] = [];
  if (!nameValid)
    validationIssues.push({ message: 'Subnet name is missing or invalid', targetStep: STEP_BASICS });
  if (!cidr || cidrError)
    validationIssues.push({
      message: cidrError ?? 'CIDR is required',
      targetStep: STEP_BASICS,
    });
  if (gatewayError)
    validationIssues.push({ message: gatewayError, targetStep: STEP_BASICS });

  // ── Reset ─────────────────────────────────────────────────────────────────

  const resetFormState = () => {
    setName('');
    setCidr('');
    setGateway('');
    setDescription('');
  };

  // ── Mutation ──────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { name, cidr };
      if (gateway.trim()) body.gateway = gateway.trim();
      if (description.trim()) body.description = description.trim();
      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId } },
          body: body as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as CreateResponse;
    },
    onSuccess: (resp) => {
      queryClient.invalidateQueries({ queryKey: ['subnets', tenantId, projectId, vnetId] });
      onCreated({ subnetId: resp.resource.id, subnetName: resp.resource.name });
      resetFormState();
      wizardResetRef.current();
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  // ── Review summary ────────────────────────────────────────────────────────

  const cidrPreview = cidrCheck.ok ? cidrCheck.parsed : null;

  const reviewSummaryContent = (
    <ReviewSummary
      rows={[
        { key: 'Name', value: name || '—' },
        { key: 'CIDR', value: cidr || '—' },
        {
          key: 'Network',
          value: cidrPreview ? `${cidrPreview.network}/${cidrPreview.prefix}` : '—',
          hidden: !cidrPreview,
        },
        {
          key: 'Host range',
          value: cidrPreview
            ? `${cidrPreview.firstHost ?? '—'} – ${cidrPreview.lastHost ?? '—'}`
            : '—',
          hidden: !cidrPreview,
        },
        {
          key: 'Total IPs',
          value: cidrPreview ? cidrPreview.totalAddresses.toLocaleString() : '—',
          hidden: !cidrPreview,
        },
        { key: 'Gateway', value: gateway || 'auto (first usable IP)', hidden: !gateway },
        { key: 'Description', value: description || '—', hidden: !description },
      ]}
    />
  );

  // ── Wizard ────────────────────────────────────────────────────────────────

  const wizard = useCreateWizard({
    steps: [
      {
        id: STEP_BASICS,
        title: 'Basics',
        content: (
          <>
            <Box sx={{ p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}>
              <Typography variant="caption" color="text.secondary" component="div">
                VNet address space
              </Typography>
              <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                {vnetAddressSpace.length > 0 ? vnetAddressSpace.join(', ') : '—'}
              </Typography>
            </Box>

            <TextField
              label="Name"
              labelPlacement="top"
              required
              fullWidth
              autoFocus
              inputRef={nameRef}
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              placeholder="e.g. app-subnet"
              error={Boolean(name) && !nameValid}
              helperText={
                name && !nameValid
                  ? 'Must start with a letter; only lowercase letters, numbers, hyphens.'
                  : 'Lowercase letters, numbers, hyphens. Unique within this VNet.'
              }
            />

            <Box>
              <TextField
                label="CIDR"
                labelPlacement="top"
                required
                fullWidth
                value={cidr}
                onChange={(e) => setCidr(e.target.value)}
                placeholder="10.10.1.0/24"
                error={Boolean(cidrError)}
                helperText={
                  cidrError ??
                  "Must be inside one of the VNet's address-space entries above and not overlap any existing subnet."
                }
                slotProps={{ htmlInput: { style: { fontFamily: 'monospace' } } }}
              />
              {cidrPreview && !cidrError && <CidrPreview parsed={cidrPreview} />}
            </Box>

            <TextField
              label="Gateway"
              labelPlacement="top"
              optional
              fullWidth
              value={gateway}
              onChange={(e) => setGateway(e.target.value)}
              placeholder="10.10.1.1"
              error={Boolean(gatewayError)}
              helperText={gatewayError ?? 'Defaults to the first usable IP in the CIDR.'}
            />

            <TextField
              label="Description"
              labelPlacement="top"
              optional
              fullWidth
              multiline
              minRows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Application tier"
              helperText="Max 256 chars."
            />
          </>
        ),
      },
    ],
    issues: validationIssues,
    reviewSummary: reviewSummaryContent,
    onSubmit: () => createMutation.mutate(),
    onCancel: () => onCloseInternal(),
    submitLabel: 'Create subnet',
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

  // SubnetCreateDrawer does not call onClose on success — the parent
  // (BastionCreateDrawer, ClusterCreateDrawer, SubnetsTab) closes it after
  // pre-selecting the returned subnet. onCreated is called from onSuccess and
  // the parent decides whether to close; the drawer resets itself via
  // wizardResetRef so the next open starts fresh.

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <DrawerPanel open={open} onClose={onCloseInternal} width={600} aria-label="Create subnet">
      <DrawerPanel.Header>
        <DrawerPanel.Title icon={<Split size={20} />}>Create subnet</DrawerPanel.Title>
        <DrawerPanel.Actions>
          <DrawerPanel.CloseButton />
        </DrawerPanel.Actions>
      </DrawerPanel.Header>
      <DrawerPanel.Body>
        <Typography variant="body2" color="text.secondary">
          A subnet carves an IP range out of the parent VNet&apos;s address space. VMs and bastions
          attach to a subnet to get an IP.
        </Typography>
        {wizard.tabList}
        <Box sx={{ mt: 3 }}>{wizard.stepContent}</Box>
      </DrawerPanel.Body>
      <DrawerPanel.Footer>{wizard.footer}</DrawerPanel.Footer>
    </DrawerPanel>
  );
}
