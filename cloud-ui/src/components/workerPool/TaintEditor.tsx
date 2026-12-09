import { Box, Button, IconButton, MenuItem, Stack, TextField, Typography } from '@wso2/oxygen-ui';
import { Plus, Trash2 } from '@wso2/oxygen-ui-icons-react';

export interface NodePoolTaint {
  key: string;
  value?: string;
  effect: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute';
}

const TAINT_EFFECTS = ['NoSchedule', 'PreferNoSchedule', 'NoExecute'] as const;
type TaintEffect = (typeof TAINT_EFFECTS)[number];

export interface TaintEditorProps {
  taints: NodePoolTaint[];
  onChange: (t: NodePoolTaint[]) => void;
}

export function TaintEditor({ taints, onChange }: TaintEditorProps) {
  const add = () => {
    if (taints.length >= 10) return;
    onChange([...taints, { key: '', effect: 'NoSchedule' }]);
  };

  const remove = (i: number) => onChange(taints.filter((_, idx) => idx !== i));

  const update = (i: number, patch: Partial<NodePoolTaint>) =>
    onChange(taints.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));

  return (
    <Stack spacing={1}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        Taints{' '}
        <Typography component="span" variant="caption" color="text.secondary">
          (max 10)
        </Typography>
      </Typography>
      {taints.map((t, i) => (
        <Box
          key={i}
          sx={{
            display: 'grid',
            // minmax(0, ...) lets cells shrink below their content's intrinsic
            // width — without this, the Effect dropdown's "PreferNoSchedule"
            // text expands its cell past the 140px allowance and pushes the
            // delete button off the right edge of the worker-pool container.
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 140px) auto',
            gap: 1,
            alignItems: 'end',
          }}
        >
          <TextField
            label={i === 0 ? 'Key' : undefined}
            labelPlacement="top"
            size="small"
            fullWidth
            value={t.key}
            onChange={(e) => update(i, { key: e.target.value })}
            placeholder="nvidia.com/gpu"
            slotProps={{ htmlInput: { 'aria-label': `Taint ${i + 1} key` } }}
          />
          <TextField
            label={i === 0 ? 'Value (optional)' : undefined}
            labelPlacement="top"
            size="small"
            fullWidth
            value={t.value ?? ''}
            onChange={(e) => update(i, { value: e.target.value || undefined })}
            placeholder="present"
            slotProps={{ htmlInput: { 'aria-label': `Taint ${i + 1} value` } }}
          />
          <TextField
            select
            label={i === 0 ? 'Effect' : undefined}
            labelPlacement="top"
            size="small"
            fullWidth
            value={t.effect}
            onChange={(e) => update(i, { effect: (e.target.value || 'NoSchedule') as TaintEffect })}
            slotProps={{
              select: { SelectDisplayProps: { 'aria-label': `Taint ${i + 1} effect` } },
            }}
          >
            {TAINT_EFFECTS.map((e) => (
              <MenuItem key={e} value={e}>
                {e}
              </MenuItem>
            ))}
          </TextField>
          <IconButton size="small" onClick={() => remove(i)} aria-label="Remove taint">
            <Trash2 size={18} />
          </IconButton>
        </Box>
      ))}
      <Box>
        <Button
          variant="outlined"
          size="small"
          startIcon={<Plus size={16} />}
          onClick={add}
          disabled={taints.length >= 10}
        >
          Add taint
        </Button>
      </Box>
    </Stack>
  );
}
