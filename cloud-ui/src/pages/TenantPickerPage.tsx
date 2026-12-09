import {
  Avatar,
  Box,
  Card,
  CardActionArea,
  PageContent,
  PageTitle,
  Paper,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { Building2, ChevronRight, Plus } from '@wso2/oxygen-ui-icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/useAuth';
import { ErrorState, LoadingState } from '../components/list/PageStates';
import RegisterTenantDialog from '../components/RegisterTenantDialog';

/**
 * One clickable row in the picker: icon, a title with up to a few muted lines
 * under it, and a chevron. `create` draws the dashed "create new" variant.
 */
function PickerCard({
  icon,
  title,
  lines,
  onClick,
  create = false,
}: {
  icon: ReactNode;
  title: string;
  lines: ReactNode[];
  onClick: () => void;
  create?: boolean;
}) {
  return (
    <Card variant="outlined" sx={create ? { borderStyle: 'dashed' } : undefined}>
      <CardActionArea onClick={onClick} sx={{ p: 2 }}>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'auto 1fr auto',
            alignItems: 'center',
            gap: 1.5,
          }}
        >
          <Avatar variant="light" color="primary" aria-hidden sx={{ width: 36, height: 36 }}>
            {icon}
          </Avatar>
          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
            <Typography
              variant="body1"
              sx={{ fontWeight: 600, color: create ? 'primary.main' : undefined }}
            >
              {title}
            </Typography>
            {lines.map((line, i) => (
              <Typography key={i} variant="body2" color="text.secondary">
                {line}
              </Typography>
            ))}
          </Stack>
          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
            <ChevronRight size={20} />
          </Box>
        </Box>
      </CardActionArea>
    </Card>
  );
}

/** A centred, muted message in an outlined panel. */
function Notice({ children }: { children: ReactNode }) {
  return (
    <Paper variant="outlined">
      <Typography variant="body1" color="text.secondary" sx={{ p: 4, textAlign: 'center' }}>
        {children}
      </Typography>
    </Paper>
  );
}

export default function TenantPickerPage() {
  const navigate = useNavigate();
  const api = useApi();
  const { user } = useAuth();
  const isAuthenticated = Boolean(user);
  const isAdmin = user?.isAdmin ?? false;
  const [dialogOpen, setDialogOpen] = useState(false);

  const tenantsQuery = useQuery({
    queryKey: ['tenants'],
    enabled: isAuthenticated,
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <PageContent maxWidth={720}>
        <PageTitle>
          <PageTitle.Header>Select a tenant</PageTitle.Header>
          <PageTitle.SubHeader>
            Choose the tenant you want to work in. Switch any time from the top bar.
          </PageTitle.SubHeader>
        </PageTitle>

        <Box sx={{ mt: 3 }}>
          {!isAuthenticated && <Notice>Not signed in. Go to /login to sign in first.</Notice>}

          {isAuthenticated && tenantsQuery.isLoading && <LoadingState label="Loading tenants…" />}

          {isAuthenticated && tenantsQuery.isError && (
            <ErrorState
              message={`Failed to load tenants: ${(tenantsQuery.error as Error).message}`}
            />
          )}

          {isAuthenticated && tenantsQuery.data && tenantsQuery.data.length === 0 && !isAdmin && (
            <Notice>You don't have access to any tenants yet. Ask an owner to invite you.</Notice>
          )}

          {isAuthenticated && tenantsQuery.data && (tenantsQuery.data.length > 0 || isAdmin) && (
            <Stack spacing={1}>
              {tenantsQuery.data.map((t) => (
                <PickerCard
                  key={t.id}
                  icon={<Building2 size={20} />}
                  title={t.name}
                  lines={[t.roles.join(', ')]}
                  onClick={() => navigate(`/tenants/${t.id}`)}
                />
              ))}

              {isAdmin && (
                <PickerCard
                  create
                  icon={<Plus size={20} />}
                  title="Create new tenant"
                  lines={['Register a tenant and invite members afterwards']}
                  onClick={() => setDialogOpen(true)}
                />
              )}
            </Stack>
          )}
        </Box>
      </PageContent>

      <RegisterTenantDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </Box>
  );
}
