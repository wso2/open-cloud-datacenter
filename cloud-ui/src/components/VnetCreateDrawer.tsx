import {
  Alert,
  Box,
  Button,
  DrawerPanel,
  Stack,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Network, Plus } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useRegionsQuery } from '../api/regions';
import { findReservedOverlap, validateCidr } from '../lib/cidr';
import { ReviewSummary } from './wizard/ReviewSummary';
import { useCreateWizard, type ValidationIssue } from './wizard/useCreateWizard';
import { SelectField } from './form/SelectField';
import { CidrPreview } from './form/CidrPreview';
import { useToast } from './toast/useToast';
import { useFocusOnOpen } from './form/useFocusOnOpen';

// ── Constants ─────────────────────────────────────────────────────────────────

const STEP_BASICS = 'basics';
const STEP_ADDRESS = 'address';

// Region "lk" is the only one seeded in dc-api's regions table today
// (see dc-api/internal/db/schema.sql). Replace with a region picker fed by
// GET /v1/regions once more regions exist.
const HARDCODED_REGION = 'lk';

// ── Local types ───────────────────────────────────────────────────────────────

interface CreateResponse {
  resource: { id: string; name: string };
  note: string;
}

export interface VnetCreateResult {
  vnetId: string;
  vnetName: string;
}

interface VnetCreateDrawerProps {
  open: boolean;
  onClose: () => void;
  onCreated: (result: VnetCreateResult) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function VnetCreateDrawer({ open, onClose, onCreated }: VnetCreateDrawerProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const nameRef = useFocusOnOpen<HTMLInputElement>(open);
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  // Zones available for the (currently single) region, sourced from the same
  // GET /v1/regions query the dashboard uses for region health.
  const regionsQuery = useRegionsQuery();
  const zones = useMemo(() => {
    const region = regionsQuery.data?.items.find((r) => r.name === HARDCODED_REGION);
    return region?.zones ?? [];
  }, [regionsQuery.data]);

  // Stable ref so mutation callbacks can call wizard.reset() even though the
  // wizard object is declared later in the render body.
  const wizardResetRef = useRef<() => void>(() => undefined);

  // ── Form state ────────────────────────────────────────────────────────────

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [cidrInputs, setCidrInputs] = useState<string[]>(['10.10.0.0/16']);
  // Empty string = unset; the server defaults the VNet to the control plane's
  // local zone when no zone is sent.
  const [zone, setZone] = useState('');

  // ── Mutation ──────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: async () => {
      const body = {
        name,
        address_space: cidrInputs.map((c) => c.trim()).filter(Boolean),
        region: HARDCODED_REGION,
        zone: zone || undefined,
        description: description.trim() || undefined,
      };
      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/vnets',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId! } },
          body: body as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data as CreateResponse;
    },
    onSuccess: (resp) => {
      queryClient.invalidateQueries({ queryKey: ['vnets', tenantId, projectId] });
      onCreated({ vnetId: resp.resource.id, vnetName: resp.resource.name });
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
    setDescription('');
    setCidrInputs(['10.10.0.0/16']);
    setZone('');
  };

  // ── Derived / validation ──────────────────────────────────────────────────

  const nameValid = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name);

  const cidrValidations = cidrInputs.map((c) => {
    const v = validateCidr(c, { minPrefix: 8, maxPrefix: 28, requireRFC1918: true });
    if (!v.ok) return v;
    const clash = findReservedOverlap(v.parsed, HARDCODED_REGION);
    if (clash) {
      return {
        ok: false as const,
        reason: `Overlaps reserved CIDR ${clash.cidr} (${clash.label}) in region ${HARDCODED_REGION}.`,
      };
    }
    return v;
  });
  const cidrAllValid = cidrInputs.length > 0 && cidrValidations.every((v) => v.ok);

  const setCidr = (idx: number, value: string) => {
    setCidrInputs((cs) => cs.map((c, i) => (i === idx ? value : c)));
  };
  const addCidr = () => setCidrInputs((cs) => (cs.length < 5 ? [...cs, ''] : cs));
  const removeCidr = (idx: number) =>
    setCidrInputs((cs) => (cs.length > 1 ? cs.filter((_, i) => i !== idx) : cs));

  const validationIssues: ValidationIssue[] = [];
  if (!nameValid)
    validationIssues.push({ message: 'VNet name is missing or invalid', targetStep: STEP_BASICS });
  if (!cidrAllValid)
    validationIssues.push({
      message: 'One or more address-space CIDRs are invalid',
      targetStep: STEP_ADDRESS,
    });

  // ── Review summary content ────────────────────────────────────────────────

  const reviewSummaryContent = (
    <>
      <ReviewSummary
        rows={[
          { key: 'Name', value: name || '—' },
          {
            key: 'Description',
            value: description || '—',
            hidden: !description,
          },
          { key: 'Region', value: HARDCODED_REGION },
          { key: 'Zone', value: zone || 'Default (local zone)' },
          {
            key: 'Address space',
            value: (
              <>
                {cidrInputs.map((c, i) => (
                  <Box key={i} component="span" sx={{ display: 'block', fontFamily: 'monospace' }}>
                    {c}
                  </Box>
                ))}
              </>
            ),
          },
        ]}
      />
      <Typography variant="body2" color="text.secondary">
        You&apos;ll add subnets to this VNet from its detail page after it&apos;s Active.
      </Typography>
    </>
  );

  // ── Wizard ────────────────────────────────────────────────────────────────

  const wizard = useCreateWizard({
    steps: [
      {
        id: STEP_BASICS,
        title: 'Basics',
        content: (
          <>
            <TextField
              label="Name"
              labelPlacement="top"
              required
              fullWidth
              autoFocus
              inputRef={nameRef}
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              placeholder="e.g. prod-vnet"
              error={Boolean(name) && !nameValid}
              helperText={
                name && !nameValid
                  ? 'Must start with a letter; only lowercase letters, numbers, hyphens.'
                  : 'Lowercase letters, numbers, hyphens. Must be unique within the tenant.'
              }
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
              placeholder="Production tier VPC"
              helperText="Max 256 chars."
            />
            <TextField label="Region" labelPlacement="top" fullWidth value={HARDCODED_REGION} disabled />
            <SelectField
              label="Zone"
              helperText="Availability zone to place this VNet in. Subnets and other resources inherit it. Leave as Default to use the control plane's local zone."
              placeholder={regionsQuery.isLoading ? 'Loading zones…' : 'Default (local zone)'}
              disabled={regionsQuery.isLoading}
              value={zone}
              onChange={setZone}
              options={[
                { value: '', label: 'Default (local zone)' },
                ...zones.map((z) => ({
                  value: z.name,
                  label: `${z.name}${z.status !== 'up' ? ` (${z.status})` : ''}`,
                })),
              ]}
            />
            <Alert severity="info">
              Only <code>{HARDCODED_REGION}</code> is available today. Region selection comes when
              more regions are added.
            </Alert>
          </>
        ),
      },
      {
        id: STEP_ADDRESS,
        title: 'Address space',
        content: (
          <>
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                Address space
              </Typography>
              <Typography variant="body2" color="text.secondary">
                One or more RFC1918 CIDRs (10.x, 172.16-31.x, 192.168.x). /8 to /28. Max 5.
              </Typography>
            </Box>
            {cidrInputs.map((cidr, idx) => {
              const v = cidrValidations[idx];
              return (
                <Box key={idx}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                    <TextField
                      fullWidth
                      size="small"
                      value={cidr}
                      onChange={(e) => setCidr(idx, e.target.value)}
                      placeholder="10.10.0.0/16"
                      error={Boolean(cidr) && !v.ok}
                      helperText={cidr && !v.ok ? v.reason : undefined}
                      slotProps={{
                        htmlInput: {
                          'aria-label': `Address space CIDR ${idx + 1}`,
                          style: { fontFamily: 'monospace' },
                        },
                      }}
                    />
                    {cidrInputs.length > 1 && (
                      <Button variant="text" onClick={() => removeCidr(idx)}>
                        Remove
                      </Button>
                    )}
                  </Stack>
                  {v.ok && <CidrPreview parsed={v.parsed} />}
                </Box>
              );
            })}
            {cidrInputs.length < 5 && (
              <Box>
                <Button variant="text" startIcon={<Plus size={16} />} onClick={addCidr}>
                  Add CIDR
                </Button>
              </Box>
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
    submitLabel: 'Create virtual network',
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
    <DrawerPanel open={open} onClose={onCloseInternal} width={600} aria-label="Create virtual network">
      <DrawerPanel.Header>
        <DrawerPanel.Title icon={<Network size={20} />}>Create virtual network</DrawerPanel.Title>
        <DrawerPanel.Actions>
          <DrawerPanel.CloseButton />
        </DrawerPanel.Actions>
      </DrawerPanel.Header>
      <DrawerPanel.Body>
        <Typography variant="body2" color="text.secondary">
          A VNet is the top-level network scope. Subnets, peerings, and route tables live inside it.
        </Typography>
        {wizard.tabList}
        <Box sx={{ mt: 3 }}>{wizard.stepContent}</Box>
      </DrawerPanel.Body>
      <DrawerPanel.Footer>{wizard.footer}</DrawerPanel.Footer>
    </DrawerPanel>
  );
}
