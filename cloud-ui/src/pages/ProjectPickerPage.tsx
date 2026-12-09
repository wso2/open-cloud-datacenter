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
import {
  Box as BoxIcon,
  ChevronRight,
  Container,
  Database,
  Lock,
  Plus,
  Server,
} from '@wso2/oxygen-ui-icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/useAuth';
import { ErrorState, LoadingState } from '../components/list/PageStates';
import RegisterProjectDialog from '../components/RegisterProjectDialog';

interface Project {
  id: string;
  name: string;
  description?: string;
  cpu_cores: number;
  memory_gb: number;
  storage_gb: number;
}

// kind is the resource-type segment the shared-resources API returns. The UI
// route for VMs is `vms` (not `virtual-machines`); the rest match 1:1.
const KIND_ROUTE: Record<string, string> = {
  'virtual-machines': 'vms',
  clusters: 'clusters',
  keyvaults: 'keyvaults',
  databases: 'databases',
};
const KIND_LABEL: Record<string, string> = {
  'virtual-machines': 'Virtual machine',
  clusters: 'Cluster',
  keyvaults: 'Key vault',
  databases: 'Database',
};
function kindRoute(kind: string): string {
  return KIND_ROUTE[kind] ?? kind;
}
function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}
// Icons match the side navigation's entries for the same resource kinds.
function kindIcon(kind: string) {
  switch (kind) {
    case 'virtual-machines':
      return <Server size={20} />;
    case 'clusters':
      return <Container size={20} />;
    case 'keyvaults':
      return <Lock size={20} />;
    case 'databases':
      return <Database size={20} />;
    default:
      return <BoxIcon size={20} />;
  }
}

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

export default function ProjectPickerPage() {
  const navigate = useNavigate();
  const api = useApi();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { user } = useAuth();
  const isAdmin = user?.isAdmin ?? false;
  const [dialogOpen, setDialogOpen] = useState(false);

  // Determine if user is owner of this tenant to show create button
  const tenantsQuery = useQuery({
    queryKey: ['tenants'],
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });
  const myRoles = tenantsQuery.data?.find((t) => t.id === tenantId)?.roles ?? [];
  const isOwner = myRoles.includes('owner');
  const canCreate = isAdmin || isOwner;

  const tenantName = tenantsQuery.data?.find((t) => t.id === tenantId)?.name ?? tenantId;

  const projectsQuery = useQuery({
    queryKey: ['projects', tenantId],
    enabled: Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Project[];
    },
  });

  const projects = projectsQuery.data ?? [];

  // Resources shared with the caller directly (resource-scope grants). For a
  // resource-only user this is the only way to reach their resource — the
  // project's resource lists are gated and come back empty for them.
  const sharedQuery = useQuery({
    queryKey: ['shared-resources', tenantId],
    enabled: Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/shared-resources', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });
  const shared = sharedQuery.data ?? [];

  return (
    <PageContent maxWidth={720}>
      <PageTitle>
        <PageTitle.Header>Choose a project</PageTitle.Header>
        <PageTitle.SubHeader>
          Projects in tenant <strong>{tenantName}</strong>. Switch any time from the top bar.
        </PageTitle.SubHeader>
      </PageTitle>

      <Box sx={{ mt: 3 }}>
        {projectsQuery.isLoading && <LoadingState label="Loading projects…" />}

        {projectsQuery.isError && (
          <ErrorState
            message={`Failed to load projects: ${(projectsQuery.error as Error).message}`}
          />
        )}

        {!projectsQuery.isLoading &&
          !projectsQuery.isError &&
          projects.length === 0 &&
          !canCreate && (
            <Notice>No projects yet. Ask an owner of {tenantName} to create one.</Notice>
          )}

        {!projectsQuery.isLoading &&
          !projectsQuery.isError &&
          (projects.length > 0 || canCreate) && (
            <Stack spacing={1}>
              {projects.map((p) => (
                <PickerCard
                  key={p.id}
                  icon={<BoxIcon size={20} />}
                  title={p.name}
                  lines={[
                    `${p.id}${p.description ? ` · ${p.description}` : ''}`,
                    `${p.cpu_cores} vCPU · ${p.memory_gb} GB RAM · ${p.storage_gb} GB storage`,
                  ]}
                  onClick={() => navigate(`/tenants/${tenantId}/projects/${p.id}/dashboard`)}
                />
              ))}

              {canCreate && (
                <PickerCard
                  create
                  icon={<Plus size={20} />}
                  title="Create new project"
                  lines={['Set a quota and start provisioning resources']}
                  onClick={() => setDialogOpen(true)}
                />
              )}
            </Stack>
          )}

        {shared.length > 0 && (
          <Stack spacing={1} sx={{ mt: 4 }}>
            <Stack spacing={0.5} sx={{ mb: 1 }}>
              <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
                Shared with you
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Individual resources you've been granted access to. Other resources in these
                projects stay hidden.
              </Typography>
            </Stack>
            {shared.map((r) => (
              <PickerCard
                key={r.id}
                icon={kindIcon(r.kind)}
                title={r.name}
                lines={[
                  `${kindLabel(r.kind)} · ${r.project_id}${r.status ? ` · ${r.status}` : ''}`,
                  ...(r.roles?.length ? [r.roles.join(', ')] : []),
                ]}
                onClick={() =>
                  navigate(
                    `/tenants/${tenantId}/projects/${r.project_id}/${kindRoute(r.kind)}/${r.id}`
                  )
                }
              />
            ))}
          </Stack>
        )}
      </Box>

      {tenantId && (
        <RegisterProjectDialog open={dialogOpen} onOpenChange={setDialogOpen} tenantId={tenantId} />
      )}
    </PageContent>
  );
}
