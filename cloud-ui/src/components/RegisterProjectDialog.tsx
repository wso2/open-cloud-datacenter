import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../api/useApi';

const PROJECT_ID_RE = /^[a-z][a-z0-9-]{0,18}[a-z0-9]$/;

// The muted card that shows the tenant's capacity above the quota fields.
const capCardSx = {
  display: 'flex',
  flexDirection: 'column',
  gap: 0.5,
  p: 1.5,
  bgcolor: 'action.hover',
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: 1,
} as const;

// One row of the tenant capacity card: three equal columns.
const capRowSx = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr 1fr',
  columnGap: 1.5,
  typography: 'caption',
} as const;

// The "available" figures; red when the requested quota exceeds them.
const capValueSx = (over: boolean) => ({
  fontFamily: 'monospace',
  fontWeight: 600,
  color: over ? 'error.main' : undefined,
});

function CapLabel({ children }: { children: string }) {
  return (
    <Typography
      variant="caption"
      color="text.secondary"
      sx={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}
    >
      {children}
    </Typography>
  );
}

interface RegisterProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  onCreated?: (projectId: string) => void;
}

// Raw shape that the dc-api 400 quota_exceeded body carries. Locally-typed
// (not via openapi-fetch) because openapi-fetch's `error` is a union that's
// hard to narrow inline.
type QuotaExceededBody = {
  error?: 'quota_exceeded';
  message?: string;
  tenant_cap?: { cpu_cores: number; memory_gb: number; storage_gb: number };
  allocated?: { cpu_cores: number; memory_gb: number; storage_gb: number };
  available?: { cpu_cores: number; memory_gb: number; storage_gb: number };
  requested?: { cpu_cores: number; memory_gb: number; storage_gb: number };
};

export default function RegisterProjectDialog({
  open,
  onOpenChange,
  tenantId,
  onCreated,
}: RegisterProjectDialogProps) {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [projectId, setProjectId] = useState('');
  const [projectName, setProjectName] = useState('');
  const [projectDesc, setProjectDesc] = useState('');
  const [cpuCores, setCpuCores] = useState('20');
  const [memoryGb, setMemoryGb] = useState('64');
  const [storageGb, setStorageGb] = useState('500');
  const [submitting, setSubmitting] = useState(false);
  const [idError, setIdError] = useState('');
  const [submitError, setSubmitError] = useState('');

  // Fetch tenant cap/allocation so the dialog can show "X available" inline.
  // Refetched on every open via the `open` flag in the query key, so a user
  // who creates a project, closes, and reopens sees the new available figure.
  const capQuery = useQuery({
    queryKey: ['tenant-cap-usage', tenantId, open],
    enabled: open && Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/cap-usage', {
        params: { path: { tenant_id: tenantId } },
      });
      if (error) {
        throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      }
      return data;
    },
  });

  const requestedCpu = Number(cpuCores) || 0;
  const requestedMem = Number(memoryGb) || 0;
  const requestedSto = Number(storageGb) || 0;

  const overCpu = capQuery.data ? requestedCpu > capQuery.data.available.cpu_cores : false;
  const overMem = capQuery.data ? requestedMem > capQuery.data.available.memory_gb : false;
  const overSto = capQuery.data ? requestedSto > capQuery.data.available.storage_gb : false;

  const reset = () => {
    setProjectId('');
    setProjectName('');
    setProjectDesc('');
    setCpuCores('20');
    setMemoryGb('64');
    setStorageGb('500');
    setIdError('');
    setSubmitError('');
  };

  const close = () => {
    if (submitting) return;
    onOpenChange(false);
    setTimeout(reset, 150);
  };

  const validateId = (value: string): string => {
    if (!value.trim()) return 'Project ID is required.';
    if (!PROJECT_ID_RE.test(value.trim())) {
      return 'Must match ^[a-z][a-z0-9-]{0,18}[a-z0-9]$. Example: prod-infra';
    }
    return '';
  };

  const handleRegister = async () => {
    const idErr = validateId(projectId);
    if (idErr) {
      setIdError(idErr);
      return;
    }

    setSubmitting(true);
    setSubmitError('');

    try {
      const body: Record<string, unknown> = {
        id: projectId.trim(),
        cpu_cores: requestedCpu || 20,
        memory_gb: requestedMem || 64,
        storage_gb: requestedSto || 500,
      };
      if (projectName.trim()) body.name = projectName.trim();
      if (projectDesc.trim()) body.description = projectDesc.trim();

      const { response, error } = await api.POST('/v1/tenants/{tenant_id}/projects', {
        params: { path: { tenant_id: tenantId } },
        body: body as never,
      });

      if (response.status === 201) {
        const newId = projectId.trim();
        await queryClient.invalidateQueries({ queryKey: ['projects', tenantId] });
        await queryClient.invalidateQueries({ queryKey: ['tenant-cap-usage', tenantId] });
        onOpenChange(false);
        setTimeout(reset, 150);
        if (onCreated) {
          onCreated(newId);
        } else {
          navigate(`/tenants/${tenantId}/projects/${newId}/dashboard`);
        }
        return;
      }

      if (response.status === 409) {
        setSubmitError('A project with that id already exists in this tenant.');
        return;
      }

      if (response.status === 400) {
        // dc-api uses two distinct 400 shapes for cap-related rejections:
        //   - error=quota_exceeded → tenant cap breach (rich body)
        //   - error=quota_below_usage → in-use guard (only for PATCH; not reachable here)
        // Anything else is generic { error: "..." }.
        const body = error as QuotaExceededBody | { error?: string; message?: string } | undefined;
        if (body && (body as QuotaExceededBody).error === 'quota_exceeded') {
          const qe = body as QuotaExceededBody;
          const parts: string[] = [];
          if (qe.available) {
            parts.push(
              `available: ${qe.available.cpu_cores} cpu / ${qe.available.memory_gb} GiB RAM / ${qe.available.storage_gb} GiB storage`,
            );
          }
          if (qe.requested) {
            parts.push(
              `requested: ${qe.requested.cpu_cores} cpu / ${qe.requested.memory_gb} GiB / ${qe.requested.storage_gb} GiB`,
            );
          }
          setSubmitError(
            (qe.message || 'Quota exceeded.') +
              (parts.length ? '  (' + parts.join(' — ') + ')' : ''),
          );
          // Refresh the cap display so the user sees the up-to-date numbers.
          void capQuery.refetch();
          return;
        }
        const msg =
          body && typeof body === 'object' && 'message' in body && typeof body.message === 'string'
            ? body.message
            : body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
              ? body.error
              : 'Invalid request.';
        setSubmitError(msg);
        return;
      }

      setSubmitError('Failed to create project. Try again.');
    } catch {
      setSubmitError('Failed to create project. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const renderCapCard = () => {
    if (capQuery.isLoading) {
      return (
        <Box sx={{ ...capCardSx, flexDirection: 'row', alignItems: 'center', gap: 1 }}>
          <CircularProgress size={14} />
          <Typography variant="caption" color="text.secondary">
            Loading tenant capacity…
          </Typography>
        </Box>
      );
    }
    if (capQuery.isError || !capQuery.data) {
      return null; // Don't block the form on a transient lookup failure.
    }
    const u = capQuery.data;
    return (
      <Box sx={capCardSx}>
        <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>
          Tenant capacity
        </Typography>
        <Box sx={capRowSx}>
          <CapLabel>CPU cores</CapLabel>
          <CapLabel>Memory (GiB)</CapLabel>
          <CapLabel>Storage (GiB)</CapLabel>
        </Box>
        <Box sx={capRowSx}>
          <span>{`cap ${u.cap.cpu_cores}`}</span>
          <span>{`cap ${u.cap.memory_gb}`}</span>
          <span>{`cap ${u.cap.storage_gb}`}</span>
        </Box>
        <Box sx={capRowSx}>
          <span>{`used ${u.allocated.cpu_cores}`}</span>
          <span>{`used ${u.allocated.memory_gb}`}</span>
          <span>{`used ${u.allocated.storage_gb}`}</span>
        </Box>
        <Box sx={capRowSx}>
          <Box component="span" sx={capValueSx(overCpu)}>
            {`available ${u.available.cpu_cores}`}
          </Box>
          <Box component="span" sx={capValueSx(overMem)}>
            {`available ${u.available.memory_gb}`}
          </Box>
          <Box component="span" sx={capValueSx(overSto)}>
            {`available ${u.available.storage_gb}`}
          </Box>
        </Box>
      </Box>
    );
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
      <DialogTitle>Create a project</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          <TextField
            label="ID"
            labelPlacement="top"
            required
            fullWidth
            autoFocus
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              if (idError) setIdError(validateId(e.target.value));
            }}
            placeholder="prod-infra"
            disabled={submitting}
            error={Boolean(idError)}
            helperText={
              idError || 'Slug: lowercase letters, digits, hyphens. 2-20 chars. Example: prod-infra'
            }
          />

          <TextField
            label="Name"
            labelPlacement="top"
            optional
            fullWidth
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="Production Infrastructure"
            disabled={submitting}
            helperText="Display name. Defaults to id when blank."
          />

          <TextField
            label="Description"
            labelPlacement="top"
            optional
            fullWidth
            multiline
            rows={2}
            value={projectDesc}
            onChange={(e) => setProjectDesc(e.target.value)}
            placeholder="Core networking and compute for the platform team"
            disabled={submitting}
            helperText="Free text."
          />

          {renderCapCard()}

          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 1.5 }}>
            <TextField
              label="CPU cores"
              labelPlacement="top"
              type="number"
              fullWidth
              value={cpuCores}
              onChange={(e) => setCpuCores(e.target.value)}
              disabled={submitting}
              error={overCpu}
              helperText={overCpu ? 'Exceeds available' : 'vCPU quota'}
              slotProps={{ htmlInput: { min: 1 } }}
            />
            <TextField
              label="Memory (GB)"
              labelPlacement="top"
              type="number"
              fullWidth
              value={memoryGb}
              onChange={(e) => setMemoryGb(e.target.value)}
              disabled={submitting}
              error={overMem}
              helperText={overMem ? 'Exceeds available' : 'RAM quota'}
              slotProps={{ htmlInput: { min: 1 } }}
            />
            <TextField
              label="Storage (GB)"
              labelPlacement="top"
              type="number"
              fullWidth
              value={storageGb}
              onChange={(e) => setStorageGb(e.target.value)}
              disabled={submitting}
              error={overSto}
              helperText={overSto ? 'Exceeds available' : 'Disk quota'}
              slotProps={{ htmlInput: { min: 1 } }}
            />
          </Box>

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
          disabled={submitting || !projectId.trim()}
          startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {submitting ? 'Creating…' : 'Create'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
