import { HeaderBreadcrumbs } from '@wso2/oxygen-ui';
import { Box, Building2 } from '@wso2/oxygen-ui-icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/useAuth';
import RegisterProjectDialog from '../components/RegisterProjectDialog';
import RegisterTenantDialog from '../components/RegisterTenantDialog';

interface Project {
  id: string;
  name: string;
  description?: string;
}

/**
 * The tenant › project trail in the header. Each name goes to its page and
 * its caret switches to another tenant or project. Platform admins can
 * register a tenant; admins and tenant owners can create a project.
 */
export default function ContextBreadcrumbs() {
  const api = useApi();
  const navigate = useNavigate();
  const { tenantId, projectId } = useParams<{ tenantId: string; projectId?: string }>();
  const { user } = useAuth();
  const isAdmin = user?.isAdmin ?? false;
  const [tenantDialogOpen, setTenantDialogOpen] = useState(false);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);

  const tenantsQuery = useQuery({
    queryKey: ['tenants'],
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });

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

  if (!tenantId) return null;

  const tenants = tenantsQuery.data ?? [];
  const myRoles = tenants.find((t) => t.id === tenantId)?.roles ?? [];
  const canCreateProject = isAdmin || myRoles.includes('owner');

  return (
    <>
      <HeaderBreadcrumbs
        levels={[
          {
            id: 'tenant',
            label: 'Tenant',
            pluralLabel: 'tenants',
            icon: <Building2 />,
            loading: tenantsQuery.isLoading,
            error: tenantsQuery.isError ? 'Failed to load tenants' : undefined,
            items: tenants.map((t) => ({
              id: t.id,
              name: t.name ?? t.id,
              // Roles in place of the old role badges, e.g. "owner · member".
              description: (t.roles ?? []).join(' · ') || undefined,
            })),
            selectedId: tenantId,
            createAction: isAdmin ? { label: 'Register tenant' } : false,
            manageAction: false,
          },
          {
            id: 'project',
            label: 'Project',
            pluralLabel: 'projects',
            icon: <Box />,
            loading: projectsQuery.isLoading,
            error: projectsQuery.isError ? 'Failed to load projects' : undefined,
            emptyText: canCreateProject
              ? 'No projects yet. Create the first one.'
              : 'No projects yet. Ask an owner to create one.',
            items: (projectsQuery.data ?? []).map((p) => ({
              id: p.id,
              name: p.name ?? p.id,
              description: p.name && p.name !== p.id ? p.id : undefined,
            })),
            selectedId: projectId ?? null,
            createAction: canCreateProject ? { label: 'Create project' } : false,
            manageAction: false,
          },
        ]}
        onSelect={(levelId, item) =>
          navigate(
            levelId === 'tenant'
              ? `/tenants/${item.id}`
              : `/tenants/${tenantId}/projects/${item.id}/dashboard`,
          )
        }
        onNavigate={(levelId, item) =>
          navigate(
            levelId === 'tenant'
              ? `/tenants/${item.id}`
              : `/tenants/${tenantId}/projects/${item.id}/dashboard`,
          )
        }
        onCreate={(levelId) =>
          levelId === 'tenant' ? setTenantDialogOpen(true) : setProjectDialogOpen(true)
        }
      />
      <RegisterTenantDialog open={tenantDialogOpen} onOpenChange={setTenantDialogOpen} />
      <RegisterProjectDialog
        open={projectDialogOpen}
        onOpenChange={setProjectDialogOpen}
        tenantId={tenantId}
      />
    </>
  );
}
