import { Alert, Box, CircularProgress, Paper, Stack, Typography } from '@wso2/oxygen-ui';
import type { ReactNode } from 'react';

export function LoadingState({ label }: { label: string }) {
  return (
    <Paper variant="outlined">
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', justifyContent: 'center', py: 6 }}>
        <CircularProgress size={20} aria-label={label} />
        <Typography variant="body2" color="text.secondary">
          {label}
        </Typography>
      </Stack>
    </Paper>
  );
}

export function ErrorState({ message }: { message: string }) {
  return <Alert severity="error">{message}</Alert>;
}

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: ReactNode;
  action?: ReactNode;
  /** Optional muted hint rendered below the primary action — use for
   * secondary context (e.g. "You're the only member…") without promoting
   * it to a full CTA. */
  hint?: ReactNode;
}

export function EmptyState({ icon, title, description, action, hint }: EmptyStateProps) {
  return (
    <Paper variant="outlined">
      <Stack spacing={1.5} sx={{ alignItems: 'center', textAlign: 'center', py: 6, px: 3 }}>
        <Box sx={{ color: 'text.secondary', display: 'flex', '& svg': { width: 32, height: 32 } }}>{icon}</Box>
        <Typography variant="h6">{title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 480 }}>
          {description}
        </Typography>
        {action}
        {hint && (
          <Typography variant="body2" color="text.secondary">
            {hint}
          </Typography>
        )}
      </Stack>
    </Paper>
  );
}
