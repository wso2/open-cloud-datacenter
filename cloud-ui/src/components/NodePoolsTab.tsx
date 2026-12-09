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
  Slider,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@wso2/oxygen-ui';
import { Boxes, Plus, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useId, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { fmtDate } from '../lib/date';
import { EmptyState, ErrorState, LoadingState } from './list/PageStates';
import { RowActions } from './list/RowActions';
import { SelectField } from './form/SelectField';
import { useToast } from './toast/useToast';
import { useConfirmDialog } from './useConfirmDialog';
import {
  LabelEditor,
  type LabelPair,
} from './workerPool/LabelEditor';
import {
  TaintEditor,
  type NodePoolTaint,
} from './workerPool/TaintEditor';
import { WorkerPoolForm } from './workerPool/WorkerPoolForm';
import {
  defaultWorkerPoolFormValue,
  workerPoolFormIsValid,
  type WorkerPoolFormValue,
} from './workerPool/workerPoolTypes';

// ── Types ─────────────────────────────────────────────────────────────────────

interface NodePool {
  name: string;
  role: 'system' | 'worker';
  size: 'small' | 'medium' | 'large' | 'xlarge';
  count: number;
  disk_gb?: number;
  taints?: NodePoolTaint[];
  labels?: Record<string, string>;
  status: 'provisioning' | 'ready' | 'scaling' | 'deleting' | 'failed';
  created_at: string;
}

const SIZES = [
  { id: 'small', label: 'Small', specs: '2 vCPU · 4 GB RAM · 40 GB disk' },
  { id: 'medium', label: 'Medium', specs: '4 vCPU · 8 GB RAM · 40 GB disk' },
  { id: 'large', label: 'Large', specs: '8 vCPU · 16 GB RAM · 80 GB disk' },
  { id: 'xlarge', label: 'X-Large', specs: '16 vCPU · 32 GB RAM · 160 GB disk' },
] as const;

type Size = (typeof SIZES)[number]['id'];

// ── Helpers ───────────────────────────────────────────────────────────────────

function statusBadge(status: NodePool['status']) {
  const colorMap: Record<NodePool['status'], 'success' | 'warning' | 'error' | 'info'> = {
    ready: 'success',
    provisioning: 'info',
    scaling: 'info',
    deleting: 'warning',
    failed: 'error',
  };
  return <Chip size="small" variant="outlined" color={colorMap[status]} label={status} />;
}

function sizeLabel(s: Size) {
  return SIZES.find((x) => x.id === s)?.label ?? s;
}

// ── Scale dialog ──────────────────────────────────────────────────────────────

interface ScaleDialogProps {
  open: boolean;
  pool: NodePool;
  clusterId: string;
  onClose: () => void;
}

function ScaleDialog({ open, pool, clusterId, onClose }: ScaleDialogProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const countLabelId = useId();

  const SYSTEM_OPTIONS: Array<1 | 3 | 5> = [1, 3, 5];
  const nextSystemOptions = SYSTEM_OPTIONS.filter((n) => n > pool.count);
  const atSystemMax = pool.role === 'system' && pool.count >= 5;

  const [newCount, setNewCount] = useState(() =>
    pool.role === 'system' ? (nextSystemOptions[0] ?? pool.count) : pool.count,
  );

  const scaleMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.PATCH(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}/node-pools/{pool_name}',
        {
          params: {
            path: {
              tenant_id: tenantId!,
              project_id: projectId!,
              id: clusterId,
              pool_name: pool.name,
            },
          },
          body: { count: newCount } as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Scale request accepted — pool transitioning');
      queryClient.invalidateQueries({ queryKey: ['node-pools', tenantId, projectId, clusterId] });
      onClose();
    },
    onError: (e: Error) => toast.error(`Scale failed: ${e.message}`),
  });

  const scalingDown = pool.role === 'worker' && newCount < pool.count;
  const drainCount = pool.count - newCount;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Scale pool &quot;{pool.name}&quot;</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          {pool.role === 'system' ? (
            atSystemMax ? (
              <Typography variant="body1">
                This system pool is already at maximum capacity (5 nodes).
              </Typography>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary">
                  System pool count is constrained to {'{1, 3, 5}'}. Only upward transitions are
                  permitted. Current count: {pool.count}.
                </Typography>
                <SelectField
                  label="New count"
                  value={String(newCount)}
                  onChange={(v) => setNewCount(Number(v) as 1 | 3 | 5)}
                  options={nextSystemOptions.map((n) => ({
                    value: String(n),
                    label: `${n} node${n !== 1 ? 's' : ''} ${
                      n === 3 ? '(HA)' : n === 5 ? '(large HA)' : '(dev)'
                    }`,
                  }))}
                />
              </>
            )
          ) : (
            <>
              <Box>
                <FormLabel component="div" id={countLabelId}>
                  Node count
                </FormLabel>
                <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
                  <Slider
                    min={1}
                    max={50}
                    step={1}
                    value={newCount}
                    onChange={(_e, v) => setNewCount(v as number)}
                    aria-labelledby={countLabelId}
                    sx={{ flex: 1 }}
                  />
                  <Typography variant="body2" sx={{ minWidth: 80, fontWeight: 600 }}>
                    {newCount} {newCount === 1 ? 'node' : 'nodes'}
                  </Typography>
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  1 to 50 nodes.
                </Typography>
              </Box>
              {scalingDown && (
                <Typography variant="body2" color="warning.main">
                  This will drain {drainCount} node{drainCount > 1 ? 's' : ''}. Running workloads
                  will be rescheduled or evicted.
                </Typography>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={onClose} disabled={scaleMutation.isPending}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => scaleMutation.mutate()}
          disabled={
            scaleMutation.isPending ||
            atSystemMax ||
            (pool.role === 'system' && nextSystemOptions.length === 0) ||
            newCount === pool.count
          }
        >
          {scaleMutation.isPending ? 'Scaling…' : 'Scale'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ── Edit taints/labels dialog ─────────────────────────────────────────────────

interface EditPoolDialogProps {
  open: boolean;
  pool: NodePool;
  clusterId: string;
  onClose: () => void;
}

function EditPoolDialog({ open, pool, clusterId, onClose }: EditPoolDialogProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  const [taints, setTaints] = useState<NodePoolTaint[]>(() => pool.taints ?? []);
  const [labels, setLabels] = useState<LabelPair[]>(() =>
    Object.entries(pool.labels ?? {}).map(([key, value]) => ({ key, value })),
  );

  const patchMutation = useMutation({
    mutationFn: async () => {
      const labelMap: Record<string, string> = {};
      for (const { key, value } of labels) {
        if (key) labelMap[key] = value;
      }
      const { error } = await api.PATCH(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}/node-pools/{pool_name}',
        {
          params: {
            path: {
              tenant_id: tenantId!,
              project_id: projectId!,
              id: clusterId,
              pool_name: pool.name,
            },
          },
          body: { taints, labels: labelMap } as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Taints/labels updated');
      queryClient.invalidateQueries({ queryKey: ['node-pools', tenantId, projectId, clusterId] });
      onClose();
    },
    onError: (e: Error) => toast.error(`Update failed: ${e.message}`),
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      slotProps={{ paper: { sx: { maxWidth: 700 } } }}
    >
      <DialogTitle>Edit pool &quot;{pool.name}&quot;</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          <TaintEditor taints={taints} onChange={setTaints} />
          <LabelEditor labels={labels} onChange={setLabels} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={onClose} disabled={patchMutation.isPending}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => patchMutation.mutate()}
          disabled={patchMutation.isPending}
        >
          {patchMutation.isPending ? 'Saving…' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ── Add worker pool dialog ────────────────────────────────────────────────────

interface AddWorkerPoolDialogProps {
  open: boolean;
  clusterId: string;
  existingPoolNames: string[];
  onClose: () => void;
}

function AddWorkerPoolDialog({
  open,
  clusterId,
  existingPoolNames,
  onClose,
}: AddWorkerPoolDialogProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  const [formValue, setFormValue] = useState<WorkerPoolFormValue>(defaultWorkerPoolFormValue);
  const [showErrors, setShowErrors] = useState(false);

  const canSubmit = workerPoolFormIsValid(formValue, existingPoolNames);

  const reset = useCallback(() => {
    setFormValue(defaultWorkerPoolFormValue());
    setShowErrors(false);
  }, []);

  const createMutation = useMutation({
    mutationFn: async () => {
      const labelMap: Record<string, string> = {};
      for (const { key, value } of formValue.labels) {
        if (key) labelMap[key] = value;
      }
      const body: Record<string, unknown> = {
        name: formValue.name,
        size: formValue.size,
        count: formValue.count,
        taints: formValue.taints,
        labels: labelMap,
      };
      if (formValue.diskOverride) body.disk_gb = formValue.diskGb;

      const { error } = await api.POST(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}/node-pools',
        {
          params: {
            path: { tenant_id: tenantId!, project_id: projectId!, id: clusterId },
          },
          body: body as never,
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Worker pool creation accepted — provisioning started');
      queryClient.invalidateQueries({ queryKey: ['node-pools', tenantId, projectId, clusterId] });
      reset();
      onClose();
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  const handleSubmit = () => {
    setShowErrors(true);
    if (!canSubmit) return;
    createMutation.mutate();
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      slotProps={{ paper: { sx: { maxWidth: 700 } } }}
    >
      <DialogTitle>Add worker pool</DialogTitle>
      <DialogContent>
        <WorkerPoolForm
          value={formValue}
          onChange={(patch) => setFormValue((prev) => ({ ...prev, ...patch }))}
          existingNames={existingPoolNames}
          showErrors={showErrors}
        />
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={handleClose} disabled={createMutation.isPending}>
          Cancel
        </Button>
        <Button variant="contained" onClick={handleSubmit} disabled={createMutation.isPending}>
          {createMutation.isPending ? 'Creating…' : 'Add pool'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ── Main NodePoolsTab ──────────────────────────────────────────────────────────

interface NodePoolsTabProps {
  clusterId: string;
  clusterStatus: string;
}

export default function NodePoolsTab({ clusterId, clusterStatus }: NodePoolsTabProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();

  const [addOpen, setAddOpen] = useState(false);
  const [scalePool, setScalePool] = useState<NodePool | null>(null);
  const [editPool, setEditPool] = useState<NodePool | null>(null);

  const poolsQuery = useQuery({
    queryKey: ['node-pools', tenantId, projectId, clusterId],
    enabled: Boolean(tenantId) && Boolean(projectId) && Boolean(clusterId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}/node-pools',
        {
          params: { path: { tenant_id: tenantId!, project_id: projectId!, id: clusterId } },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as NodePool[];
    },
    refetchInterval: (q) => {
      const pools = q.state.data as NodePool[] | undefined;
      const transitioning = pools?.some(
        (p) => p.status === 'provisioning' || p.status === 'scaling' || p.status === 'deleting',
      );
      return transitioning ? 4_000 : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (poolName: string) => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/clusters/{id}/node-pools/{pool_name}',
        {
          params: {
            path: {
              tenant_id: tenantId!,
              project_id: projectId!,
              id: clusterId,
              pool_name: poolName,
            },
          },
        },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete accepted — pool draining');
      queryClient.invalidateQueries({ queryKey: ['node-pools', tenantId, projectId, clusterId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (pool: NodePool) => {
    const ok = await confirmDialog({
      title: `Delete worker pool "${pool.name}"?`,
      body: `This drains all ${pool.count} node${pool.count > 1 ? 's' : ''}. Running workloads will be rescheduled or evicted. This cannot be undone.`,
      confirmLabel: 'Delete pool',
      destructive: true,
      typeToConfirm: pool.name,
    });
    if (!ok) return;
    deleteMutation.mutate(pool.name);
  };

  const pools = poolsQuery.data ?? [];
  const clusterActive = clusterStatus === 'ACTIVE';
  const existingNames = pools.map((p) => p.name);

  // Taint and label counts are dotted-underlined; hovering shows the entries.
  const detailTrigger = (text: string, detail: ReactNode) => (
    <Tooltip title={detail} describeChild>
      <Box component="span" sx={{ cursor: 'default', textDecoration: 'underline dotted' }}>
        {text}
      </Box>
    </Tooltip>
  );

  return (
    <Card sx={{ p: 2, mt: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ mb: 1.5, alignItems: 'center' }}>
        <Button
          variant="contained"
          startIcon={<Plus size={18} />}
          onClick={() => setAddOpen(true)}
          disabled={!clusterActive}
        >
          Add worker pool
        </Button>
        <Button
          variant="text"
          startIcon={<RefreshCw size={18} />}
          onClick={() => poolsQuery.refetch()}
          disabled={poolsQuery.isFetching}
        >
          Refresh
        </Button>
        {!clusterActive && (
          <Typography variant="body2" color="text.secondary">
            Available once the cluster is Active.
          </Typography>
        )}
      </Stack>

      {poolsQuery.isLoading && <LoadingState label="Loading node pools…" />}

      {poolsQuery.isError && !poolsQuery.isLoading && (
        <ErrorState
          message={`Failed to load node pools: ${(poolsQuery.error as Error).message}`}
        />
      )}

      {!poolsQuery.isLoading && !poolsQuery.isError && pools.length === 0 && (
        <EmptyState
          icon={<Boxes />}
          title="No node pools yet"
          description="The system pool will appear here once the cluster is active. Add worker pools to schedule your workloads."
        />
      )}

      {!poolsQuery.isLoading && !poolsQuery.isError && pools.length > 0 && (
        <>
          <Table size="small" aria-label="Node pools">
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Role</TableCell>
                <TableCell>Size</TableCell>
                <TableCell>Count</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Taints</TableCell>
                <TableCell>Labels</TableCell>
                <TableCell>Created</TableCell>
                <TableCell sx={{ width: 40 }} />
              </TableRow>
            </TableHead>
            <TableBody>
              {pools.map((pool) => {
                const taintCount = pool.taints?.length ?? 0;
                const labelCount = Object.keys(pool.labels ?? {}).length;
                return (
                  <TableRow key={pool.name}>
                    <TableCell>
                      <Typography
                        component="span"
                        variant="body2"
                        sx={{ color: 'primary.main', fontWeight: 600 }}
                      >
                        {pool.name}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        size="small"
                        color={pool.role === 'system' ? 'info' : 'success'}
                        label={pool.role}
                        sx={{ fontWeight: 600 }}
                      />
                    </TableCell>
                    <TableCell>{sizeLabel(pool.size)}</TableCell>
                    <TableCell>{pool.count}</TableCell>
                    <TableCell>{statusBadge(pool.status)}</TableCell>
                    <TableCell sx={{ color: 'text.secondary' }}>
                      {taintCount > 0
                        ? detailTrigger(
                            `${taintCount} taint${taintCount !== 1 ? 's' : ''}`,
                            <div>
                              {pool.taints!.map((t, i) => (
                                <div key={i}>
                                  {t.key}
                                  {t.value ? `=${t.value}` : ''}: {t.effect}
                                </div>
                              ))}
                            </div>,
                          )
                        : '—'}
                    </TableCell>
                    <TableCell sx={{ color: 'text.secondary' }}>
                      {labelCount > 0
                        ? detailTrigger(
                            `${labelCount} label${labelCount !== 1 ? 's' : ''}`,
                            <div>
                              {Object.entries(pool.labels!).map(([k, v]) => (
                                <div key={k}>
                                  {k}: {v}
                                </div>
                              ))}
                            </div>,
                          )
                        : '—'}
                    </TableCell>
                    <TableCell sx={{ color: 'text.secondary' }}>{fmtDate(pool.created_at)}</TableCell>
                    <TableCell>
                      <RowActions label={`Actions for ${pool.name}`}>
                        {pool.role === 'system' && (
                          <MenuItem
                            onClick={() => setScalePool(pool)}
                            disabled={!clusterActive || pool.count >= 5 || pool.status !== 'ready'}
                          >
                            {pool.count >= 5 ? 'Scale up (at maximum)' : 'Scale up'}
                          </MenuItem>
                        )}
                        {/* An array, not a Fragment: MUI Menu does not accept Fragment children. */}
                        {pool.role === 'worker' && [
                          <MenuItem
                            key="scale"
                            onClick={() => setScalePool(pool)}
                            disabled={!clusterActive || pool.status !== 'ready'}
                          >
                            Scale
                          </MenuItem>,
                          <MenuItem
                            key="edit"
                            onClick={() => setEditPool(pool)}
                            disabled={!clusterActive || pool.status !== 'ready'}
                          >
                            Edit taints/labels
                          </MenuItem>,
                          <MenuItem
                            key="delete"
                            onClick={() => void onDelete(pool)}
                            disabled={
                              !clusterActive ||
                              deleteMutation.isPending ||
                              pool.status === 'deleting'
                            }
                            sx={{ color: 'error.main' }}
                          >
                            Delete
                          </MenuItem>,
                        ]}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <Typography variant="body1" color="text.secondary" sx={{ mt: 1.5 }}>
            {pools.length} pool{pools.length !== 1 ? 's' : ''} ·{' '}
            {pools.reduce((acc, p) => acc + p.count, 0)} total nodes
          </Typography>
        </>
      )}

      <AddWorkerPoolDialog
        open={addOpen}
        clusterId={clusterId}
        existingPoolNames={existingNames}
        onClose={() => setAddOpen(false)}
      />

      {scalePool && (
        <ScaleDialog
          open={true}
          pool={scalePool}
          clusterId={clusterId}
          onClose={() => setScalePool(null)}
        />
      )}

      {editPool && (
        <EditPoolDialog
          open={true}
          pool={editPool}
          clusterId={clusterId}
          onClose={() => setEditPool(null)}
        />
      )}
    </Card>
  );
}
