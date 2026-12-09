import { Alert, AlertTitle, Box, Button, IconButton, Stack, Typography } from '@wso2/oxygen-ui';
import { Copy, Download, Eye, EyeOff, KeyRound, X } from '@wso2/oxygen-ui-icons-react';
import { useState } from 'react';
import { useToast } from './toast/useToast';

/**
 * "Shown-once" secrets banner — used after VM create (SSH key + console
 * password), cluster create (kubeconfig), and service-account create (token).
 * dc-api intentionally never persists these; the banner is the user's only
 * chance to copy/save.
 *
 * Each `Secret` becomes a row with a label, the value rendered as a
 * monospace code block, and copy + (optional) download actions.
 */
export interface Secret {
  label: string;
  value: string;
  filename?: string; // if set, "Download" button writes a file with this name
  multiline?: boolean; // PEM keys etc. — use a tall block; passwords use a one-liner
}

interface SecretRevealBannerProps {
  title: string;
  description: string;
  secrets: Secret[];
  onDismiss: () => void;
  /** Called once a secret is on the clipboard; a failed copy shows an error instead. */
  onCopy: (label: string) => void;
}

// Mask uses a fixed-width placeholder so the on-screen length doesn't
// leak the secret's actual length (shoulder-surfing defence).
const SHORT_MASK = '••••••••••••';
const MULTILINE_MASK = '(value hidden — click Show to reveal)';

export default function SecretRevealBanner({
  title,
  description,
  secrets,
  onDismiss,
  onCopy,
}: SecretRevealBannerProps) {
  const toast = useToast();
  // Per-label visibility. Default to all-hidden; the user explicitly clicks
  // Show on the value they need to inspect, then can Hide again. Copy and
  // Download work regardless — they pull the real value, not the displayed
  // one, so the user doesn't have to reveal to copy.
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const isShown = (label: string) => Boolean(shown[label]);
  const toggle = (label: string) => setShown((prev) => ({ ...prev, [label]: !prev[label] }));

  const handleCopy = async (s: Secret) => {
    try {
      await navigator.clipboard.writeText(s.value);
      onCopy(s.label);
    } catch {
      toast.error('Copy failed. Select the text and copy it yourself.');
    }
  };

  const handleDownload = (s: Secret) => {
    if (!s.filename) return;
    const blob = new Blob([s.value], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = s.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Alert
      severity="warning"
      icon={<KeyRound size={20} />}
      action={
        <IconButton size="small" aria-label="Dismiss" onClick={onDismiss}>
          <X size={18} />
        </IconButton>
      }
      sx={{ '& .MuiAlert-message': { flex: 1, minWidth: 0 } }}
    >
      <AlertTitle>{title}</AlertTitle>
      <Typography variant="body2" sx={{ mb: 1.5 }}>
        {description}
      </Typography>
      <Stack spacing={1.5}>
        {secrets.map((s) => {
          const reveal = isShown(s.label);
          const displayValue = reveal ? s.value : s.multiline ? MULTILINE_MASK : SHORT_MASK;
          return (
            <Box key={s.label}>
              <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>
                {s.label}
              </Typography>
              <Box
                sx={{
                  fontFamily: 'monospace',
                  fontSize: 13,
                  whiteSpace: s.multiline ? 'pre' : 'nowrap',
                  overflow: 'auto',
                  maxHeight: s.multiline ? 180 : undefined,
                  p: 1,
                  borderRadius: 1,
                  bgcolor: 'background.paper',
                  border: 1,
                  borderColor: 'divider',
                }}
              >
                {displayValue}
              </Box>
              <Stack direction="row" spacing={1} sx={{ mt: 0.5 }}>
                <Button
                  size="small"
                  startIcon={reveal ? <EyeOff size={16} /> : <Eye size={16} />}
                  onClick={() => toggle(s.label)}
                  aria-label={reveal ? 'Hide value' : 'Show value'}
                >
                  {reveal ? 'Hide' : 'Show'}
                </Button>
                {s.filename && (
                  <Button size="small" startIcon={<Download size={16} />} onClick={() => handleDownload(s)}>
                    Download
                  </Button>
                )}
                <Button size="small" startIcon={<Copy size={16} />} onClick={() => void handleCopy(s)}>
                  Copy
                </Button>
              </Stack>
            </Box>
          );
        })}
      </Stack>
    </Alert>
  );
}
