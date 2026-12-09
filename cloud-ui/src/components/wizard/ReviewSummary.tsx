import { Box, Paper, Typography } from '@wso2/oxygen-ui';
import { Fragment, type ReactNode } from 'react';

export interface ReviewRow {
  key: string;
  value: ReactNode;
  /** When true the row is omitted from the rendered grid entirely. */
  hidden?: boolean;
}

export function ReviewSummary({ rows }: { rows: ReviewRow[] }) {
  const visible = rows.filter((r) => !r.hidden);
  if (visible.length === 0) return null;
  return (
    <Paper variant="outlined" sx={{ p: 3 }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: '180px 1fr', rowGap: 1, columnGap: 2 }}>
        {visible.map((row, i) => (
          <Fragment key={i}>
            <Typography variant="body2" color="text.secondary">
              {row.key}
            </Typography>
            <Typography variant="body2" component="div">
              {row.value}
            </Typography>
          </Fragment>
        ))}
      </Box>
    </Paper>
  );
}
