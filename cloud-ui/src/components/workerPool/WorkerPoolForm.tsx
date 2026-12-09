/**
 * WorkerPoolForm — pure controlled form for a single worker pool entry.
 *
 * Consumed by:
 *   - ClusterCreateDrawer (step 2: Worker pools — inline add/edit form)
 *   - AddWorkerPoolDialog inside NodePoolsTab (post-create flow)
 *
 * All types, constants, and validation helpers live in workerPoolTypes.ts to
 * keep this file a pure-component module (react-refresh requirement).
 *
 * SizeCardGrid is exported so this form and the ClusterCreateDrawer
 * system-pool step share an identical size card grid.
 */
import {
  Box,
  Card,
  CardActionArea,
  FormControlLabel,
  FormLabel,
  IconButton,
  Slider,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@wso2/oxygen-ui';
import { Info } from '@wso2/oxygen-ui-icons-react';
import { useId } from 'react';
import { LabelEditor } from './LabelEditor';
import { TaintEditor } from './TaintEditor';
import {
  SIZES,
  validateWorkerPoolForm,
  type PoolSize,
  type WorkerPoolFormValue,
} from './workerPoolTypes';
import { useRadioGroupKeys } from '../form/useRadioGroupKeys';

interface SizeCardGridProps {
  /** Field label shown above the grid; the field is always required. */
  label: string;
  /** Extra explanation, shown in a tooltip next to the label. */
  info: string;
  value: PoolSize;
  onChange: (size: PoolSize) => void;
}

/** The node size picker: one selectable card per size profile, two per row. */
export function SizeCardGrid({ label, info, value, onChange }: SizeCardGridProps) {
  const labelId = useId();
  const radio = useRadioGroupKeys(SIZES.map((s) => s.id), value, onChange);
  return (
    <Box>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', mb: 1 }}>
        <FormLabel component="div" required id={labelId}>
          {label}
        </FormLabel>
        <Tooltip title={info} arrow>
          <IconButton size="small" aria-label={`About ${label.toLowerCase()}`} sx={{ p: 0.25 }}>
            <Info size={16} />
          </IconButton>
        </Tooltip>
      </Stack>
      <Box
        role="radiogroup"
        aria-labelledby={labelId}
        sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5 }}
      >
        {SIZES.map((s, i) => {
          const selected = value === s.id;
          return (
            <Card
              key={s.id}
              variant="outlined"
              sx={{
                borderColor: selected ? 'primary.main' : 'divider',
                bgcolor: selected ? 'action.selected' : 'background.paper',
              }}
            >
              <CardActionArea
                {...radio(i)}
                onClick={() => onChange(s.id)}
                sx={{ p: 2 }}
              >
                <Typography variant="body1" sx={{ fontWeight: 600 }}>
                  {s.label}
                </Typography>
                <Typography variant="body2">{s.specs}</Typography>
              </CardActionArea>
            </Card>
          );
        })}
      </Box>
    </Box>
  );
}

interface WorkerPoolFormProps {
  value: WorkerPoolFormValue;
  onChange: (patch: Partial<WorkerPoolFormValue>) => void;
  /** Names already taken — used for duplicate check. Does NOT include this pool's own current name. */
  existingNames: string[];
  /** When true, show validation messages (activate after first submit attempt). */
  showErrors?: boolean;
}

export function WorkerPoolForm({
  value,
  onChange,
  existingNames,
  showErrors = false,
}: WorkerPoolFormProps) {
  const errors = showErrors ? validateWorkerPoolForm(value, existingNames) : {};
  const countLabelId = useId();
  const diskLabelId = useId();

  return (
    <Stack spacing={2.5}>
      <TextField
        label="Pool name"
        labelPlacement="top"
        required
        fullWidth
        autoFocus
        value={value.name}
        onChange={(e) => onChange({ name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
        placeholder="workers-01"
        error={Boolean(errors.name)}
        helperText={
          errors.name ??
          'Lowercase, hyphens allowed. Must start with a letter, max 40 chars. "system" is reserved.'
        }
      />

      <SizeCardGrid
        label="Node size"
        info="Each node in this pool uses this size profile."
        value={value.size}
        onChange={(size) => onChange({ size })}
      />

      <Box>
        <FormLabel component="div" id={countLabelId}>
          Node count
        </FormLabel>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
          <Slider
            min={1}
            max={50}
            step={1}
            value={value.count}
            onChange={(_e, v) => onChange({ count: v as number })}
            aria-labelledby={countLabelId}
            sx={{ flex: 1 }}
          />
          <Typography variant="body2" sx={{ minWidth: 80, fontWeight: 600 }}>
            {value.count} {value.count === 1 ? 'node' : 'nodes'}
          </Typography>
        </Stack>
        <Typography variant="caption" color={errors.count ? 'error.main' : 'text.secondary'}>
          {errors.count ?? '1 to 50 nodes.'}
        </Typography>
      </Box>

      <Box>
        <FormLabel component="div" id={diskLabelId}>
          Override disk size
        </FormLabel>
        <FormControlLabel
          control={
            <Switch
              checked={value.diskOverride}
              onChange={(e) => onChange({ diskOverride: e.target.checked })}
            />
          }
          label={value.diskOverride ? 'Custom disk size' : 'Use size default'}
        />
        {value.diskOverride && (
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mt: 1 }}>
            <Slider
              min={40}
              max={500}
              step={10}
              value={value.diskGb}
              onChange={(_e, v) => onChange({ diskGb: v as number })}
              aria-labelledby={diskLabelId}
              sx={{ flex: 1 }}
            />
            <Typography variant="body2" sx={{ minWidth: 80, fontWeight: 600 }}>
              {value.diskGb} GB
            </Typography>
          </Stack>
        )}
      </Box>

      <TaintEditor taints={value.taints} onChange={(taints) => onChange({ taints })} />
      <LabelEditor labels={value.labels} onChange={(labels) => onChange({ labels })} />
    </Stack>
  );
}
