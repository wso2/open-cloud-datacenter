import { IconButton, Menu } from '@wso2/oxygen-ui';
import { Ellipsis } from '@wso2/oxygen-ui-icons-react';
import { type ReactNode, useState } from 'react';

/**
 * The "…" menu at the end of a table row. Children are MenuItems; a click on
 * one closes the menu. Clicks don't reach the row, so opening the menu doesn't
 * open the row's detail page.
 */
export function RowActions({ label, children }: { label: string; children: ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <IconButton size="small" aria-label={label} onClick={(e) => setAnchor(e.currentTarget)}>
        <Ellipsis size={18} />
      </IconButton>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        onClick={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        {children}
      </Menu>
    </span>
  );
}
