import { Box, Typography } from '@wso2/oxygen-ui';
import { Fragment } from 'react';
import type { ParsedCidr } from '../../lib/cidr';

/** The range a valid CIDR covers: network, first and last host, and size. */
export function CidrPreview({ parsed }: { parsed: ParsedCidr }) {
  const rows: [string, string][] = [
    ['Network', `${parsed.network}/${parsed.prefix}`],
    ['First host', parsed.firstHost ?? '—'],
    ['Last host', parsed.lastHost ?? '—'],
    ['Total IPs', parsed.totalAddresses.toLocaleString()],
  ];
  return (
    <Box
      sx={{
        mt: 1,
        p: 1.5,
        display: 'grid',
        gridTemplateColumns: 'auto 1fr',
        columnGap: 2,
        rowGap: 0.5,
        borderRadius: 1,
        bgcolor: 'action.hover',
      }}
    >
      {rows.map(([key, value]) => (
        <Fragment key={key}>
          <Typography variant="caption" color="text.secondary">
            {key}
          </Typography>
          <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>
            {value}
          </Typography>
        </Fragment>
      ))}
    </Box>
  );
}
