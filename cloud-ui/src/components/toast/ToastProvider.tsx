import { Alert, Snackbar } from '@wso2/oxygen-ui';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { ToastContext, type ToastApi, type ToastSeverity } from './ToastContext';

interface Toast {
  key: number;
  message: string;
  severity: ToastSeverity;
}

/**
 * Short-lived messages such as "Delete requested". Oxygen UI's notification
 * hook drives a notification centre, not toasts, so this is built on MUI's
 * Snackbar. Messages queue and show one at a time. Mount once at the app root.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Toast[]>([]);
  const [open, setOpen] = useState(true);
  const current = queue[0];

  const show = useCallback((message: string, severity: ToastSeverity = 'info') => {
    setQueue((q) => [...q, { key: Date.now() + Math.random(), message, severity }]);
    setOpen(true);
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      show,
      success: (m) => show(m, 'success'),
      error: (m) => show(m, 'error'),
    }),
    [show],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <Snackbar
        key={current?.key}
        open={Boolean(current) && open}
        autoHideDuration={current?.severity === 'error' ? 8000 : 5000}
        onClose={(_e, reason) => reason !== 'clickaway' && setOpen(false)}
        slotProps={{
          transition: {
            // Show the next queued toast, if any: with an empty queue there
            // is no current toast, so the Snackbar stays closed.
            onExited: () => {
              setQueue((q) => q.slice(1));
              setOpen(true);
            },
          },
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert severity={current?.severity} variant="filled" onClose={() => setOpen(false)}>
          {current?.message}
        </Alert>
      </Snackbar>
    </ToastContext.Provider>
  );
}
