import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  ClassicTheme,
  HighContrastTheme,
  OxygenTheme,
  OxygenUIThemeProvider,
  PaleGrayTheme,
  PaleIndigoTheme,
} from '@wso2/oxygen-ui';
import ThemedApp from './ThemedApp';
import './index.css';

// Calm global fetching posture: the async-provisioning pages (VM / cluster /
// VNet lists and detail pages) already poll explicitly with per-query
// refetchInterval, so aggressive global refetch-on-focus and retry storms
// only multiply dc-api load without making anything fresher. Per-query
// options still override these defaults.
// Oxygen UI's themes, offered in the header's theme picker. Each has light
// and dark modes. The default is the Choreo Labs palette.
const themes = [
  { key: 'default', label: 'Default', theme: OxygenTheme },
  { key: 'classic', label: 'Classic', theme: ClassicTheme },
  { key: 'high-contrast', label: 'High contrast', theme: HighContrastTheme },
  { key: 'pale-gray', label: 'Pale gray', theme: PaleGrayTheme },
  { key: 'pale-indigo', label: 'Pale indigo', theme: PaleIndigoTheme },
];

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 30_000,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OxygenUIThemeProvider themes={themes} initialTheme="default">
      <QueryClientProvider client={queryClient}>
        <ThemedApp />
      </QueryClientProvider>
    </OxygenUIThemeProvider>
  </StrictMode>
);
