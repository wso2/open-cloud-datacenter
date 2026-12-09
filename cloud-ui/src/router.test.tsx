import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { OxygenTheme, OxygenUIThemeProvider } from '@wso2/oxygen-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiProvider } from './api/ApiContext';
import { AuthProvider } from './auth/AuthContext';
import LoginPage from './pages/LoginPage';

function renderWithProviders(initialPath: string, ui: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <OxygenUIThemeProvider theme={OxygenTheme}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ApiProvider>
            <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
          </ApiProvider>
        </AuthProvider>
      </QueryClientProvider>
    </OxygenUIThemeProvider>
  );
}

describe('routing', () => {
  it('renders the login page brand and sign-in button', () => {
    renderWithProviders(
      '/login',
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    );
    expect(screen.getByAltText('Choreo Labs')).toBeInTheDocument();
    expect(screen.getAllByText('Infrastructure Platform').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with Asgardeo' })).toBeInTheDocument();
  });
});
