import { useCallback } from 'react';
import { useToast } from './useToast';

/**
 * Copies text and reports the outcome in a toast: success only once the
 * write has finished, an error if the browser refuses or has no clipboard
 * (e.g. a page served over plain http). Resolves to whether it copied.
 */
export function useCopyToClipboard() {
  const toast = useToast();
  return useCallback(
    async (text: string, successMessage = 'Copied to clipboard') => {
      try {
        await navigator.clipboard.writeText(text);
        toast.success(successMessage);
        return true;
      } catch {
        toast.error('Copy failed. Select the text and copy it yourself.');
        return false;
      }
    },
    [toast],
  );
}
