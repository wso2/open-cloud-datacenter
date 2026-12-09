import { Alert, Box, DrawerPanel, TextField, Typography } from '@wso2/oxygen-ui';
import { Lock } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { ReviewSummary } from './wizard/ReviewSummary';
import { useCreateWizard, type ValidationIssue } from './wizard/useCreateWizard';
import { NumberField } from './form/NumberField';
import { useToast } from './toast/useToast';

export interface KeyVaultCreated {
  id: string;
  name: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (kv: KeyVaultCreated) => void;
}

const STEP_BASICS = 'basics';

export default function KeyVaultCreateDrawer({ open, onClose, onCreated }: Props) {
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
  const [softDeleteDays, setSoftDeleteDays] = useState(7);

  // ── Validation ────────────────────────────────────────────────────────────

  const nameValid = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(name);
  const softDeleteValid = softDeleteDays >= 1 && softDeleteDays <= 90;

  const validationIssues: ValidationIssue[] = [];
  if (!nameValid)
    validationIssues.push({ message: 'Key vault name is missing or invalid', targetStep: STEP_BASICS });
  if (!softDeleteValid)
    validationIssues.push({ message: 'Soft-delete retention must be 1-90 days', targetStep: STEP_BASICS });

  // ── Reset ─────────────────────────────────────────────────────────────────

  const resetFormState = () => {
    setName('');
    setSoftDeleteDays(7);
  };

  // ── Mutation ──────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId! } },
          body: { name, soft_delete_days: softDeleteDays },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data!;
    },
    onSuccess: (kv) => {
      queryClient.invalidateQueries({ queryKey: ['keyvaults', tenantId, projectId] });
      onCreated({ id: kv.id, name: kv.name });
      resetFormState();
      wizardResetRef.current();
      onClose();
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  // ── Review summary ────────────────────────────────────────────────────────

  const reviewSummaryContent = (
    <>
      <ReviewSummary
        rows={[
          { key: 'Name', value: name || '—' },
          { key: 'Soft-delete (days)', value: String(softDeleteDays) },
        ]}
      />
      <Alert severity="info">
        After the vault becomes <strong>Active</strong>, retrieve its AppRole credentials from the
        vault detail page. The credentials are shown <em>once</em> — save them into your
        workload&apos;s secret store immediately.
      </Alert>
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
            <Typography variant="body2" color="text.secondary">
              A key vault provides per-project secret storage. First vault in a tenant takes ~2-3
              minutes to provision (cluster bootstrap); subsequent vaults are seconds.
            </Typography>

            <TextField
              label="Name"
              labelPlacement="top"
              required
              fullWidth
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              placeholder="e.g. billing-secrets"
              error={Boolean(name) && !nameValid}
              helperText={
                name && !nameValid
                  ? 'Must match [a-z0-9][a-z0-9-]*[a-z0-9].'
                  : 'Lowercase + hyphens, 2-32 chars. Unique within the project.'
              }
            />

            <NumberField
              label="Soft-delete (days)"
              helperText={
                !softDeleteValid
                  ? 'Must be between 1 and 90.'
                  : 'How long a deleted secret version is recoverable before being purged. 1-90.'
              }
              error={!softDeleteValid}
              min={1}
              max={90}
              value={softDeleteDays}
              onChange={setSoftDeleteDays}
            />
          </>
        ),
      },
    ],
    issues: validationIssues,
    reviewSummary: reviewSummaryContent,
    onSubmit: () => createMutation.mutate(),
    onCancel: () => onCloseInternal(),
    submitLabel: 'Create key vault',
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
    <DrawerPanel open={open} onClose={onCloseInternal} width={600} aria-label="Create key vault">
      <DrawerPanel.Header>
        <DrawerPanel.Title icon={<Lock size={20} />}>Create key vault</DrawerPanel.Title>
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
  );
}
