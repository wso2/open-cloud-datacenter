import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OxygenTheme, OxygenUIThemeProvider } from '@wso2/oxygen-ui';
import { ToastProvider } from './ToastProvider';
import { useToast } from './useToast';
import { useCopyToClipboard } from './useCopyToClipboard';

function Buttons() {
  const toast = useToast();
  const copy = useCopyToClipboard();
  return (
    <>
      <button type="button" onClick={() => { toast.success('first'); toast.success('second'); }}>
        two toasts
      </button>
      <button type="button" onClick={() => toast.success('first')}>
        one toast
      </button>
      <button type="button" onClick={() => toast.success('later')}>
        later toast
      </button>
      <button type="button" onClick={() => void copy('text')}>
        copy
      </button>
    </>
  );
}

function renderApp() {
  return render(
    <OxygenUIThemeProvider theme={OxygenTheme}>
      <ToastProvider>
        <Buttons />
      </ToastProvider>
    </OxygenUIThemeProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('ToastProvider', () => {
  it('shows a queued toast once the one before it closes', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole('button', { name: 'two toasts' }));
    expect(screen.getByText('first')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByText('second')).toBeInTheDocument());
    expect(screen.queryByText('first')).not.toBeInTheDocument();
  });

  it('does not bring back a closing toast when another arrives during its exit', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole('button', { name: 'one toast' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    // Still animating out when the next one arrives.
    await user.click(screen.getByRole('button', { name: 'later toast' }));

    await waitFor(() => expect(screen.getByText('later')).toBeInTheDocument());
    expect(screen.queryByText('first')).not.toBeInTheDocument();
  });
});

describe('useCopyToClipboard', () => {
  it('reports success only after the clipboard write succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    renderApp();
    await act(async () => screen.getByRole('button', { name: 'copy' }).click());
    expect(writeText).toHaveBeenCalledWith('text');
    expect(await screen.findByText('Copied to clipboard')).toBeInTheDocument();
  });

  it('reports an error when the clipboard refuses', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    renderApp();
    await act(async () => screen.getByRole('button', { name: 'copy' }).click());
    expect(await screen.findByText(/Copy failed/)).toBeInTheDocument();
    expect(screen.queryByText('Copied to clipboard')).not.toBeInTheDocument();
  });
});
