import { Tooltip } from '@wso2/oxygen-ui';
import type { ReactElement } from 'react';

/**
 * PermissionTooltip explains why a control is disabled, e.g. the caller lacks
 * the role to perform the action, only when `when` is true:
 *
 *   <PermissionTooltip when={!canWrite} reason="You need write access in this project to create VNets">
 *     <Button disabled={!canWrite} ...>Create VNet</Button>
 *   </PermissionTooltip>
 *
 * A disabled button gets no mouse events, so the tooltip hangs on a wrapping
 * span. When `when` is false the child renders unchanged, with no extra DOM.
 */
export function PermissionTooltip({
  when,
  reason,
  children,
}: {
  when: boolean;
  reason: string;
  children: ReactElement;
}) {
  if (!when) return children;
  return (
    <Tooltip title={reason} arrow>
      <span style={{ display: 'inline-flex' }} tabIndex={0}>
        {children}
      </span>
    </Tooltip>
  );
}
