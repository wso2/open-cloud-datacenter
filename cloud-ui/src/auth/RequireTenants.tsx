import { Box, Button, Paper, Stack, Typography } from '@wso2/oxygen-ui';
import { useQuery } from '@tanstack/react-query';
import { Outlet } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { LoadingState } from '../components/list/PageStates';
import { useAuth } from './useAuth';
import NoTenantsPage from '../pages/NoTenantsPage';

// Full-page backdrop that centres the loading and error cards.
const pageSx = {
  minHeight: '100vh',
  display: 'grid',
  placeItems: 'center',
  bgcolor: 'background.default',
  p: 3,
} as const;

/**
 * Layout route that gates its children on the user having at least one
 * accessible tenant per GET /v1/tenants (DB-backed, not JWT-derived).
 *
 * Admins are NOT bypassed here — an admin with no tenants registered yet
 * should land on the admin variant of NoTenantsPage so they can create
 * the first tenant, not fall through to an empty TenantPickerPage.
 *
 * The tenant list is read through the shared react-query ['tenants'] cache —
 * the same key TenantPickerPage and the header's tenant switcher use. That
 * coupling is deliberate: RegisterTenantDialog invalidates ['tenants'] after a
 * successful create, which makes this gate refetch and flip empty → ready in
 * place. So a freshly registered first tenant resolves its Outlet immediately,
 * without the user having to reload the page.
 */
export default function RequireTenants() {
  const { user } = useAuth();
  const api = useApi();

  const tenantsQuery = useQuery({
    queryKey: ['tenants'],
    enabled: Boolean(user),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });

  // RequireAuth above us already handles the loading/unauthenticated states;
  // we only render once user is non-null.
  if (!user) return null;

  if (tenantsQuery.isLoading) {
    return (
      <Box sx={pageSx}>
        <Box sx={{ width: '100%', maxWidth: 480 }}>
          <LoadingState label="Loading tenants…" />
        </Box>
      </Box>
    );
  }

  if (tenantsQuery.isError) {
    return (
      <Box sx={pageSx}>
        <Paper variant="outlined" sx={{ width: '100%', maxWidth: 480, p: 3 }}>
          <Stack spacing={1.5}>
            <Typography variant="h6">Could not load tenants</Typography>
            <Typography variant="body1">
              There was a problem reaching the API. Check your connection and try again.
            </Typography>
            <Button variant="contained" onClick={() => void tenantsQuery.refetch()}>
              Retry
            </Button>
          </Stack>
        </Paper>
      </Box>
    );
  }

  if ((tenantsQuery.data ?? []).length === 0) {
    // NoTenantsPage reads user.isAdmin internally and renders the correct variant.
    return <NoTenantsPage />;
  }

  return <Outlet />;
}
