import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
} from '@wso2/oxygen-ui';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../api/useApi';

/**
 * Reusable "register a tenant" dialog. Opened from NoTenantsPage (first-tenant
 * onboarding), the header's tenant switcher ("Register tenant"), and the
 * TenantPickerPage. Admin-only — the parent should gate visibility.
 *
 * onCreated: optional callback. When omitted, navigates to the new tenant's
 * dashboard. When provided, the caller decides what to do (e.g. just close
 * the dialog and let react-query refresh the list).
 */

const TENANT_ID_RE = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

interface RegisterTenantDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (tenantId: string) => void;
}

export default function RegisterTenantDialog({
  open,
  onOpenChange,
  onCreated,
}: RegisterTenantDialogProps) {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tenantId, setTenantId] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [tenantDesc, setTenantDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [idError, setIdError] = useState('');
  const [submitError, setSubmitError] = useState('');

  const reset = () => {
    setTenantId('');
    setTenantName('');
    setTenantDesc('');
    setIdError('');
    setSubmitError('');
  };

  const close = () => {
    if (submitting) return;
    onOpenChange(false);
    // Reset state on close so the next open is clean.
    setTimeout(reset, 150);
  };

  const validateId = (value: string): string => {
    if (!value.trim()) return 'Tenant ID is required.';
    if (!TENANT_ID_RE.test(value.trim())) {
      return 'Must match ^[a-z][a-z0-9-]{0,30}[a-z0-9]$. Example: cs-team';
    }
    return '';
  };

  const handleRegister = async () => {
    const idErr = validateId(tenantId);
    if (idErr) {
      setIdError(idErr);
      return;
    }

    setSubmitting(true);
    setSubmitError('');

    try {
      const body: { id: string; name?: string; description?: string } = {
        id: tenantId.trim(),
      };
      if (tenantName.trim()) body.name = tenantName.trim();
      if (tenantDesc.trim()) body.description = tenantDesc.trim();

      const { response, error } = await api.POST('/v1/admin/tenants', {
        body: body as never,
      });

      if (response.status === 201) {
        const newId = body.id;
        // Invalidate tenants cache so every consumer (the header's tenant
        // switcher, the picker, etc.) refreshes its list. The route navigation
        // below also triggers a refetch via the route-key change, but
        // invalidating is explicit.
        await queryClient.invalidateQueries({ queryKey: ['tenants'] });
        onOpenChange(false);
        setTimeout(reset, 150);
        if (onCreated) {
          onCreated(newId);
        } else {
          navigate(`/tenants/${newId}`);
        }
        return;
      }

      if (response.status === 409) {
        setSubmitError('A tenant with that id already exists.');
        return;
      }

      if (response.status === 400) {
        const msg =
          error && typeof error === 'object' && 'message' in error
            ? String((error as { message: unknown }).message)
            : 'Invalid request.';
        setSubmitError(msg);
        return;
      }

      setSubmitError('Failed to register tenant. Try again.');
    } catch {
      setSubmitError('Failed to register tenant. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        // Escape and backdrop clicks close without resetting the form; Cancel resets it.
        if (!submitting) onOpenChange(false);
      }}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle>Register a tenant</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          <TextField
            label="ID"
            labelPlacement="top"
            required
            fullWidth
            autoFocus
            value={tenantId}
            onChange={(e) => {
              setTenantId(e.target.value);
              if (idError) setIdError(validateId(e.target.value));
            }}
            placeholder="cs-team"
            disabled={submitting}
            error={Boolean(idError)}
            helperText={
              idError || 'Slug: lowercase letters, digits, hyphens. 2–32 chars. Example: cs-team'
            }
          />

          <TextField
            label="Name"
            labelPlacement="top"
            optional
            fullWidth
            value={tenantName}
            onChange={(e) => setTenantName(e.target.value)}
            placeholder="Customer Success"
            disabled={submitting}
            helperText="Display name. Defaults to id when blank."
          />

          <TextField
            label="Description"
            labelPlacement="top"
            optional
            fullWidth
            multiline
            rows={3}
            value={tenantDesc}
            onChange={(e) => setTenantDesc(e.target.value)}
            placeholder="SRE-managed support tenant"
            disabled={submitting}
            helperText="Free text."
          />

          {submitError && <Alert severity="error">{submitError}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" disabled={submitting} onClick={close}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => void handleRegister()}
          disabled={submitting || !tenantId.trim()}
          startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {submitting ? 'Registering…' : 'Register'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
