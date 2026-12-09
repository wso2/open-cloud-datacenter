import { Box } from '@wso2/oxygen-ui';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { LoadingState } from '../components/list/PageStates';
import { useAuth } from './useAuth';

/**
 * Layout route that gates its children on authentication. While the
 * initial GET /v1/auth/me call is in flight we show a spinner so we
 * don't flash the login page. Once resolved, unauthenticated users are
 * redirected to /login with the requested path in history state for a
 * future return-to flow.
 */
export default function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <Box
        sx={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          bgcolor: 'background.default',
          p: 3,
        }}
      >
        <Box sx={{ width: '100%', maxWidth: 480 }}>
          <LoadingState label="Restoring session..." />
        </Box>
      </Box>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
}
