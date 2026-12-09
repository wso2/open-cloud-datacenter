import {
  Box,
  Button,
  Link,
  ListingTable,
  MenuItem,
  PageContent,
  PageTitle,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { Database as DatabaseIcon, Plus, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { useConfirmDialog } from '../components/useConfirmDialog';
import DatabaseCreateDrawer, { type DatabaseCreated } from '../components/DatabaseCreateDrawer';
import StatusPill from '../components/StatusPill';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { RowActions } from '../components/list/RowActions';
import { useCan } from '../api/useCan';
import { PermissionTooltip } from '../components/PermissionTooltip';
import { useToast } from '../components/toast/useToast';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

interface Database {
  id: string;
  name: string;
  engine: string;
  engine_version?: string;
  instance_class: string;
  allocated_storage_gb: number;
  network_mode: string;
  status: string;
  endpoint_address?: string;
  endpoint_port?: number;
  created_at: string;
}

export default function DatabasesListPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const { can } = useCan(tenantId, ['database/servers/write'], projectId);
  const canWrite = can('database/servers/write');
  const navigate = useNavigate();
  const confirmDialog = useConfirmDialog();

  const [createOpen, setCreateOpen] = useState(false);

  const dbsQuery = useQuery({
    queryKey: ['databases', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET(
        '/v1/tenants/{tenant_id}/projects/{project_id}/databases',
        { params: { path: { tenant_id: tenantId!, project_id: projectId! } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Database[];
    },
    // Poll while any database is provisioning or being torn down.
    refetchInterval: (query) => {
      const data = query.state.data as Database[] | undefined;
      return data?.some((db) => db.status === 'PENDING' || db.status === 'DELETING')
        ? 5000
        : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE(
        '/v1/tenants/{tenant_id}/projects/{project_id}/databases/{id}',
        { params: { path: { tenant_id: tenantId!, project_id: projectId!, id } } },
      );
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Database deletion started');
      queryClient.invalidateQueries({ queryKey: ['databases', tenantId, projectId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (db: Database) => {
    const ok = await confirmDialog({
      title: `Delete database "${db.name}"?`,
      body: 'The VM, data volumes, and credentials will be permanently destroyed. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
      typeToConfirm: db.name,
    });
    if (!ok) return;
    deleteMutation.mutate(db.id);
  };

  const onCreated = (db: DatabaseCreated) => {
    toast.success(`Database "${db.name}" created — provisioning in background…`);
    navigate(`${db.id}`);
  };

  const dbs = dbsQuery.data ?? [];
  const count = dbs.length;

  const createButton = (
    <PermissionTooltip when={!canWrite} reason="You need write access in this project to create databases">
      <Button
        variant="contained"
        startIcon={<Plus size={18} />}
        onClick={() => setCreateOpen(true)}
        disabled={!canWrite}
      >
        Create database
      </Button>
    </PermissionTooltip>
  );

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Databases</PageTitle.Header>
        <PageTitle.SubHeader>
          Managed PostgreSQL databases. Each database runs as a dedicated VM provisioned by the dbaas controller.
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => dbsQuery.refetch()}
            disabled={dbsQuery.isFetching}
          >
            Refresh
          </Button>
          {createButton}
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {dbsQuery.isLoading && <LoadingState label="Loading databases…" />}

        {dbsQuery.isError && !dbsQuery.isLoading && (
          <ErrorState message={listErrorMessage(dbsQuery.error, 'databases')} />
        )}

        {!dbsQuery.isLoading && !dbsQuery.isError && count === 0 && (
          <EmptyState
            icon={<DatabaseIcon />}
            title="No databases in this project yet"
            description="A managed database gives your workloads a dedicated PostgreSQL instance. Credentials are provisioned by the controller and shown once on first retrieval."
            action={createButton}
          />
        )}

        {!dbsQuery.isLoading && !dbsQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Databases">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                  <ListingTable.Cell>Engine</ListingTable.Cell>
                  <ListingTable.Cell>Instance class</ListingTable.Cell>
                  <ListingTable.Cell>Storage</ListingTable.Cell>
                  <ListingTable.Cell>Endpoint</ListingTable.Cell>
                  <ListingTable.Cell>Created</ListingTable.Cell>
                  <ListingTable.Cell align="right">Actions</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {dbs.map((db) => (
                  <ListingTable.Row key={db.id} variant="card">
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <DatabaseIcon size={20} />
                          </Box>
                        }
                        primary={
                          <Link component={RouterLink} to={`${db.id}`} underline="hover" sx={{ fontWeight: 600 }}>
                            {db.name}
                          </Link>
                        }
                        secondary={db.id}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill status={db.status} />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {db.engine}{db.engine_version ? ` ${db.engine_version}` : ''}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {db.instance_class}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {db.allocated_storage_gb} GB
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {db.endpoint_address && db.endpoint_port
                          ? `${db.endpoint_address}:${db.endpoint_port}`
                          : '—'}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <Typography variant="body2" color="text.secondary">
                        {fmtDate(db.created_at)}
                      </Typography>
                    </ListingTable.Cell>
                    <ListingTable.Cell align="right">
                      <RowActions label={`Actions for ${db.name}`}>
                        <MenuItem onClick={() => navigate(`${db.id}`)}>Open</MenuItem>
                        <MenuItem
                          onClick={() => void onDelete(db)}
                          disabled={!canWrite || deleteMutation.isPending || db.status === 'DELETING'}
                          sx={{ color: 'error.main' }}
                        >
                          Delete
                        </MenuItem>
                      </RowActions>
                    </ListingTable.Cell>
                  </ListingTable.Row>
                ))}
              </ListingTable.Body>
            </ListingTable>
          </ListingTable.Container>
        )}
      </Stack>

      <DatabaseCreateDrawer open={createOpen} onClose={() => setCreateOpen(false)} onCreated={onCreated} />
    </PageContent>
  );
}
