import { IconButton, Tooltip, Typography, UserMenu as OxygenUserMenu } from '@wso2/oxygen-ui';
import { Copy, LogOut } from '@wso2/oxygen-ui-icons-react';
import { useState } from 'react';
import { useAuth } from '../auth/useAuth';

function displayNameOf(name?: string, email?: string): string {
  return name?.trim() || email?.trim() || 'User';
}

function formatExpiry(expiresAt?: string): string {
  if (!expiresAt) return '';
  const exp = new Date(expiresAt);
  if (Number.isNaN(exp.getTime())) return '';
  const mins = Math.round((exp.getTime() - Date.now()) / 60000);
  if (mins <= 0) return 'expired';
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.floor(mins / 60);
  return `in ${hours} h ${mins % 60} min`;
}

/** The account menu in the header: who is signed in, their account ID, and sign out. */
export default function UserMenu() {
  const { user, logout } = useAuth();
  const [copied, setCopied] = useState(false);
  const displayName = displayNameOf(user?.name, user?.email);
  const expiry = formatExpiry(user?.expiresAt);

  const copySub = () => {
    if (!user?.sub) return;
    void navigator.clipboard.writeText(user.sub).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <OxygenUserMenu>
      <OxygenUserMenu.Trigger name={displayName} />
      <OxygenUserMenu.Header
        name={displayName}
        email={user?.email ?? ''}
        role={user?.isAdmin ? 'Platform administrator' : 'Member'}
      />
      <OxygenUserMenu.Divider />
      <div style={{ padding: '8px 16px' }}>
        <Typography variant="caption" color="text.secondary" component="div">
          Account ID
        </Typography>
        <Typography variant="body2" component="div" sx={{ fontFamily: 'monospace', display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{user?.sub ?? '—'}</span>
          <Tooltip title={copied ? 'Copied' : 'Copy account ID'}>
            <IconButton size="small" onClick={copySub} aria-label="Copy account ID">
              <Copy size={14} />
            </IconButton>
          </Tooltip>
        </Typography>
        {expiry && (
          <>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
              Session expires
            </Typography>
            <Typography variant="body2" component="div">
              {expiry}
            </Typography>
          </>
        )}
      </div>
      <OxygenUserMenu.Divider />
      <OxygenUserMenu.Logout icon={<LogOut />} onClick={() => void logout()} />
    </OxygenUserMenu>
  );
}
