import {
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  CircularProgress,
  LinearProgress,
  PageContent,
  PageTitle,
  Stack,
  StatCard,
  Typography,
} from '@wso2/oxygen-ui';
import {
  Container,
  Database,
  Lock,
  Network,
  Plus,
  Server,
  ShieldUser,
} from '@wso2/oxygen-ui-icons-react';
import { useQuery } from '@tanstack/react-query';
import { Fragment, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { ACTIVITY_RESOURCE_ROUTES, useActivityQuery } from '../api/activity';
import {
  inventorySummary,
  regionDotVariant,
  useRegionsQuery,
  useZoneInventoryQuery,
  zoneSummary,
} from '../api/regions';
import { useAuth } from '../auth/useAuth';
import { useActiveProject } from '../hooks/useActiveProject';
import { fmtDate } from '../lib/date';

/**
 * Project dashboard: resource inventory with status breakdown, tenant
 * capacity, this project's quota, resources needing attention, and the
 * most recently created resources. Everything renders from the existing
 * list/cap-usage endpoints — each card loads independently so a slow
 * backend list never blanks the whole page.
 */

interface ResourceItem {
  id: string;
  name?: string;
  status?: string;
  created_at?: string;
}

interface ResourceKind {
  key: string;
  label: string;
  path: string; // route segment AND API path segment suffix
  icon: ReactNode;
}

// Icons match the side navigation's entries for the same resource kinds.
const KINDS: ResourceKind[] = [
  { key: 'vms', label: 'Virtual machines', path: 'virtual-machines', icon: <Server size={24} /> },
  { key: 'clusters', label: 'Clusters', path: 'clusters', icon: <Container size={24} /> },
  { key: 'vnets', label: 'Virtual networks', path: 'vnets', icon: <Network size={24} /> },
  { key: 'keyvaults', label: 'Key vaults', path: 'keyvaults', icon: <Lock size={24} /> },
  { key: 'databases', label: 'Databases', path: 'databases', icon: <Database size={24} /> },
  { key: 'bastions', label: 'Bastions', path: 'bastions', icon: <ShieldUser size={24} /> },
];

/** Route segment for a kind (differs from the API segment for VMs). */
function routeFor(kind: ResourceKind): string {
  return kind.path === 'virtual-machines' ? 'vms' : kind.path;
}

const FAILED = new Set(['FAILED', 'ERROR', 'DEGRADED']);
const TRANSITIONING = new Set(['PENDING', 'DELETING', 'PROVISIONING', 'UPDATING']);

/** Dot colours for the ok / in-progress / failed / unknown buckets. */
const DOT_COLOR = {
  ok: 'success.main',
  warn: 'warning.main',
  bad: 'error.main',
  unknown: 'text.secondary',
} as const;

/**
 * The resource tiles: 1, 2, 3 or 6 per row, sized by the width the grid
 * actually gets (the side navigation takes a variable share of the
 * viewport), so the six tiles never leave one alone on a row.
 */
const TILE_GRID_SX = {
  display: 'grid',
  gap: 2,
  gridTemplateColumns: 'minmax(0, 1fr)',
  '@container (min-width: 480px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  '@container (min-width: 720px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
  '@container (min-width: 1200px)': { gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' },
} as const;

/** The section cards: as many 340px-or-wider columns as fit. */
const SECTION_GRID_SX = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
  gap: 2,
  alignItems: 'start',
} as const;

function useResourceList(kind: ResourceKind, tenantId?: string, projectId?: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['dashboard', kind.key, tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    staleTime: 15_000,
    queryFn: async (): Promise<ResourceItem[]> => {
      const { data, error } = await api.GET(
        `/v1/tenants/{tenant_id}/projects/{project_id}/${kind.path}` as '/v1/tenants/{tenant_id}/projects/{project_id}/virtual-machines',
        { params: { path: { tenant_id: tenantId!, project_id: projectId! } } }
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as ResourceItem[];
    },
  });
}

function statusBuckets(items: ResourceItem[]) {
  let ok = 0;
  let warn = 0;
  let bad = 0;
  for (const it of items) {
    const s = (it.status ?? '').toUpperCase();
    if (FAILED.has(s)) bad += 1;
    else if (TRANSITIONING.has(s)) warn += 1;
    else ok += 1;
  }
  return { ok, warn, bad };
}

/** A coloured "● " marker in front of a row or status count. */
function Dot({ color }: { color: string }) {
  return (
    <Box component="span" sx={{ color }}>
      ●{' '}
    </Box>
  );
}

/** A section card with a title, e.g. "Tenant capacity". */
function SectionCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardContent>
        <Stack spacing={1.5}>
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
            {title}
          </Typography>
          {children}
        </Stack>
      </CardContent>
    </Card>
  );
}

/** Muted one-line text inside a section card: empty and error notes. */
function Muted({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

/** A name/meta row in a section list; clickable when `onClick` is set. */
function ListRow({
  name,
  meta,
  onClick,
}: {
  name: ReactNode;
  meta: ReactNode;
  onClick?: () => void;
}) {
  return (
    <Box
      onClick={onClick}
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 2,
        py: 0.5,
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      <Typography variant="body2" noWrap sx={{ fontWeight: 500, minWidth: 0 }}>
        {name}
      </Typography>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 1 }}
      >
        {meta}
      </Typography>
    </Box>
  );
}

function Gauge({
  label,
  used,
  total,
  unit,
}: {
  label: string;
  used: number;
  total: number;
  unit: string;
}) {
  const ratio = total > 0 ? Math.min(used / total, 1) : 0;
  return (
    <Stack spacing={0.5}>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {used} / {total} {unit}
        </Typography>
      </Stack>
      <LinearProgress
        variant="determinate"
        value={ratio * 100}
        color={ratio > 0.9 ? 'error' : ratio > 0.75 ? 'warning' : 'primary'}
        aria-label={label}
      />
    </Stack>
  );
}

/**
 * Admin-only inventory sub-line for an `up` zone: fetches live capacity from the
 * zone's agent and renders a compact summary. Renders nothing while loading or
 * if the agent is momentarily unreachable, so it never clutters the card.
 */
function ZoneInventoryLine({ region, zone }: { region: string; zone: string }) {
  const inv = useZoneInventoryQuery(region, zone, true);
  if (!inv.data) return null;
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 2,
        py: 0.5,
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
        ↳ {zone}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
        {inventorySummary(inv.data)}
      </Typography>
    </Box>
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const isAdmin = user?.isAdmin ?? false;
  const api = useApi();
  const navigate = useNavigate();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();

  // One query per resource kind — unrolled so each hook call is explicit
  // (rules-of-hooks forbids calling hooks in a loop). Order matches KINDS.
  const listQueries = [
    useResourceList(KINDS[0], tenantId, projectId),
    useResourceList(KINDS[1], tenantId, projectId),
    useResourceList(KINDS[2], tenantId, projectId),
    useResourceList(KINDS[3], tenantId, projectId),
    useResourceList(KINDS[4], tenantId, projectId),
    useResourceList(KINDS[5], tenantId, projectId),
  ];

  const capQuery = useQuery({
    queryKey: ['cap-usage', tenantId],
    enabled: Boolean(tenantId),
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/cap-usage', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data;
    },
  });

  const projectQuery = useQuery({
    queryKey: ['projects', tenantId],
    enabled: Boolean(tenantId),
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return data ?? [];
    },
  });
  const project = (projectQuery.data ?? []).find((p) => p.id === projectId);

  const activityQuery = useActivityQuery(tenantId, projectId, 5, 0);
  const regionsQuery = useRegionsQuery();

  // Cross-kind derivation for the attention card.
  const tagged = KINDS.flatMap((kind, i) =>
    (listQueries[i].data ?? []).map((item) => ({ kind, item }))
  );
  const attention = tagged
    .filter(({ item }) => FAILED.has((item.status ?? '').toUpperCase()))
    .slice(0, 5);

  const cap = capQuery.data;

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Dashboard</PageTitle.Header>
        <PageTitle.SubHeader>
          Overview of project <strong>{projectId}</strong>
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="contained"
            startIcon={<Plus size={18} />}
            onClick={() => navigate('../vms')}
          >
            Create VM
          </Button>
          <Button
            variant="outlined"
            startIcon={<Plus size={18} />}
            onClick={() => navigate('../clusters')}
          >
            Create cluster
          </Button>
          <Button
            variant="outlined"
            startIcon={<Plus size={18} />}
            onClick={() => navigate('../vnets')}
          >
            Create network
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {/* The tile grid sizes its columns from this wrapper's width. */}
        <Box sx={{ containerType: 'inline-size' }}>
          <Box sx={TILE_GRID_SX}>
            {KINDS.map((kind, i) => {
              const q = listQueries[i];
              const items = q.data ?? [];
              const { ok, warn, bad } = statusBuckets(items);
              return (
                <Card key={kind.key} variant="outlined" sx={{ height: '100%' }}>
                  <CardActionArea
                    onClick={() => navigate(`../${routeFor(kind)}`)}
                    aria-label={`${kind.label}: ${q.isLoading ? 'loading' : q.isError ? 'unavailable' : items.length}`}
                    sx={{
                      height: '100%',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      justifyContent: 'flex-start',
                    }}
                  >
                    {/* StatCard draws the icon, count and label; the outer card
                        supplies the border and click target, and holds the
                        status line StatCard has no slot for. */}
                    <StatCard
                      value={q.isLoading ? '…' : q.isError ? '—' : items.length}
                      label={kind.label}
                      icon={kind.icon}
                      sx={{
                        border: 'none',
                        boxShadow: 'none',
                        borderRadius: 0,
                        bgcolor: 'transparent',
                        backdropFilter: 'none',
                        '& .MuiCardContent-root:last-child': { pb: 1 },
                      }}
                    />
                    <Stack
                      direction="row"
                      useFlexGap
                      sx={{
                        px: 2,
                        pb: 2,
                        gap: 1,
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        minHeight: 20,
                      }}
                    >
                      {q.isLoading ? (
                        <CircularProgress
                          size={14}
                          aria-label={`Loading ${kind.label.toLowerCase()}`}
                        />
                      ) : q.isError ? (
                        <Typography variant="caption" color="text.secondary">
                          unavailable
                        </Typography>
                      ) : (
                        <>
                          {items.length === 0 && (
                            <Typography variant="caption" color="text.secondary">
                              none yet
                            </Typography>
                          )}
                          {ok > 0 && (
                            <Typography variant="caption" sx={{ color: DOT_COLOR.ok }}>
                              ● {ok} ready
                            </Typography>
                          )}
                          {warn > 0 && (
                            <Typography variant="caption" sx={{ color: DOT_COLOR.warn }}>
                              ● {warn} in progress
                            </Typography>
                          )}
                          {bad > 0 && (
                            <Typography variant="caption" sx={{ color: DOT_COLOR.bad }}>
                              ● {bad} failed
                            </Typography>
                          )}
                        </>
                      )}
                    </Stack>
                  </CardActionArea>
                </Card>
              );
            })}
          </Box>
        </Box>

        <Box sx={SECTION_GRID_SX}>
          <SectionCard title="Tenant capacity">
            {capQuery.isLoading && <CircularProgress size={16} />}
            {capQuery.isError && (
              <Muted>Capacity is visible to tenant owners and administrators.</Muted>
            )}
            {cap && (
              <>
                <Gauge
                  label="vCPU allocated"
                  used={cap.allocated.cpu_cores}
                  total={cap.cap.cpu_cores}
                  unit="cores"
                />
                <Gauge
                  label="Memory allocated"
                  used={cap.allocated.memory_gb}
                  total={cap.cap.memory_gb}
                  unit="GiB"
                />
                <Gauge
                  label="Storage allocated"
                  used={cap.allocated.storage_gb}
                  total={cap.cap.storage_gb}
                  unit="GiB"
                />
                <Muted>
                  Allocated across every project in tenant {tenantId}, against the tenant cap.
                </Muted>
              </>
            )}
          </SectionCard>

          <SectionCard title="Project quota">
            {projectQuery.isLoading && <CircularProgress size={16} />}
            {project ? (
              <Box
                component="dl"
                sx={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  rowGap: 1,
                  columnGap: 2,
                  m: 0,
                }}
              >
                {[
                  ['vCPU', `${project.cpu_cores} cores`],
                  ['Memory', `${project.memory_gb} GiB`],
                  ['Storage', `${project.storage_gb} GiB`],
                  ['Max VNets', project.max_vnets],
                  ['Max clusters', project.max_clusters],
                  ['Max public IPs', project.max_public_ips],
                ].map(([label, value]) => (
                  <Fragment key={label}>
                    <Typography component="dt" variant="caption" color="text.secondary">
                      {label}
                    </Typography>
                    <Typography component="dd" variant="body2" sx={{ m: 0 }}>
                      {value}
                    </Typography>
                  </Fragment>
                ))}
              </Box>
            ) : (
              !projectQuery.isLoading && <Muted>Project details unavailable.</Muted>
            )}
          </SectionCard>
        </Box>

        <Box sx={SECTION_GRID_SX}>
          <SectionCard title="Needs attention">
            {attention.length === 0 ? (
              <Muted>Nothing failing — all quiet.</Muted>
            ) : (
              attention.map(({ kind, item }) => (
                <ListRow
                  key={`${kind.key}-${item.id}`}
                  onClick={() => navigate(`../${routeFor(kind)}/${item.id}`)}
                  name={
                    <>
                      <Dot color={DOT_COLOR.bad} />
                      {item.name ?? item.id}
                    </>
                  }
                  meta={
                    <>
                      {kind.label} · {item.status}
                    </>
                  }
                />
              ))
            )}
          </SectionCard>

          <SectionCard title="Recent activity">
            {activityQuery.isLoading && <CircularProgress size={16} />}
            {activityQuery.isError && <Muted>unavailable</Muted>}
            {!activityQuery.isLoading &&
              !activityQuery.isError &&
              ((activityQuery.data?.items ?? []).length === 0 ? (
                <Muted>No activity yet.</Muted>
              ) : (
                (activityQuery.data?.items ?? []).map((ev) => {
                  const route = ACTIVITY_RESOURCE_ROUTES[ev.resource_type];
                  return (
                    <ListRow
                      key={ev.id}
                      onClick={
                        route && ev.resource_id
                          ? () => navigate(`../${route}/${ev.resource_id}`)
                          : undefined
                      }
                      name={
                        <>
                          <Box
                            component="span"
                            sx={{ color: 'text.secondary', fontSize: '0.75rem' }}
                          >
                            {ev.action}{' '}
                          </Box>
                          {ev.resource_name}
                        </>
                      }
                      meta={fmtDate(ev.created_at)}
                    />
                  );
                })
              ))}
          </SectionCard>

          <SectionCard title="Regions">
            {regionsQuery.isLoading && <CircularProgress size={16} />}
            {regionsQuery.isError && <Muted>unavailable</Muted>}
            {!regionsQuery.isLoading &&
              !regionsQuery.isError &&
              ((regionsQuery.data?.items ?? []).length === 0 ? (
                <Muted>No regions registered.</Muted>
              ) : (
                (regionsQuery.data?.items ?? []).map((region) => (
                  <Fragment key={region.name}>
                    <ListRow
                      name={
                        <>
                          <Dot color={DOT_COLOR[regionDotVariant(region.status)]} />
                          {region.display_name ?? region.name}
                        </>
                      }
                      meta={zoneSummary(region.zones)}
                    />
                    {/* Admins see live per-zone capacity; up zones only (others have no agent). */}
                    {isAdmin &&
                      region.zones
                        .filter((z) => z.status === 'up')
                        .map((z) => (
                          <ZoneInventoryLine key={z.name} region={region.name} zone={z.name} />
                        ))}
                  </Fragment>
                ))
              ))}
          </SectionCard>
        </Box>
      </Stack>
    </PageContent>
  );
}
