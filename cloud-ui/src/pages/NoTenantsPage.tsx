import { Avatar, Box, Button, Paper, Stack, Typography } from '@wso2/oxygen-ui';
import { Copy, Landmark, UserPlus } from '@wso2/oxygen-ui-icons-react';
import { useState } from 'react';
import { useAuth } from '../auth/useAuth';
import RegisterTenantDialog from '../components/RegisterTenantDialog';

/**
 * Full-screen gate shown when a session is valid but GET /v1/tenants
 * returns an empty array (dc-api owns tenancy; the IdP is authn-only).
 *
 * Two variants:
 *   - Regular user (is_admin: false): ask-an-admin-to-invite-you screen.
 *     Invites are by email/directory picker, so the user only needs to
 *     share their name or email — never an opaque account ID.
 *   - Platform admin (is_admin: true) with no tenants registered yet:
 *     opens the register-tenant dialog (shared with the header's tenant
 *     switcher and TenantPickerPage via RegisterTenantDialog).
 */
export default function NoTenantsPage() {
  const { user, logout } = useAuth();
  const [copied, setCopied] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const handleCopy = () => {
    if (!user?.email) return;
    void navigator.clipboard.writeText(user.email).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const isAdmin = user?.isAdmin ?? false;

  const signOutButton = (
    <Button
      variant="text"
      color="inherit"
      sx={{ color: 'text.secondary' }}
      onClick={() => void logout()}
    >
      Sign out
    </Button>
  );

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
      <Paper variant="outlined" sx={{ width: '100%', maxWidth: 600, p: { xs: 3, sm: 5 } }}>
        <Stack spacing={2.5}>
          <Avatar variant="light" color="primary" aria-hidden sx={{ width: 40, height: 40 }}>
            {isAdmin ? <Landmark size={20} /> : <UserPlus size={20} />}
          </Avatar>

          {isAdmin ? (
            <>
              <Typography variant="h5" component="h1">
                No tenants registered yet
              </Typography>
              <Typography variant="body1" color="text.secondary">
                You&apos;re signed in as a platform administrator. No tenants have been registered
                in the system yet. Create the first tenant below — you can invite members
                afterwards.
              </Typography>
              <Stack
                direction="row"
                spacing={2}
                useFlexGap
                sx={{ alignItems: 'center', flexWrap: 'wrap' }}
              >
                <Button variant="contained" onClick={() => setDialogOpen(true)}>
                  Register your first tenant
                </Button>
                {signOutButton}
              </Stack>
            </>
          ) : (
            <>
              <Typography variant="h5" component="h1">
                You don&apos;t have access to any tenants yet
              </Typography>
              <Typography variant="body1" color="text.secondary">
                Your account is authenticated but you haven&apos;t been invited to any tenant. Ask
                an administrator of your team&apos;s tenant to invite you — they can find you in the
                member picker by your name, or invite the email below directly. Access applies as
                soon as you&apos;re added; just refresh this page.
              </Typography>

              {user?.email && (
                <Stack spacing={0.5}>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}
                  >
                    Your email
                  </Typography>
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                      px: 1.5,
                      py: 1,
                      bgcolor: 'action.hover',
                      border: 1,
                      borderColor: 'divider',
                      borderRadius: 1,
                    }}
                  >
                    <Typography
                      variant="body2"
                      sx={{ flex: 1, fontFamily: 'monospace', wordBreak: 'break-all' }}
                    >
                      {user.email}
                    </Typography>
                    <Button
                      variant="text"
                      size="small"
                      startIcon={<Copy size={16} />}
                      onClick={handleCopy}
                      aria-label="Copy email"
                    >
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                  </Box>
                </Stack>
              )}

              <Stack
                direction="row"
                spacing={2}
                useFlexGap
                sx={{ alignItems: 'center', flexWrap: 'wrap' }}
              >
                {signOutButton}
              </Stack>
            </>
          )}
        </Stack>
      </Paper>

      <RegisterTenantDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </Box>
  );
}
