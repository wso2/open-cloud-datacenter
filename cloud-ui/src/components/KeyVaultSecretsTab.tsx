import {
  Box,
  Button,
  Card,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormLabel,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, Undo2 } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from './useConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from './list/PageStates';
import { RowActions } from './list/RowActions';
import { useToast } from './toast/useToast';
import { useCopyToClipboard } from './toast/useCopyToClipboard';
import { fmtDate } from '../lib/date';

interface SecretSummary {
  name: string;
  latest_version: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
}

interface SecretValue {
  key: string;
  value: string;
  version: number;
  metadata?: Record<string, string>;
  created_at: string;
  deleted_at?: string;
}

interface Props {
  vaultId: string;
}

const SECRET_NAME_RE = /^[a-z0-9._-]{1,256}$/;

export default function KeyVaultSecretsTab({ vaultId }: Props) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();

  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addValue, setAddValue] = useState('');

  const [revealKey, setRevealKey] = useState<string | null>(null);
  const [revealVersion, setRevealVersion] = useState<number | undefined>(undefined);
  const [revealed, setRevealed] = useState<SecretValue | null>(null);
  // When the latest version is soft-deleted, dc-api returns 410. We capture
  // that here so the modal can show the version-picker UI instead of an error.
  const [softDeleted, setSoftDeleted] = useState(false);
  // Shoulder-surfing defence: secret value is masked by default. User
  // explicitly clicks "Show" to reveal. Copy still works without revealing.
  const [valueShown, setValueShown] = useState(false);

  const secretsQuery = useQuery({
    queryKey: ['keyvault-secrets', tenantId, projectId, vaultId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(vaultId),
    queryFn: async () => {
      const all: SecretSummary[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 50; i++) {
        const { data, error } = await api.GET(
          '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/secrets',
          {
            params: {
              path: { tenant_id: tenantId!, project_id: projectId!, id: vaultId },
              query: cursor ? { cursor, limit: 100 } : { limit: 100 },
            },
          },
        );
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
        const page = data as { items?: SecretSummary[]; next_cursor?: string };
        all.push(...(page.items ?? []));
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      return all;
    },
  });

  const putMutation = useMutation({
    mutationFn: async ({ name, value }: { name: string; value: string }) => {
      const { error } = await api.PUT(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/secrets/{key}',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id: vaultId, key: name } },
          body: { value } as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: (_data, vars) => {
      toast.success(`Saved secret "${vars.name}"`);
      queryClient.invalidateQueries({ queryKey: ['keyvault-secrets', tenantId, projectId, vaultId] });
      setAddOpen(false);
      setAddName('');
      setAddValue('');
    },
    onError: (e: Error) => toast.error(`Save failed: ${e.message}`),
  });

  const revealMutation = useMutation({
    mutationFn: async ({ key, version }: { key: string; version?: number }) => {
      const { data, error, response } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/secrets/{key}',
        {
          params: {
            path: { tenant_id: tenantId!, project_id: projectId!, id: vaultId, key },
            query: version ? { version } : undefined,
          },
        },
      );
      if (error) {
        // 410 Gone = latest version is soft-deleted. Don't bubble — let the
        // modal render the version-picker UI for prior versions.
        if (response?.status === 410) {
          return { __softDeleted: true } as const;
        }
        throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      }
      return data as SecretValue;
    },
    onSuccess: (v) => {
      if ('__softDeleted' in v) {
        setSoftDeleted(true);
        setRevealed(null);
      } else {
        setSoftDeleted(false);
        setRevealed(v);
      }
    },
    onError: (e: Error) => {
      setRevealKey(null);
      toast.show(e.message, 'warning');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (key: string) => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/secrets/{key}',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: vaultId, key } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Secret soft-deleted');
      queryClient.invalidateQueries({ queryKey: ['keyvault-secrets', tenantId, projectId, vaultId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const restoreMutation = useMutation({
    mutationFn: async (key: string) => {
      const { error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/keyvaults/{id}/secrets/{key}/restore',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id: vaultId, key } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: (_d, key) => {
      toast.success(`Restored "${key}" — latest version is readable again`);
      queryClient.invalidateQueries({ queryKey: ['keyvault-secrets', tenantId, projectId, vaultId] });
      // If the user clicked Restore from inside the reveal dialog, refetch
      // the value so it shows up where the "soft-deleted" panel was.
      if (revealKey) {
        setSoftDeleted(false);
        revealMutation.mutate({ key: revealKey });
      }
    },
    onError: (e: Error) => toast.show(`Restore failed: ${e.message}`, 'warning'),
  });

  const openReveal = (key: string) => {
    setRevealKey(key);
    setRevealed(null);
    setSoftDeleted(false);
    setRevealVersion(undefined);
    setValueShown(false);
    revealMutation.mutate({ key });
  };

  const fetchVersion = (n: number) => {
    if (!revealKey) return;
    setRevealVersion(n);
    setRevealed(null);
    setValueShown(false);
    revealMutation.mutate({ key: revealKey, version: n });
  };

  const closeReveal = () => {
    setRevealKey(null);
    setRevealed(null);
    setSoftDeleted(false);
    setRevealVersion(undefined);
    setValueShown(false);
  };

  const onDelete = async (key: string) => {
    const ok = await confirmDialog({
      title: `Soft-delete secret "${key}"?`,
      body: 'You can restore it until the vault\'s soft-delete window ends; then it is purged with all its versions. Until then, earlier versions stay readable by version number.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(key);
  };

  const copy = useCopyToClipboard();
  const onCopyValue = (text: string) => void copy(text);

  const addNameValid = SECRET_NAME_RE.test(addName);
  const addNameInvalid = Boolean(addName) && !addNameValid;
  const secrets = secretsQuery.data ?? [];

  return (
    <Card sx={{ p: 2, mt: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ mb: 1.5, alignItems: 'center' }}>
        <Button variant="contained" startIcon={<Plus size={18} />} onClick={() => setAddOpen(true)}>
          Add secret
        </Button>
        <Button
          variant="text"
          startIcon={<RefreshCw size={18} />}
          onClick={() => secretsQuery.refetch()}
          disabled={secretsQuery.isFetching}
        >
          Refresh
        </Button>
      </Stack>

      {secretsQuery.isLoading && <LoadingState label="Loading secrets…" />}

      {secretsQuery.isError && !secretsQuery.isLoading && (
        <ErrorState
          message={`Failed to load secrets: ${(secretsQuery.error as Error).message}`}
        />
      )}

      {!secretsQuery.isLoading && !secretsQuery.isError && secrets.length === 0 && (
        <EmptyState
          icon={<KeyRound />}
          title="No secrets in this key vault yet"
          description="Add a secret to make it available to workloads that hold this vault's credentials."
          action={
            <Button variant="contained" startIcon={<Plus size={18} />} onClick={() => setAddOpen(true)}>
              Add secret
            </Button>
          }
        />
      )}

      {!secretsQuery.isLoading && !secretsQuery.isError && secrets.length > 0 && (
        <Table size="small" aria-label="Secrets">
          <TableHead>
            <TableRow>
              <TableCell>Name</TableCell>
              <TableCell>Latest version</TableCell>
              <TableCell>Created</TableCell>
              <TableCell>Updated</TableCell>
              <TableCell sx={{ width: 40 }} />
            </TableRow>
          </TableHead>
          <TableBody>
            {secrets.map((s) => (
              <TableRow key={s.name}>
                <TableCell>
                  <Typography
                    component="span"
                    variant="body2"
                    sx={{ fontFamily: 'monospace', fontWeight: 600 }}
                  >
                    {s.name}
                  </Typography>
                  {s.deleted_at && (
                    <Chip
                      size="small"
                      variant="outlined"
                      color="warning"
                      label="soft-deleted"
                      sx={{ ml: 1, fontWeight: 600 }}
                    />
                  )}
                </TableCell>
                <TableCell sx={{ color: 'text.secondary' }}>v{s.latest_version}</TableCell>
                <TableCell sx={{ color: 'text.secondary' }}>{fmtDate(s.created_at)}</TableCell>
                <TableCell sx={{ color: 'text.secondary' }}>{fmtDate(s.updated_at)}</TableCell>
                <TableCell>
                  <RowActions label={`Actions for ${s.name}`}>
                    <MenuItem onClick={() => openReveal(s.name)}>View value</MenuItem>
                    {s.deleted_at ? (
                      <MenuItem
                        onClick={() => restoreMutation.mutate(s.name)}
                        disabled={restoreMutation.isPending}
                      >
                        Restore
                      </MenuItem>
                    ) : (
                      <MenuItem
                        onClick={() => void onDelete(s.name)}
                        disabled={deleteMutation.isPending}
                        sx={{ color: 'error.main' }}
                      >
                        Soft-delete
                      </MenuItem>
                    )}
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {!secretsQuery.isLoading && secrets.length > 0 && (
        <Typography variant="body1" color="text.secondary" sx={{ mt: 1.5 }}>
          {secrets.length} secret{secrets.length === 1 ? '' : 's'}
        </Typography>
      )}

      {/* ── Add-secret dialog ──────────────────────────────────────────── */}
      <Dialog open={addOpen} onClose={() => setAddOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add secret</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5}>
            <Typography variant="body2" color="text.secondary">
              If a secret with this name already exists, a new version is written
              (the prior versions remain readable by version number).
            </Typography>
            <TextField
              label="Name"
              required
              fullWidth
              value={addName}
              onChange={(e) => setAddName(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))}
              placeholder="e.g. db-password"
              error={addNameInvalid}
              helperText={
                addNameInvalid
                  ? 'Invalid name — use [a-z0-9._-]{1,256}.'
                  : 'Lowercase, . - _ allowed. 1–256 chars. Matches Azure KV naming.'
              }
            />
            <TextField
              label="Value"
              required
              fullWidth
              multiline
              rows={5}
              value={addValue}
              onChange={(e) => setAddValue(e.target.value)}
              placeholder="hunter2"
              helperText="The plaintext secret value. Up to 1 MiB."
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setAddOpen(false)} disabled={putMutation.isPending}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => putMutation.mutate({ name: addName, value: addValue })}
            disabled={!addNameValid || addValue.length === 0 || putMutation.isPending}
          >
            {putMutation.isPending ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Reveal-value dialog ────────────────────────────────────────── */}
      <Dialog open={revealKey !== null} onClose={closeReveal} maxWidth="sm" fullWidth>
        <DialogTitle>{revealKey}</DialogTitle>
        <DialogContent>
          {revealMutation.isPending && <Typography variant="body1">Fetching…</Typography>}

          {/* Latest version is soft-deleted — no value to show until the
              user picks a prior version. */}
          {!revealMutation.isPending && softDeleted && !revealed && (
            <Stack spacing={2.5}>
              <Typography variant="body1">
                This secret's latest version is <strong>soft-deleted</strong>. You can{' '}
                <strong>Restore</strong> the latest version (it becomes readable again with
                its original value), or read a prior version by version number.
              </Typography>
              <Box>
                <Button
                  variant="contained"
                  startIcon={<Undo2 size={18} />}
                  onClick={() => revealKey && restoreMutation.mutate(revealKey)}
                  disabled={restoreMutation.isPending}
                >
                  {restoreMutation.isPending ? 'Restoring…' : 'Restore latest version'}
                </Button>
              </Box>
              {(() => {
                const row = secrets.find((s) => s.name === revealKey);
                const latest = row?.latest_version ?? 1;
                const choices = Array.from({ length: latest - 1 }, (_, i) => latest - 1 - i);
                if (choices.length === 0) {
                  return (
                    <Typography variant="body2" color="text.secondary">
                      No prior versions exist. Add a new version with "Add secret" to
                      restore access.
                    </Typography>
                  );
                }
                return (
                  <Box>
                    <FormLabel component="div" sx={{ mb: 1 }}>
                      Pick a prior version
                    </FormLabel>
                    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                      {choices.map((v) => (
                        <Button key={v} variant="outlined" size="small" onClick={() => fetchVersion(v)}>
                          v{v}
                        </Button>
                      ))}
                    </Stack>
                  </Box>
                );
              })()}
            </Stack>
          )}

          {revealed && (
            <Stack spacing={2.5}>
              <Typography variant="body2" color="text.secondary">
                Version {revealed.version} · created {fmtDate(revealed.created_at)}
                {revealed.deleted_at && ' · soft-deleted ' + fmtDate(revealed.deleted_at)}
                {revealVersion !== undefined && softDeleted && ' · viewing prior version'}
              </Typography>
              <Box>
                <FormLabel component="div" sx={{ mb: 1 }}>
                  Value
                </FormLabel>
                <Box
                  sx={{
                    fontFamily: 'monospace',
                    fontSize: 13,
                    bgcolor: 'action.hover',
                    border: 1,
                    borderColor: 'divider',
                    borderRadius: 1,
                    p: 1.5,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                    maxHeight: 240,
                    overflowY: 'auto',
                  }}
                >
                  {valueShown ? revealed.value : '••••••••••••'}
                </Box>
                <Button
                  size="small"
                  startIcon={valueShown ? <EyeOff size={16} /> : <Eye size={16} />}
                  onClick={() => setValueShown((s) => !s)}
                  sx={{ mt: 1 }}
                >
                  {valueShown ? 'Hide' : 'Show'}
                </Button>
              </Box>
              {revealed.metadata && Object.keys(revealed.metadata).length > 0 && (
                <Box>
                  <FormLabel component="div" sx={{ mb: 1 }}>
                    Metadata
                  </FormLabel>
                  <Box
                    sx={{
                      display: 'grid',
                      gridTemplateColumns: 'auto 1fr',
                      columnGap: 1.5,
                      rowGap: 0.5,
                      typography: 'body2',
                    }}
                  >
                    {Object.entries(revealed.metadata).map(([k, v]) => (
                      <Box key={k} sx={{ display: 'contents' }}>
                        <Box component="span" sx={{ color: 'text.secondary', fontFamily: 'monospace' }}>
                          {k}
                        </Box>
                        <Box component="span" sx={{ fontFamily: 'monospace' }}>
                          {v}
                        </Box>
                      </Box>
                    ))}
                  </Box>
                </Box>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          {revealed && (
            <Button
              variant="contained"
              startIcon={<Copy size={18} />}
              onClick={() => onCopyValue(revealed.value)}
            >
              Copy value
            </Button>
          )}
          <Button variant="outlined" onClick={closeReveal}>
            Close
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
