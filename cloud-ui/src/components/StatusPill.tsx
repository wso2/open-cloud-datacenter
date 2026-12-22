import { Box, Stack, Typography } from '@wso2/oxygen-ui';

/**
 * A resource status as a coloured dot and its name, as in Oxygen UI's listing
 * template. Statuses align with dc-api's ResourceStatus enum
 * (PENDING/ACTIVE/FAILED/DELETING) plus a few aliases the UI surfaces
 * for clarity (e.g. "Available" for a ready image). `label` overrides the
 * text, for states the enum has no word for (e.g. an image's download
 * progress).
 */

export type Status =
  | 'ACTIVE'
  | 'PENDING'
  | 'FAILED'
  | 'DELETING'
  | 'STOPPED'
  | 'AVAILABLE'
  | 'UPDATING';

const labels: Record<Status, string> = {
  ACTIVE: 'Active',
  PENDING: 'Creating',
  FAILED: 'Failed',
  DELETING: 'Deleting',
  STOPPED: 'Stopped',
  AVAILABLE: 'Available',
  UPDATING: 'Updating',
};

const dotColor = (status: Status): string => {
  switch (status) {
    case 'ACTIVE':
    case 'AVAILABLE':
      return 'success.main';
    case 'PENDING':
    case 'UPDATING':
      return 'warning.main';
    case 'FAILED':
      return 'error.main';
    case 'DELETING':
      return 'info.main';
    case 'STOPPED':
    default:
      return 'text.disabled';
  }
};

export default function StatusPill({ status, label }: { status: Status | string; label?: string }) {
  const upper = status.toUpperCase() as Status;
  return (
    <Stack direction="row" spacing={1} component="span" sx={{ alignItems: 'center', display: 'inline-flex' }}>
      <Box component="span" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: dotColor(upper), flexShrink: 0 }} />
      <Typography variant="body2" component="span" sx={{ whiteSpace: 'nowrap' }}>
        {label ?? labels[upper] ?? status}
      </Typography>
    </Stack>
  );
}
