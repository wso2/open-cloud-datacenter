import { Box, Button, ListingTable, MenuItem, Stack, Typography } from '@wso2/oxygen-ui';
import { Plus, Split } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { useActiveProject } from '../hooks/useActiveProject';
import { fmtDate } from '../lib/date';
import { EmptyState, ErrorState, LoadingState } from './list/PageStates';
import { RowActions } from './list/RowActions';
import { useConfirmDialog } from './useConfirmDialog';
import StatusPill from './StatusPill';
import SubnetCreateDrawer from './SubnetCreateDrawer';
import { useToast } from './toast/useToast';

interface Subnet {
  id: string;
  vnet_id: string;
  name: string;
  cidr: string;
  gateway?: string;
  description?: string;
  status: string;
  message?: string;
  created_at: string;
}

interface SubnetsTabProps {
  vnetId: string;
  /** Parent VNet's address_space — used to check the new subnet fits inside one of these. */
  vnetAddressSpace: string[];
}

export default function SubnetsTab({ vnetId, vnetAddressSpace }: SubnetsTabProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const confirmDialog = useConfirmDialog();

  const [createOpen, setCreateOpen] = useState(false);

  const subnetsQuery = useQuery({
    queryKey: ['subnets', tenantId, projectId, vnetId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Subnet[];
    },
    refetchInterval: (q) => {
      const data = q.state.data as Subnet[] | undefined;
      const transitioning = data?.some((s) => s.status === 'PENDING' || s.status === 'DELETING');
      return transitioning ? 5_000 : false;
    },
  });

  const subnets = subnetsQuery.data ?? [];

  const deleteMutation = useMutation({
    mutationFn: async (subnetId: string) => {
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/subnets/{subnet_id}', {
        params: { path: { tenant_id: tenantId!, project_id: projectId!, vnet_id: vnetId, subnet_id: subnetId } },
      });
      if (error) {
        // dc-api error shape is { error: string }; surface the human message
        // so the 409 "attached resources" toast reads cleanly instead of as JSON.
        const msg =
          typeof error === 'string'
            ? error
            : typeof (error as { error?: unknown }).error === 'string'
              ? (error as { error: string }).error
              : JSON.stringify(error);
        throw new Error(msg);
      }
    },
    onSuccess: () => {
      toast.success('Delete requested');
      queryClient.invalidateQueries({ queryKey: ['subnets', tenantId, projectId, vnetId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (s: Subnet) => {
    const ok = await confirmDialog({
      title: `Delete subnet "${s.name}"?`,
      body: `CIDR ${s.cidr} will be released. VMs and bastions attached to this subnet will lose connectivity. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(s.id);
  };

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1}>
        <Button variant="contained" startIcon={<Plus size={18} />} onClick={() => setCreateOpen(true)}>
          Create subnet
        </Button>
      </Stack>

      {subnetsQuery.isLoading && <LoadingState label="Loading subnets…" />}

      {subnetsQuery.isError && !subnetsQuery.isLoading && (
        <ErrorState message={`Failed to load subnets: ${(subnetsQuery.error as Error).message}`} />
      )}

      {!subnetsQuery.isLoading && !subnetsQuery.isError && subnets.length === 0 && (
        <EmptyState
          icon={<Split />}
          title="No subnets yet"
          description="Create one above to start placing VMs into this VNet."
        />
      )}

      {subnets.length > 0 && (
        <ListingTable.Container disablePaper>
          <ListingTable variant="card" density="standard" aria-label="Subnets">
            <ListingTable.Head>
              <ListingTable.Row>
                <ListingTable.Cell>Name</ListingTable.Cell>
                <ListingTable.Cell>Status</ListingTable.Cell>
                <ListingTable.Cell>CIDR</ListingTable.Cell>
                <ListingTable.Cell>Gateway</ListingTable.Cell>
                <ListingTable.Cell>Created</ListingTable.Cell>
                <ListingTable.Cell align="right">Actions</ListingTable.Cell>
              </ListingTable.Row>
            </ListingTable.Head>
            <ListingTable.Body>
              {subnets.map((s) => (
                <ListingTable.Row key={s.id} variant="card">
                  <ListingTable.Cell>
                    <ListingTable.CellIcon
                      icon={
                        <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                          <Split size={20} />
                        </Box>
                      }
                      primary={s.name}
                      secondary={s.id}
                    />
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <StatusPill status={s.status} />
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                      {s.cidr}
                    </Typography>
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                      {s.gateway ?? '—'}
                    </Typography>
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <Typography variant="body2" color="text.secondary">
                      {fmtDate(s.created_at)}
                    </Typography>
                  </ListingTable.Cell>
                  <ListingTable.Cell align="right">
                    <RowActions label={`Actions for ${s.name}`}>
                      <MenuItem
                        onClick={() => void onDelete(s)}
                        disabled={deleteMutation.isPending}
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

      <SubnetCreateDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          toast.success('Subnet creating');
          setCreateOpen(false);
        }}
        vnetId={vnetId}
        vnetAddressSpace={vnetAddressSpace}
      />
    </Stack>
  );
}
