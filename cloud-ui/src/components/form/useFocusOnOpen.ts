import { useEffect, useRef } from 'react';

/**
 * Focuses the returned ref's element each time `open` turns true.
 *
 * For a panel that can open on top of another panel: there `autoFocus` loses
 * to the panels' focus traps, which leave focus on the new panel itself. This
 * focuses the field after they have run.
 */
export function useFocusOnOpen<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => ref.current?.focus());
    return () => window.clearTimeout(timer);
  }, [open]);
  return ref;
}
