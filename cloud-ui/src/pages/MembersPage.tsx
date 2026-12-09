import {
  Avatar,
  Box,
  Button,
  ButtonBase,
  Card,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  DrawerPanel,
  FormControl,
  FormHelperText,
  FormLabel,
  ListingTable,
  MenuItem,
  PageContent,
  PageTitle,
  SearchBar,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { Check, Plus, RefreshCw, ShieldUser, UserPlus } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { useParams } from 'react-router-dom';
import { notifySessionExpiredOn401 } from '../api/client';
import { useApi } from '../api/useApi';
import { useConfirmDialog } from '../components/useConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { fmtDate } from '../lib/date';
import { useRadioGroupKeys } from '../components/form/useRadioGroupKeys';

/** Action that gates managing access at this scope (inviting/removing). */
const ACTION_ROLE_WRITE = 'authorization/roleAssignments/write';

interface RoleAssignment {
  id: string;
  principal_type: string;
  principal_id: string;
  scope_id: string;
  /** Role-definition key, e.g. "Contributor" or "VirtualMachineContributor". */
  role_definition: string;
  granted_at: string;
  granted_by: string;
  /** Admin-set mnemonic; shown instead of principal_id when present. */
  display_alias?: string;
}

interface RoleDefinition {
  key: string;
  display_name: string;
  description: string;
}

/** Minimal user record from GET /v1/tenants/{id}/directory/users. */
interface DirectoryUser {
  sub: string;
  email: string;
  display_name?: string;
}

/** Colour a role chip by its broad shape: Owner, read-only Reader, or anything
 *  that can change things (Contributor + the per-resource-type roles). */
function RoleChip({ roleKey, label }: { roleKey: string; label: string }) {
  const color = roleKey === 'Owner' ? 'primary' : roleKey === 'Reader' ? 'default' : 'success';
  return <Chip size="small" variant="outlined" color={color} label={label} />;
}

const AVATAR_COLORS = ['primary', 'secondary', 'success', 'info', 'warning'] as const;

/** A person's initials on a colour picked from their name, so the same person
 *  always gets the same colour. Decorative: the name is shown next to it. */
function NameAvatar({ name }: { name: string }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const color = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1][0] ?? '') : '';
  return (
    <Avatar
      aria-hidden
      sx={{
        width: 32,
        height: 32,
        fontSize: 14,
        bgcolor: `${color}.main`,
        color: `${color}.contrastText`,
        flexShrink: 0,
      }}
    >
      {(first + last).toUpperCase()}
    </Avatar>
  );
}

/** The User column: alias on top with the sub underneath in muted mono, or just
 *  the sub in mono when no alias is set. */
function PrincipalCell({ m }: { m: RoleAssignment }) {
  if (!m.display_alias) {
    return (
      <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
        {m.principal_id}
      </Typography>
    );
  }
  return (
    <Stack spacing={0.25}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {m.display_alias}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
        {m.principal_id}
      </Typography>
    </Stack>
  );
}

/** A scope-agnostic JSON fetch for the role-assignment / permissions:check calls.
 *  Resource-scope paths are dynamic per resource type, so they can't use the
 *  typed openapi-fetch client; cookie auth (credentials: include) carries the
 *  session regardless. Tenant/project keep using the typed client below. */
async function scopedJson(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(path, { credentials: 'include', ...init });
  // Raw fetch bypasses the typed client's middleware — apply the same
  // session-expiry check so a 401 here also flips the app to signed-out.
  notifySessionExpiredOn401(path, res.status);
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      const j = JSON.parse(text);
      if (j && typeof j.error === 'string') msg = j.error;
    } catch {
      /* not JSON — use the raw text */
    }
    throw new Error(msg || res.statusText);
  }
  return text ? JSON.parse(text) : null;
}

interface MembersPageProps {
  /** When set, the panel manages access at RESOURCE scope using this path prefix
   *  (e.g. /v1/tenants/acme/projects/p1/virtual-machines/<uuid>). Resource detail
   *  pages pass it and show the panel as their "Access control" tab; the
   *  route-mounted tenant/project page omits it. */
  resourceBase?: string;
  /** Human label for the resource (e.g. "web-server-01"), shown in the copy. */
  scopeLabel?: string;
}

export default function MembersPage({ resourceBase, scopeLabel }: MembersPageProps = {}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const userLabelId = useId();
  const { tenantId, projectId } = useParams<{ tenantId: string; projectId?: string }>();
  const isResource = Boolean(resourceBase);
  const isProject = !isResource && Boolean(projectId);
  // Distinct react-query key segment per scope (resource base is unique per resource).
  const scopeKey = resourceBase ?? projectId ?? 'tenant';
  const confirmDialog = useConfirmDialog();

  const [inviteOpen, setInviteOpen] = useState(false);
  // Identity to grant. When a directory is configured the picker resolves it to
  // a sub (`pickedSub`) plus the chip's email/alias. When no directory is
  // configured ("directory-dark": the probe got 501) there is nothing to
  // browse, so the field is a plain dual-mode input: an email (contains "@")
  // or a raw OIDC sub.
  const [identity, setIdentity] = useState('');
  const [pickedSub, setPickedSub] = useState<string | null>(null);
  // Alias to send with a directory pick: the IdP display_name (falls back to
  // the email). Cleared in directory-dark mode, where no alias is sent.
  const [pickedAlias, setPickedAlias] = useState('');
  const [roleDefinition, setRoleDefinition] = useState('Contributor');

  // Member picker: a side panel listing the directory. Opens from inside the
  // dialog; rendered as a sibling and stacked above the dialog, so the dialog
  // stays open underneath while a member is picked.
  const [pickerOpen, setPickerOpen] = useState(false);
  // The row highlighted inside the panel, confirmed on "Select".
  const [draftUser, setDraftUser] = useState<DirectoryUser | null>(null);
  // Search box value, debounced into the browse query's filter.
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerFilter, setPickerFilter] = useState('');
  // How many pages are loaded; reset to 1 whenever the filter changes.
  const [pickerPages, setPickerPages] = useState(1);
  const PICKER_PAGE_SIZE = 20;
  useEffect(() => {
    const t = setTimeout(() => {
      setPickerFilter(pickerSearch.trim());
      setPickerPages(1);
    }, 300);
    return () => clearTimeout(t);
  }, [pickerSearch]);

  // The assignable role catalog — drives the picker and resolves keys to display
  // names. The UI never invents role logic; dc-api owns the catalog.
  const catalogQuery = useQuery({
    queryKey: ['role-definitions'],
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/role-definitions');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data?.role_definitions ?? []) as RoleDefinition[];
    },
  });
  const catalog = catalogQuery.data ?? [];
  const displayNameFor = (key: string) => catalog.find((r) => r.key === key)?.display_name ?? key;

  // Can the caller manage access here? Ask dc-api — it runs the matcher, we just
  // read the boolean. Never derive this from role names in the browser. At project
  // scope this MUST hit the project endpoint so a project-Owner who lacks tenant
  // write is still allowed to manage project access.
  const canManageQuery = useQuery({
    queryKey: ['perm-check', tenantId, scopeKey, ACTION_ROLE_WRITE],
    enabled: Boolean(tenantId),
    queryFn: async () => {
      if (resourceBase) {
        const data = await scopedJson(`${resourceBase}/permissions:check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ actions: [ACTION_ROLE_WRITE] }),
        });
        return (data as { results?: { action: string; allowed: boolean }[] }).results ?? [];
      }
      if (projectId) {
        const { data, error } = await api.POST(
          '/v1/tenants/{tenant_id}/projects/{project_id}/permissions:check',
          {
            params: { path: { tenant_id: tenantId!, project_id: projectId } },
            body: { actions: [ACTION_ROLE_WRITE] },
          },
        );
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
        return data?.results ?? [];
      } else {
        const { data, error } = await api.POST('/v1/tenants/{tenant_id}/permissions:check', {
          params: { path: { tenant_id: tenantId! } },
          body: { actions: [ACTION_ROLE_WRITE] },
        });
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
        return data?.results ?? [];
      }
    },
  });
  const canManageAccess = (canManageQuery.data ?? []).some(
    (r) => r.action === ACTION_ROLE_WRITE && r.allowed,
  );

  // Feature-detect the IdP directory once per tenant when the dialog opens.
  // 501 is the stable "no directory provider configured" signal — only that
  // hides the member picker. A 502 (transient IdP failure) keeps it enabled.
  // Directory listing is tenant-level even when this dialog grants at
  // project/resource scope, so this always hits the tenant path.
  const directoryProbe = useQuery({
    queryKey: ['directory-probe', tenantId],
    enabled: inviteOpen && Boolean(tenantId),
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const { response } = await api.GET('/v1/tenants/{tenant_id}/directory/users', {
        params: { path: { tenant_id: tenantId! }, query: { limit: 1 } },
      });
      return response.status !== 501;
    },
  });
  const directoryDark = directoryProbe.data === false; // confirmed 501
  const directoryAvailable = directoryProbe.data === true;

  // Browse the tenant directory inside the picker panel. Pagination uses a
  // growing window from offset 0 (limit = pages * pageSize): a fresh fetch
  // returns the full prefix the list should show, so "Load more" can never
  // interleave or clobber, and react-query's per-key cache makes back-paging
  // free. The key carries tenantId + filter + the effective offset/limit, so a
  // stale page can never overwrite a newer filter's results.
  const pickerLimit = pickerPages * PICKER_PAGE_SIZE;
  const browseQuery = useQuery({
    queryKey: ['directory-users', tenantId, pickerFilter, 0, pickerLimit],
    enabled: pickerOpen && directoryAvailable && Boolean(tenantId),
    retry: false,
    // Keep the previous window visible while the next one loads ("Load more"
    // and filter changes don't flash the list empty).
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data, error, response } = await api.GET(
        '/v1/tenants/{tenant_id}/directory/users',
        {
          params: {
            path: { tenant_id: tenantId! },
            query: { filter: pickerFilter || undefined, limit: pickerLimit, offset: 0 },
          },
        },
      );
      if (response.status === 502) throw new Error('directory temporarily unavailable');
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return {
        users: (data?.users ?? []) as DirectoryUser[],
        total: data?.total_results ?? 0,
      };
    },
  });
  const browseUsers = browseQuery.data?.users ?? [];
  const userRadio = useRadioGroupKeys(browseUsers, draftUser, setDraftUser, (a, b) => a.sub === b.sub);
  const browseTotal = browseQuery.data?.total ?? 0;
  const hasMore = browseUsers.length < browseTotal;

  const membersQuery = useQuery({
    queryKey: ['role-assignments', tenantId, scopeKey],
    enabled: Boolean(tenantId),
    queryFn: async () => {
      if (resourceBase) {
        const data = await scopedJson(`${resourceBase}/role-assignments`);
        return ((data as { role_assignments?: RoleAssignment[] }).role_assignments ?? []) as RoleAssignment[];
      }
      if (projectId) {
        const { data, error } = await api.GET(
          '/v1/tenants/{tenant_id}/projects/{project_id}/role-assignments',
          { params: { path: { tenant_id: tenantId!, project_id: projectId } } },
        );
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
        return ((data as { role_assignments?: RoleAssignment[] }).role_assignments ?? []) as RoleAssignment[];
      } else {
        const { data, error } = await api.GET('/v1/tenants/{tenant_id}/role-assignments', {
          params: { path: { tenant_id: tenantId! } },
        });
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
        return ((data as { role_assignments?: RoleAssignment[] }).role_assignments ?? []) as RoleAssignment[];
      }
    },
  });

  const inviteMutation = useMutation({
    mutationFn: async () => {
      const id = identity.trim();
      const body: {
        user_sub?: string;
        user_email?: string;
        role_definition: string;
        display_alias?: string;
      } = { role_definition: roleDefinition };
      if (pickedSub) {
        // A directory pick already resolved the sub — send it directly and skip
        // server-side email re-resolution. The alias comes from the IdP
        // display_name (falling back to the email when display_name is empty).
        body.user_sub = pickedSub;
        if (pickedAlias) body.display_alias = pickedAlias;
      } else if (id.includes('@')) {
        // Directory-dark: raw email entry, no alias (server defaults it).
        body.user_email = id;
      } else {
        // Directory-dark: raw OIDC sub, no alias.
        body.user_sub = id;
      }

      if (resourceBase) {
        await scopedJson(`${resourceBase}/role-assignments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return;
      }
      if (projectId) {
        const { error } = await api.POST(
          '/v1/tenants/{tenant_id}/projects/{project_id}/role-assignments',
          {
            params: { path: { tenant_id: tenantId!, project_id: projectId } },
            body: body as never,
          },
        );
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      } else {
        const { error } = await api.POST('/v1/tenants/{tenant_id}/role-assignments', {
          params: { path: { tenant_id: tenantId! } },
          body: body as never,
        });
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      }
    },
    onSuccess: () => {
      toast.success('Member invited');
      queryClient.invalidateQueries({ queryKey: ['role-assignments', tenantId, scopeKey] });
      setInviteOpen(false);
      resetInviteForm();
    },
    // No error toast: failures (incl. the user-facing 422 copy for email
    // resolution) render verbatim inside the dialog, next to the form.
  });

  // Hoisted so `inviteMutation.onSuccess` (defined above) can call it. Clears
  // every field plus the picker's transient state back to the default.
  function resetInviteForm() {
    setIdentity('');
    setPickedSub(null);
    setPickedAlias('');
    setRoleDefinition('Contributor');
    setDraftUser(null);
    setPickerSearch('');
    setPickerFilter('');
    setPickerPages(1);
  }

  // Closing the dialog (Cancel, Escape or a click outside it) drops any error,
  // closes the picker and clears the form.
  const closeInvite = () => {
    setInviteOpen(false);
    inviteMutation.reset();
    setPickerOpen(false);
    resetInviteForm();
  };

  // Open the picker pre-seeded with the currently selected user (if any), so
  // re-opening "Change" keeps the highlight.
  const openPicker = () => {
    setDraftUser(pickedSub ? { sub: pickedSub, email: identity, display_name: pickedAlias } : null);
    setPickerSearch('');
    setPickerFilter('');
    setPickerPages(1);
    setPickerOpen(true);
  };

  // Confirm the panel's selection: pin the sub, show the email in the dialog
  // chip, and carry the IdP display_name (or email fallback) as the alias.
  const confirmPicker = () => {
    if (!draftUser) return;
    setIdentity(draftUser.email);
    setPickedSub(draftUser.sub);
    setPickedAlias(draftUser.display_name?.trim() || draftUser.email);
    setPickerOpen(false);
  };

  const removeMutation = useMutation({
    mutationFn: async (principalId: string) => {
      if (resourceBase) {
        await scopedJson(`${resourceBase}/role-assignments/${principalId}`, { method: 'DELETE' });
        return;
      }
      if (projectId) {
        const { error } = await api.DELETE(
          '/v1/tenants/{tenant_id}/projects/{project_id}/role-assignments/{principal_id}',
          {
            params: { path: { tenant_id: tenantId!, project_id: projectId, principal_id: principalId } },
          },
        );
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      } else {
        const { error } = await api.DELETE('/v1/tenants/{tenant_id}/role-assignments/{principal_id}', {
          params: { path: { tenant_id: tenantId!, principal_id: principalId } },
        });
        if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      }
    },
    onSuccess: () => {
      toast.success('Member removed');
      queryClient.invalidateQueries({ queryKey: ['role-assignments', tenantId, scopeKey] });
    },
    onError: (e: Error) => toast.error(`Remove failed: ${e.message}`),
  });

  const onRemove = async (m: RoleAssignment) => {
    const displayName = m.display_alias ?? m.principal_id;
    const scopeWord = isResource ? (scopeLabel ?? 'resource') : isProject ? 'project' : 'tenant';
    const ok = await confirmDialog({
      title: `Remove "${displayName}"?`,
      body: `This will revoke ${displayNameFor(m.role_definition)} access to the ${scopeWord} immediately. The user will lose the ability to manage any resources here. This action can be reversed by adding them again.`,
      confirmLabel: 'Remove member',
      destructive: true,
    });
    if (!ok) return;
    removeMutation.mutate(m.principal_id);
  };

  const members = membersQuery.data ?? [];
  const count = members.length;

  // ── Pieces shared by the page and the tab layouts ──────────────────────────

  const title = isResource
    ? `Access control · ${scopeLabel ?? 'resource'}`
    : isProject
      ? `Access control · project ${projectId}`
      : 'Access control';

  const subtitle = (
    <>
      {isResource ? (
        <>Roles granted on <strong>{scopeLabel ?? 'this resource'}</strong>.</>
      ) : isProject ? (
        <>Members of project <strong>{projectId}</strong> and their roles.</>
      ) : (
        <>Members of tenant <strong>{tenantId}</strong> and their roles.</>
      )}
      {!canManageAccess && canManageQuery.isSuccess && ' Read-only — you need permission to manage access here.'}
    </>
  );

  const addButton = (
    <PermissionTooltip when={!canManageAccess} reason="You need permission to manage access here">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setInviteOpen(true)}
        disabled={!canManageAccess}
      >
        Add role assignment
      </Button>
    </PermissionTooltip>
  );

  const refreshButton = (
    <Button
      variant={isResource ? 'text' : 'outlined'}
      startIcon={<RefreshCw size={18} />}
      onClick={() => membersQuery.refetch()}
      disabled={membersQuery.isFetching}
    >
      Refresh
    </Button>
  );

  const rowActions = (m: RoleAssignment) =>
    canManageAccess && (
      <RowActions label={`Actions for ${m.display_alias ?? m.principal_id}`}>
        <MenuItem
          onClick={() => void onRemove(m)}
          disabled={removeMutation.isPending}
          sx={{ color: 'error.main' }}
        >
          Remove
        </MenuItem>
      </RowActions>
    );

  const grantedCell = (m: RoleAssignment) => (
    <Typography variant="body2" color="text.secondary">
      {fmtDate(m.granted_at)}
    </Typography>
  );

  const grantedByCell = (m: RoleAssignment) => (
    <Typography variant="body2" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
      {m.granted_by}
    </Typography>
  );

  // The tenant/project page lists members as cards, like the other list pages;
  // the resource tab uses a plain table inside its card, like the other tabs.
  const table = isResource ? (
    <Table size="small" aria-label="Members">
      <TableHead>
        <TableRow>
          <TableCell>User</TableCell>
          <TableCell>Role</TableCell>
          <TableCell>Granted</TableCell>
          <TableCell>Granted by</TableCell>
          <TableCell sx={{ width: 40 }} />
        </TableRow>
      </TableHead>
      <TableBody>
        {members.map((m) => (
          <TableRow key={m.id}>
            <TableCell>
              <PrincipalCell m={m} />
            </TableCell>
            <TableCell>
              <RoleChip roleKey={m.role_definition} label={displayNameFor(m.role_definition)} />
            </TableCell>
            <TableCell>{grantedCell(m)}</TableCell>
            <TableCell>{grantedByCell(m)}</TableCell>
            <TableCell>{rowActions(m)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ) : (
    <ListingTable.Container disablePaper>
      <ListingTable variant="card" density="standard" aria-label="Members">
        <ListingTable.Head>
          <ListingTable.Row>
            <ListingTable.Cell>User</ListingTable.Cell>
            <ListingTable.Cell>Role</ListingTable.Cell>
            <ListingTable.Cell>Granted</ListingTable.Cell>
            <ListingTable.Cell>Granted by</ListingTable.Cell>
            <ListingTable.Cell align="right">Actions</ListingTable.Cell>
          </ListingTable.Row>
        </ListingTable.Head>
        <ListingTable.Body>
          {members.map((m) => (
            <ListingTable.Row key={m.id} variant="card">
              <ListingTable.Cell>
                <PrincipalCell m={m} />
              </ListingTable.Cell>
              <ListingTable.Cell>
                <RoleChip roleKey={m.role_definition} label={displayNameFor(m.role_definition)} />
              </ListingTable.Cell>
              <ListingTable.Cell>{grantedCell(m)}</ListingTable.Cell>
              <ListingTable.Cell>{grantedByCell(m)}</ListingTable.Cell>
              <ListingTable.Cell align="right">{rowActions(m)}</ListingTable.Cell>
            </ListingTable.Row>
          ))}
        </ListingTable.Body>
      </ListingTable>
    </ListingTable.Container>
  );

  const content = (
    <>
      {membersQuery.isLoading && <LoadingState label="Loading members…" />}

      {membersQuery.isError && !membersQuery.isLoading && (
        <ErrorState message={`Failed to load members: ${(membersQuery.error as Error).message}`} />
      )}

      {!membersQuery.isLoading && !membersQuery.isError && count === 0 && (
        <EmptyState
          icon={<ShieldUser />}
          title={
            isResource
              ? `No roles granted on ${scopeLabel ?? 'this resource'} yet`
              : `No members in ${(isProject ? projectId : tenantId) ?? (isProject ? 'this project' : 'this tenant')} yet`
          }
          description="Add a teammate by email (or by their OIDC subject) and grant them a role from the catalog. Roles range from Owner down to per-resource-type roles like Virtual Machine Contributor."
          action={
            canManageAccess ? (
              <Button variant="contained" startIcon={<Plus size={18} />} onClick={() => setInviteOpen(true)}>
                Add role assignment
              </Button>
            ) : undefined
          }
        />
      )}

      {!membersQuery.isLoading && !membersQuery.isError && count === 1 && canManageAccess && (
        <Typography variant="body2" color="text.secondary">
          You&apos;re the only one with a role on this {isResource ? 'resource' : isProject ? 'project' : 'tenant'}. Use
          the button above to add teammates.
        </Typography>
      )}

      {!membersQuery.isLoading && !membersQuery.isError && count > 0 && table}
    </>
  );

  // ── Add-role-assignment dialog ─────────────────────────────────────────────

  const userHint = pickedSub ? (
    <>
      Selected from the directory · <code>{pickedSub}</code>.
    </>
  ) : directoryDark ? (
    <>Enter an email (looked up in the directory) or paste a raw OIDC `sub` — find it on the user&apos;s JWT.</>
  ) : (
    'Pick a teammate from the directory.'
  );

  // Shared look of the selected-identity row and its empty "Select member" row.
  const identityRowSx = {
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    p: 1,
    border: 1,
    borderColor: 'divider',
    borderRadius: 1,
    bgcolor: 'background.paper',
  } as const;

  const roleInCatalog = catalog.some((r) => r.key === roleDefinition);

  const inviteDialog = (
    <Dialog open={inviteOpen} onClose={closeInvite} maxWidth="sm" fullWidth>
      <DialogTitle>Add role assignment</DialogTitle>
      <DialogContent>
        <Stack spacing={3}>
          {directoryDark ? (
            // Directory-dark (probe 501): no directory to browse, so the only
            // path is a plain dual-mode input (email or raw sub).
            <TextField
              label="User"
              labelPlacement="top"
              required
              fullWidth
              value={identity}
              onChange={(e) => {
                setIdentity(e.target.value);
                setPickedSub(null);
              }}
              placeholder="01abc123-0000-0000-0000-user000000001"
              helperText={userHint}
            />
          ) : (
            <FormControl required fullWidth>
              <FormLabel id={userLabelId}>User</FormLabel>
              {pickedSub ? (
                // A directory member is selected — show it as a chip-like row.
                <Box role="group" aria-labelledby={userLabelId} sx={identityRowSx}>
                  <NameAvatar name={identity} />
                  <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                      {identity}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ fontFamily: 'monospace' }}>
                      {pickedSub}
                    </Typography>
                  </Box>
                  <Button variant="text" size="small" onClick={openPicker}>
                    Change
                  </Button>
                </Box>
              ) : (
                // Nothing chosen yet — the affordance to open the picker.
                <Box role="group" aria-labelledby={userLabelId} sx={identityRowSx}>
                  <Typography variant="body2" color="text.secondary">
                    No member selected
                  </Typography>
                  <Button
                    variant="contained"
                    size="small"
                    startIcon={<UserPlus size={16} />}
                    sx={{ ml: 'auto' }}
                    onClick={openPicker}
                  >
                    Select member
                  </Button>
                </Box>
              )}
              <FormHelperText>{userHint}</FormHelperText>
            </FormControl>
          )}

          <TextField
            select
            label="Role"
            labelPlacement="top"
            required
            fullWidth
            value={roleDefinition}
            onChange={(e) => setRoleDefinition(e.target.value)}
            disabled={catalogQuery.isLoading}
            placeholder={catalogQuery.isLoading ? 'Loading roles…' : 'Select a role'}
            error={catalogQuery.isError}
            helperText={catalogQuery.isError ? 'Could not load the role catalog.' : undefined}
            slotProps={{
              select: {
                renderValue: (v) => displayNameFor(String(v)),
                MenuProps: { slotProps: { paper: { sx: { maxWidth: 560 } } } },
              },
            }}
          >
            {/* The default role is set before the catalog loads (and stays set
                if it fails to load); a hidden option keeps it a valid value. */}
            {!roleInCatalog && roleDefinition && (
              <MenuItem value={roleDefinition} sx={{ display: 'none' }}>
                {displayNameFor(roleDefinition)}
              </MenuItem>
            )}
            {catalog.map((r) => (
              <MenuItem key={r.key} value={r.key} sx={{ whiteSpace: 'normal' }}>
                <Stack spacing={0.25}>
                  <span>{r.display_name}</span>
                  <Typography variant="caption" color="text.secondary">
                    {r.description}
                  </Typography>
                </Stack>
              </MenuItem>
            ))}
          </TextField>

          {/* API error surfaced verbatim (the 422 copy is written for end users). */}
          {inviteMutation.isError && (
            <Typography variant="body2" color="error" role="alert">
              {(inviteMutation.error as Error).message}
            </Typography>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={closeInvite} disabled={inviteMutation.isPending}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => inviteMutation.mutate()}
          disabled={!identity.trim() || !roleDefinition || inviteMutation.isPending}
        >
          {inviteMutation.isPending ? 'Assigning…' : 'Assign role'}
        </Button>
      </DialogActions>
    </Dialog>
  );

  // ── Member picker ──────────────────────────────────────────────────────────

  const pickerStatus = (children: ReactNode) => (
    <Stack
      direction="row"
      spacing={1}
      sx={{ alignItems: 'center', justifyContent: 'center', p: 4, textAlign: 'center', color: 'text.secondary' }}
    >
      {children}
    </Stack>
  );

  // Rendered as a sibling of the dialog (not nested inside it) and raised above
  // it, so it slides in over the open dialog. It only ever opens from the
  // dialog's "Select member" button, which is itself behind the page's
  // permission gate.
  const memberPicker = (
    <DrawerPanel
      open={pickerOpen}
      onClose={() => setPickerOpen(false)}
      width={420}
      aria-label="Select a member from the directory"
      sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }}
    >
      <DrawerPanel.Header>
        <DrawerPanel.Title>Select member</DrawerPanel.Title>
        <DrawerPanel.Actions>
          <DrawerPanel.CloseButton label="Close member picker" />
        </DrawerPanel.Actions>
      </DrawerPanel.Header>

      {/* The search box stays put; only the list scrolls. */}
      <DrawerPanel.Body sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, overflowY: 'hidden' }}>
        <SearchBar
          fullWidth
          value={pickerSearch}
          onChange={(e) => setPickerSearch(e.target.value)}
          placeholder="Search by name or email"
          slotProps={{ htmlInput: { 'aria-label': 'Search the directory' } }}
        />

        {/* First load (no placeholder data yet) */}
        {browseQuery.isLoading &&
          pickerStatus(
            <>
              <CircularProgress size={20} />
              <Typography variant="body2">Loading the directory…</Typography>
            </>,
          )}

        {/* Non-fatal mid-browse failure (e.g. 502). The panel stays open and
            offers retry. */}
        {browseQuery.isError && !browseQuery.isLoading && (
          <Stack role="alert" spacing={1} sx={{ alignItems: 'center', p: 3, textAlign: 'center' }}>
            <Typography variant="body2" color="error">
              Directory temporarily unavailable — try again.
            </Typography>
            <Button variant="outlined" size="small" onClick={() => browseQuery.refetch()}>
              Try again
            </Button>
          </Stack>
        )}

        {/* Clean empty state */}
        {!browseQuery.isLoading &&
          !browseQuery.isError &&
          browseUsers.length === 0 &&
          pickerStatus(
            <Typography variant="body2">
              {pickerFilter ? <>No members match “{pickerFilter}”.</> : 'No members found in the directory.'}
            </Typography>,
          )}

        {!browseQuery.isError && browseUsers.length > 0 && (
          <>
            <Typography variant="caption" color="text.secondary" sx={{ px: 0.5 }}>
              {browseUsers.length} of {browseTotal}
            </Typography>
            <Box
              role="radiogroup"
              aria-label="Directory members"
              sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, overflowY: 'auto', flex: 1, minHeight: 0 }}
            >
              {browseUsers.map((u, i) => {
                const selected = draftUser?.sub === u.sub;
                return (
                  <ButtonBase
                    key={u.sub}
                    {...userRadio(i)}
                    onClick={() => setDraftUser(u)}
                    onDoubleClick={confirmPicker}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-start',
                      gap: 1.5,
                      width: '100%',
                      p: 1,
                      flexShrink: 0,
                      textAlign: 'left',
                      border: 1,
                      borderColor: selected ? 'primary.main' : 'transparent',
                      borderRadius: 1,
                      bgcolor: selected ? 'action.selected' : 'transparent',
                      '&:hover': { bgcolor: selected ? 'action.selected' : 'action.hover' },
                      '&.Mui-focusVisible': {
                        outline: (theme) => `2px solid ${(theme.vars ?? theme).palette.primary.main}`,
                        outlineOffset: -2,
                      },
                    }}
                  >
                    <NameAvatar name={u.display_name ?? u.email} />
                    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                      <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                        {u.display_name ?? u.email}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" noWrap>
                        {u.email}
                      </Typography>
                    </Box>
                    {selected && (
                      <Box component="span" sx={{ display: 'flex', color: 'primary.main', flexShrink: 0 }}>
                        <Check size={20} />
                      </Box>
                    )}
                  </ButtonBase>
                );
              })}
              {hasMore && (
                <Button
                  variant="text"
                  size="small"
                  sx={{ alignSelf: 'center', mt: 0.5, flexShrink: 0 }}
                  disabled={browseQuery.isFetching}
                  onClick={() => setPickerPages((p) => p + 1)}
                >
                  {browseQuery.isFetching ? 'Loading…' : 'Load more'}
                </Button>
              )}
            </Box>
          </>
        )}
      </DrawerPanel.Body>

      <DrawerPanel.Footer>
        <Button variant="outlined" onClick={() => setPickerOpen(false)}>
          Cancel
        </Button>
        <Button variant="contained" disabled={!draftUser} onClick={confirmPicker}>
          Select
        </Button>
      </DrawerPanel.Footer>
    </DrawerPanel>
  );

  // ── Layout ─────────────────────────────────────────────────────────────────

  // Resource detail pages already supply the page frame, the resource's name
  // and the tab strip, so the tab is a card like the other detail tabs.
  if (isResource) {
    return (
      <Card sx={{ p: 2 }}>
        <Stack
          direction="row"
          spacing={2}
          useFlexGap
          sx={{ mb: 2, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}
        >
          <Box>
            <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
              {title}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {subtitle}
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            {addButton}
            {refreshButton}
          </Stack>
        </Stack>
        <Stack spacing={2}>{content}</Stack>
        {inviteDialog}
        {memberPicker}
      </Card>
    );
  }

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>{title}</PageTitle.Header>
        <PageTitle.SubHeader>{subtitle}</PageTitle.SubHeader>
        <PageTitle.Actions>
          {refreshButton}
          {addButton}
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {content}
      </Stack>

      {inviteDialog}
      {memberPicker}
    </PageContent>
  );
}
