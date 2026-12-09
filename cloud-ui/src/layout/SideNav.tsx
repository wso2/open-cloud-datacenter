import { Sidebar } from '@wso2/oxygen-ui';
import {
  Box,
  Container,
  Database,
  Globe,
  History,
  Image,
  Key,
  LayoutDashboard,
  Lock,
  Network,
  Server,
  ShieldCheck,
  ShieldUser,
  UserCog,
} from '@wso2/oxygen-ui-icons-react';
import type { ReactNode } from 'react';
import { NavLink, useLocation, useParams } from 'react-router-dom';
import { useCan } from '../api/useCan';
import { useActiveProject } from '../hooks/useActiveProject';

interface NavItem {
  label: string;
  to: string;
  icon: ReactNode;
  /**
   * Read action gating this item. When set, the item only appears if the caller
   * holds it (checked via permissions:check). Items without an action — overview
   * pages and tenant-shared catalog reads that are membership-gated server-side —
   * always show. Keep these in sync with the GET-route gates in dc-api/router.go.
   */
  action?: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

// Items scoped to the project (under /projects/:projectId/)
const projectGroups: NavGroup[] = [
  {
    label: 'Overview',
    items: [
      { label: 'Dashboard', to: 'dashboard', icon: <LayoutDashboard /> },
      { label: 'Activity', to: 'activity', icon: <History /> },
    ],
  },
  {
    label: 'Compute',
    items: [
      { label: 'Virtual machines', to: 'vms', icon: <Server />, action: 'compute/virtualMachines/read' },
      { label: 'Bastions', to: 'bastions', icon: <ShieldUser />, action: 'compute/bastions/read' },
      { label: 'Clusters', to: 'clusters', icon: <Container />, action: 'compute/clusters/read' },
    ],
  },
  {
    label: 'Networking',
    items: [
      { label: 'Virtual networks', to: 'vnets', icon: <Network />, action: 'network/vnets/read' },
      { label: 'Security groups', to: 'nsgs', icon: <ShieldCheck />, action: 'network/nsgs/read' },
      { label: 'Private DNS', to: 'dns', icon: <Globe />, action: 'network/dnsZones/read' },
    ],
  },
  {
    label: 'Security',
    items: [
      { label: 'Key vaults', to: 'keyvaults', icon: <Lock />, action: 'keyvault/vaults/read' },
      { label: 'Service accounts', to: 'service-accounts', icon: <Box />, action: 'authorization/serviceAccounts/read' },
    ],
  },
  {
    label: 'Managed services',
    items: [
      { label: 'Databases', to: 'databases', icon: <Database />, action: 'database/servers/read' },
    ],
  },
  {
    label: 'Project',
    items: [
      { label: 'Access control', to: 'access', icon: <UserCog />, action: 'authorization/roleAssignments/read' },
    ],
  },
];

// Items scoped to the tenant (not under /projects/)
const tenantGroups: NavGroup[] = [
  {
    label: 'Catalog',
    items: [
      { label: 'Images', to: 'images', icon: <Image /> },
      { label: 'SSH keys', to: 'keys', icon: <Key /> },
    ],
  },
  {
    label: 'Tenant',
    items: [
      { label: 'Access control', to: 'iam', icon: <UserCog />, action: 'authorization/roleAssignments/read' },
    ],
  },
];

// The distinct read actions each scope's nav items gate on. Project items are
// checked at PROJECT scope and tenant items at tenant scope, so a project Owner
// who holds only a narrow tenant role still sees the full project nav.
const actionsOf = (groups: { items: NavItem[] }[]) => [
  ...new Set(
    groups
      .flatMap((g) => g.items)
      .map((i) => i.action)
      .filter((a): a is string => Boolean(a)),
  ),
];
const PROJECT_ACTIONS = actionsOf(projectGroups);
const TENANT_ACTIONS = actionsOf(tenantGroups);

export default function SideNav() {
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { pathname } = useLocation();
  // Project nav gated at PROJECT scope (honours project grants AND inherited
  // tenant grants); tenant nav at tenant scope. Two batched permissions:check
  // calls, one per scope.
  const projectScope = useCan(tenantId, PROJECT_ACTIONS, projectId);
  const tenantScope = useCan(tenantId, TENANT_ACTIONS);

  const tenantBase = tenantId ? `/tenants/${tenantId}` : '';
  const projectBase = tenantId && projectId ? `/tenants/${tenantId}/projects/${projectId}` : null;

  // The item whose path the current page is under, such as the VMs item on a
  // VM's detail page.
  const allLinks = [
    ...(projectBase ? projectGroups.flatMap((g) => g.items.map((i) => `${projectBase}/${i.to}`)) : []),
    ...(tenantBase ? tenantGroups.flatMap((g) => g.items.map((i) => `${tenantBase}/${i.to}`)) : []),
  ];
  const activeItem = allLinks.find((to) => pathname === to || pathname.startsWith(`${to}/`));

  // Show overview/catalog items (no action) always; gate the rest on read access.
  // While the check is in flight, show everything so a full-access user sees no
  // flash — items the caller can't read drop out once the result arrives.
  const renderGroups = (
    groups: NavGroup[],
    base: string,
    scope: { can: (a: string) => boolean; isLoading: boolean },
  ) =>
    groups.map((g) => {
      const items = g.items.filter(
        (item) => scope.isLoading || !item.action || scope.can(item.action),
      );
      if (items.length === 0) return null;
      return (
        <Sidebar.Category key={`${base}-${g.label}`}>
          <Sidebar.CategoryLabel>{g.label}</Sidebar.CategoryLabel>
          {items.map((item) => {
            const to = `${base}/${item.to}`;
            return (
              <Sidebar.Item key={to} id={to} link={<NavLink to={to} />}>
                <Sidebar.ItemIcon>{item.icon}</Sidebar.ItemIcon>
                <Sidebar.ItemLabel>{item.label}</Sidebar.ItemLabel>
              </Sidebar.Item>
            );
          })}
        </Sidebar.Category>
      );
    });

  return (
    // '' clears the highlight on routes with no nav item; undefined would
    // keep the last clicked item highlighted.
    <Sidebar activeItem={activeItem ?? ''}>
      <Sidebar.Nav>
        {/* Project-scoped items — only render when inside a project route */}
        {projectBase && renderGroups(projectGroups, projectBase, projectScope)}
        {/* Tenant-scoped items — always show when inside a tenant. Inside a
            project, their labels say they leave the project context. */}
        {tenantBase &&
          renderGroups(
            projectBase
              ? tenantGroups.map((g) => ({ ...g, label: `${g.label} (tenant)` }))
              : tenantGroups,
            tenantBase,
            tenantScope,
          )}
      </Sidebar.Nav>
    </Sidebar>
  );
}
