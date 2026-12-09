import { Box, Card, CardContent, Typography } from '@wso2/oxygen-ui';
import { Fragment, type ReactNode } from 'react';

export interface Property {
  label: string;
  value: ReactNode;
  /** Show the value in monospace: IDs, addresses, CIDRs. */
  mono?: boolean;
}

/**
 * The label/value block at the top of a detail page. Pass `false` (e.g.
 * `b.description && {...}`) to leave an item out; pass '—' to show an
 * empty one.
 */
export function PropertyGrid({ items }: { items: (Property | false | null | undefined | '')[] }) {
  return (
    <Card>
      <CardContent>
        <Box
          component="dl"
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', sm: '180px 1fr' },
            columnGap: 3,
            rowGap: 1.5,
            m: 0,
          }}
        >
          {items.filter((p): p is Property => Boolean(p)).map((p) => (
            <Fragment key={p.label}>
              <Typography component="dt" variant="body2" color="text.secondary">
                {p.label}
              </Typography>
              <Typography
                component="dd"
                variant="body2"
                sx={{ m: 0, overflowWrap: 'anywhere', fontFamily: p.mono ? 'monospace' : undefined }}
              >
                {p.value}
              </Typography>
            </Fragment>
          ))}
        </Box>
      </CardContent>
    </Card>
  );
}
