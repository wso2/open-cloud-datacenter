import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@wso2/oxygen-ui';
import { CircleAlert } from '@wso2/oxygen-ui-icons-react';
import { isRouteErrorResponse, useRouteError } from 'react-router-dom';

/**
 * Render-error fallbacks, in two layers:
 *
 *  - RouteErrorFallback is the one that actually fires for page crashes.
 *    Data routers (createBrowserRouter) install their own error boundary
 *    at every route level and NEVER let render errors propagate out of
 *    RouterProvider — without an errorElement of our own, users get
 *    react-router's unthemed "Unexpected Application Error!" screen. The
 *    router mounts this on a pathless root route so every route inherits it.
 *
 *  - ErrorBoundary is the last resort for render errors react-router can't
 *    see: the provider chain it wraps in ThemedApp (Auth/Api/ConfirmDialog).
 *    Error boundaries must be class components (React exposes
 *    getDerivedStateFromError only on classes), so the class stays minimal
 *    and delegates all presentation to the same themed function component.
 */

function ErrorFallback({ error }: { error: Error }) {
  return (
    <Box
      role="alert"
      sx={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        bgcolor: 'background.default',
        p: 3,
      }}
    >
      <Paper variant="outlined" sx={{ width: '100%', maxWidth: 480, p: 3 }}>
        <Stack spacing={1.5} sx={{ alignItems: 'center', textAlign: 'center' }}>
          <Box sx={{ display: 'flex', color: 'error.main' }}>
            <CircleAlert size={48} />
          </Box>
          <Typography variant="h5">Something went wrong</Typography>
          <Typography variant="body1">
            The console hit an unexpected error. Reload to continue — if it keeps happening, share
            the details below with the platform team.
          </Typography>
          <Box component="details" sx={{ width: '100%', textAlign: 'left' }}>
            <Typography
              component="summary"
              variant="caption"
              color="text.secondary"
              sx={{ cursor: 'pointer', display: 'list-item' }}
            >
              Error details
            </Typography>
            <Typography
              component="pre"
              variant="caption"
              sx={{
                display: 'block',
                mt: 1,
                mb: 0,
                p: 1.5,
                borderRadius: 1,
                bgcolor: 'action.hover',
                color: 'text.secondary',
                fontFamily: 'monospace',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {error.message}
            </Typography>
          </Box>
          <Button variant="contained" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </Stack>
      </Paper>
    </Box>
  );
}

/** Anything can be thrown; normalize so the fallback always has a message. */
function toError(raw: unknown): Error {
  return raw instanceof Error ? raw : new Error(String(raw));
}

/**
 * Route-level error element: react-router catches the render error and
 * exposes it via useRouteError; we render the same themed fallback.
 * Thrown Responses (loader/action shortcuts) stringify uselessly, so
 * surface their status line instead.
 */
export function RouteErrorFallback() {
  const raw = useRouteError();
  const error = isRouteErrorResponse(raw)
    ? new Error(`${raw.status} ${raw.statusText}`.trim())
    : toError(raw);
  return <ErrorFallback error={error} />;
}

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: toError(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface the component stack for debugging — the fallback only shows
    // the message.
    console.error('Unhandled render error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return <ErrorFallback error={this.state.error} />;
    }
    return this.props.children;
  }
}
