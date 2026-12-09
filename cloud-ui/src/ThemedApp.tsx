import { useMemo } from 'react';
import { RouterProvider } from 'react-router-dom';
import { ApiProvider } from './api/ApiContext';
import { AuthProvider } from './auth/AuthContext';
import { ConfirmDialogProvider } from './components/ConfirmDialog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/toast/ToastProvider';
import { buildRouter } from './router';

/**
 * The provider tree under the Oxygen UI theme provider (main.tsx), which owns
 * the theme and light/dark mode.
 */
export default function ThemedApp() {
  const router = useMemo(() => buildRouter(), []);

  return (
    // Inside the theme provider so the crash fallback is themed. Route render
    // errors are caught by the router's own errorElement (RouteErrorFallback,
    // see router.tsx) — this outer boundary is the last resort for render
    // errors in the provider chain below it. It cannot catch a throw from
    // ThemedApp's own body (e.g. buildRouter): boundaries only catch errors in
    // their children.
    <ErrorBoundary>
      <AuthProvider>
        <ApiProvider>
          <ConfirmDialogProvider>
            <ToastProvider>
              <RouterProvider router={router} />
            </ToastProvider>
          </ConfirmDialogProvider>
        </ApiProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
