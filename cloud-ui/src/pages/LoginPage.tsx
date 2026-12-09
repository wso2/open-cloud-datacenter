import { Box, Button, Chip, Paper, Stack, Typography } from '@wso2/oxygen-ui';
import { ArrowRight } from '@wso2/oxygen-ui-icons-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import BrandLogo from '../components/BrandLogo';
import { ENV_LABEL, PRODUCT_NAME } from '../brand';

export default function LoginPage() {
  const navigate = useNavigate();
  const { user, login } = useAuth();

  const onSignIn = () => {
    if (user) {
      navigate('/tenants', { replace: true });
      return;
    }
    // BFF flow: top-level redirect to dc-api, which redirects to Asgardeo.
    // dc-api handles the callback and sets the dcapi_session cookie, then
    // 302s back to cloud-ui. No token exchange happens in the browser.
    login();
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'background.default',
        p: 2,
      }}
    >
      <Paper variant="outlined" sx={{ width: '100%', maxWidth: 440, p: 5 }}>
        <Stack spacing={4}>
          <Stack spacing={1.5}>
            <BrandLogo height={28} />
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                {PRODUCT_NAME}
              </Typography>
              {ENV_LABEL && <Chip label={ENV_LABEL} size="small" variant="outlined" />}
            </Stack>
          </Stack>

          <Stack spacing={1}>
            <Typography variant="h4">Sign in</Typography>
            <Typography variant="body2" color="text.secondary">
              Use your organization account to manage your infrastructure.
            </Typography>
          </Stack>

          <Stack spacing={1}>
            <Button variant="contained" size="large" endIcon={<ArrowRight size={20} />} onClick={onSignIn}>
              {user ? 'Continue to console' : 'Sign in with Asgardeo'}
            </Button>
            <Button variant="text" size="large" disabled>
              Sign in with service account
            </Button>
          </Stack>

          <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
            <Typography variant="caption" color="text.secondary">
              {PRODUCT_NAME}
              {ENV_LABEL ? ` · ${ENV_LABEL}` : ''}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              v0.1.0
            </Typography>
          </Stack>
        </Stack>
      </Paper>
    </Box>
  );
}
