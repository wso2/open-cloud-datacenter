import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  TextField,
} from '@wso2/oxygen-ui';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { type ConfirmFn, type ConfirmOptions, ConfirmDialogContext } from './ConfirmDialogContext';

type Resolver = (ok: boolean) => void;

interface PendingDialog extends ConfirmOptions {
  resolve: Resolver;
}

/** Mount once at the app root. Provides the confirm dialog context to the entire tree. */
export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingDialog | null>(null);
  const [typed, setTyped] = useState('');
  // Stable ref so close() always resolves the right promise even if pending is
  // already null in a stale closure.
  const resolveRef = useRef<Resolver | null>(null);

  const confirmDialog = useCallback<ConfirmFn>((opts) => {
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
      setTyped('');
      setPending({ ...opts, resolve });
    });
  }, []);

  const close = (ok: boolean) => {
    resolveRef.current?.(ok);
    resolveRef.current = null;
    setPending(null);
    setTyped('');
  };

  const confirmLabel = pending?.confirmLabel ?? 'Confirm';
  const typeRequired = Boolean(pending?.typeToConfirm);
  const typeMatched = !typeRequired || typed === pending?.typeToConfirm;

  return (
    <ConfirmDialogContext.Provider value={confirmDialog}>
      {children}
      <Dialog open={pending !== null} onClose={() => close(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{pending?.title}</DialogTitle>
        <DialogContent>
          <DialogContentText>{pending?.body}</DialogContentText>
          {typeRequired && (
            <TextField
              sx={{ mt: 2 }}
              fullWidth
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              label={
                <>
                  Type{' '}
                  <Box component="span" sx={{ fontFamily: 'monospace', fontWeight: 600 }}>
                    {pending?.typeToConfirm}
                  </Box>{' '}
                  to confirm
                </>
              }
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button
            variant="contained"
            color={pending?.destructive ? 'error' : 'primary'}
            disabled={!typeMatched}
            onClick={() => close(true)}
          >
            {confirmLabel}
          </Button>
        </DialogActions>
      </Dialog>
    </ConfirmDialogContext.Provider>
  );
}
