import { Box, Button, IconButton, Stack, TextField, Typography } from '@wso2/oxygen-ui';
import { Plus, Trash2 } from '@wso2/oxygen-ui-icons-react';

export interface LabelPair {
  key: string;
  value: string;
}

export interface LabelEditorProps {
  labels: LabelPair[];
  onChange: (l: LabelPair[]) => void;
}

export function LabelEditor({ labels, onChange }: LabelEditorProps) {
  const add = () => {
    if (labels.length >= 50) return;
    onChange([...labels, { key: '', value: '' }]);
  };

  const remove = (i: number) => onChange(labels.filter((_, idx) => idx !== i));

  const update = (i: number, patch: Partial<LabelPair>) =>
    onChange(labels.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <Stack spacing={1}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        Labels{' '}
        <Typography component="span" variant="caption" color="text.secondary">
          (max 50)
        </Typography>
      </Typography>
      {labels.map((l, i) => (
        <Box
          key={i}
          sx={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr auto',
            gap: 1,
            alignItems: 'end',
          }}
        >
          <TextField
            label={i === 0 ? 'Key' : undefined}
            labelPlacement="top"
            size="small"
            fullWidth
            value={l.key}
            onChange={(e) => update(i, { key: e.target.value })}
            placeholder="team"
            slotProps={{ htmlInput: { 'aria-label': `Label ${i + 1} key` } }}
          />
          <TextField
            label={i === 0 ? 'Value' : undefined}
            labelPlacement="top"
            size="small"
            fullWidth
            value={l.value}
            onChange={(e) => update(i, { value: e.target.value })}
            placeholder="ml"
            slotProps={{ htmlInput: { 'aria-label': `Label ${i + 1} value` } }}
          />
          <IconButton size="small" onClick={() => remove(i)} aria-label="Remove label">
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
          disabled={labels.length >= 50}
        >
          Add label
        </Button>
      </Box>
    </Stack>
  );
}
