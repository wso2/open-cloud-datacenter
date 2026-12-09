import { useMemo } from 'react';
import { FluentProvider } from '@fluentui/react-components';
import { useColorScheme } from '@wso2/oxygen-ui';
import { RouterProvider } from 'react-router-dom';
import { ApiProvider } from './api/ApiContext';
import { AuthProvider } from './auth/AuthContext';
import { ConfirmDialogProvider } from './components/ConfirmDialog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/toast/ToastProvider';
import { buildRouter } from './router';
import { brandDarkTheme, brandLightTheme } from './theme/themes';

export default function ThemedApp() {
  // Oxygen UI owns light and dark mode (its ColorSchemeToggle in the header);
  // pages still on Fluent UI follow it.
  const { mode, systemMode } = useColorScheme();
  const dark = (mode === 'system' ? systemMode : mode) === 'dark';
  const router = useMemo(() => buildRouter(), []);

  return (
    <FluentProvider theme={dark ? brandDarkTheme : brandLightTheme} style={{ background: 'transparent' }}>
      {/* Inside the providers so the crash fallback is themed. Route render
          errors are caught by the router's own errorElement (RouteErrorFallback,
          see router.tsx) — this outer boundary is the last resort for render
          errors in the provider chain below it. It cannot catch a throw from
          ThemedApp's own body (e.g. buildRouter): boundaries only catch
          errors in their children. */}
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
    </FluentProvider>
  );
}
