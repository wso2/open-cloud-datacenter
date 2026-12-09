import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Link,
  ListingTable,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@wso2/oxygen-ui';
import { ArrowLeftRight, Plus } from '@wso2/oxygen-ui-icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { fmtDate } from '../lib/date';
import { SelectField } from './form/SelectField';
import { EmptyState, ErrorState, LoadingState } from './list/PageStates';
import { RowActions } from './list/RowActions';
import { useConfirmDialog } from './useConfirmDialog';
import StatusPill from './StatusPill';
import { useToast } from './toast/useToast';

interface Peering {
  id: string;
  vnet_id: string;
  peer_vnet_id: string;
  tenant_id: string;
  name: string;
  allow_forwarded_traffic: boolean;
  status: string;
  message?: string;
  created_at: string;
}

interface VNet {
  id: string;
  name: string;
  tenant_id: string;
  status: string;
  address_space: string[];
}

interface PeeringsTabProps {
  vnetId: string;
  tenantId: string;
  projectId: string;
}

export default function PeeringsTab({ vnetId, tenantId, projectId }: PeeringsTabProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirmDialog = useConfirmDialog();

  const [createOpen, setCreateOpen] = useState(false);
  const [peerVnetId, setPeerVnetId] = useState('');
  const [name, setName] = useState('');
  const [allowForwarded, setAllowForwarded] = useState(false);

  const peeringsQuery = useQuery({
    queryKey: ['peerings', tenantId, projectId, vnetId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/peerings', {
        params: { path: { tenant_id: tenantId, project_id: projectId, vnet_id: vnetId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Peering[];
    },
    refetchInterval: (q) => {
      const data = q.state.data as Peering[] | undefined;
      const transitioning = data?.some((p) => p.status === 'PENDING' || p.status === 'DELETING');
      return transitioning ? 5_000 : false;
    },
  });

  // For peer-VNet name lookup + the create dropdown options.
  const vnetsQuery = useQuery({
    queryKey: ['vnets', tenantId, projectId],
    enabled: Boolean(tenantId) && Boolean(projectId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/projects/{project_id}/vnets', {
        params: { path: { tenant_id: tenantId, project_id: projectId } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as VNet[];
    },
  });

  const allVnets = vnetsQuery.data ?? [];
  const vnetById = new Map(allVnets.map((v) => [v.id, v]));

  // Candidates for "peer with" — every VNet in this project that is ACTIVE,
  // is not this VNet itself, and isn't already peered with this VNet.
  const peerings = peeringsQuery.data ?? [];
  const alreadyPeeredIds = new Set(
    peerings.flatMap((p) => [p.vnet_id, p.peer_vnet_id]).filter((id) => id !== vnetId)
  );
  const candidatePeers = allVnets.filter(
    (v) => v.id !== vnetId && v.status === 'ACTIVE' && !alreadyPeeredIds.has(v.id)
  );

  const nameValid = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name);
  const formValid = nameValid && Boolean(peerVnetId);

  const createMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        name,
        peer_vnet_id: peerVnetId,
        allow_forwarded_traffic: allowForwarded,
      };
      const { error } = await api.POST('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/peerings', {
        params: { path: { tenant_id: tenantId, project_id: projectId, vnet_id: vnetId } },
        body: body as never,
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Peering creating');
      queryClient.invalidateQueries({ queryKey: ['peerings', tenantId, projectId, vnetId] });
      setCreateOpen(false);
      setPeerVnetId('');
      setName('');
      setAllowForwarded(false);
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: async (peering: Peering) => {
      // The peering is owned by whichever VNet initiated it. We must call
      // DELETE on that side; the API rejects DELETE from the peer side
      // (Azure pattern). Find the owning VNet.
      const { error } = await api.DELETE('/v1/tenants/{tenant_id}/projects/{project_id}/vnets/{vnet_id}/peerings/{peering_id}', {
        params: { path: { tenant_id: tenantId, project_id: projectId, vnet_id: peering.vnet_id, peering_id: peering.id } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
    },
    onSuccess: () => {
      toast.success('Delete requested');
      queryClient.invalidateQueries({ queryKey: ['peerings', tenantId, projectId, vnetId] });
    },
    onError: (e: Error) => toast.error(`Delete failed: ${e.message}`),
  });

  const onDelete = async (p: Peering) => {
    const isLocal = p.vnet_id === vnetId;
    const ok = await confirmDialog({
      title: `Delete peering "${p.name}"?`,
      body: isLocal
        ? 'Cross-VNet traffic between the two networks will stop immediately. This cannot be undone.'
        : 'This peering was initiated from the other VNet. Deleting it here will remove it for both sides.',
      confirmLabel: 'Delete peering',
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(p);
  };

  // Determine the "remote" VNet for each row, relative to the VNet we're viewing.
  const rows = peerings.map((p) => {
    const remoteId = p.vnet_id === vnetId ? p.peer_vnet_id : p.vnet_id;
    const remote = vnetById.get(remoteId);
    const isInbound = p.vnet_id !== vnetId;
    return { peering: p, remoteId, remoteName: remote?.name ?? remoteId, isInbound };
  });

  const nameError = Boolean(name) && !nameValid;

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          startIcon={<Plus size={18} />}
          onClick={() => setCreateOpen(true)}
          disabled={candidatePeers.length === 0}
        >
          Create peering
        </Button>
      </Stack>

      {peeringsQuery.isLoading && <LoadingState label="Loading peerings…" />}

      {peeringsQuery.isError && !peeringsQuery.isLoading && (
        <ErrorState message={`Failed to load peerings: ${(peeringsQuery.error as Error).message}`} />
      )}

      {!peeringsQuery.isLoading && !peeringsQuery.isError && peerings.length === 0 && (
        <EmptyState
          icon={<ArrowLeftRight />}
          title="No peerings yet"
          description="A peering links this VNet to another VNet in the same project — traffic flows in both directions once active."
        />
      )}

      {peerings.length > 0 && (
        <ListingTable.Container disablePaper>
          <ListingTable variant="card" density="standard" aria-label="Peerings">
            <ListingTable.Head>
              <ListingTable.Row>
                <ListingTable.Cell>Name</ListingTable.Cell>
                <ListingTable.Cell>Status</ListingTable.Cell>
                <ListingTable.Cell>Peered VNet</ListingTable.Cell>
                <ListingTable.Cell>Created</ListingTable.Cell>
                <ListingTable.Cell align="right">Actions</ListingTable.Cell>
              </ListingTable.Row>
            </ListingTable.Head>
            <ListingTable.Body>
              {rows.map(({ peering: p, remoteId, remoteName, isInbound }) => (
                <ListingTable.Row key={p.id} variant="card">
                  <ListingTable.Cell>
                    <ListingTable.CellIcon
                      icon={
                        <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                          <ArrowLeftRight size={20} />
                        </Box>
                      }
                      primary={p.name}
                      secondary={p.id}
                    />
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <StatusPill status={p.status} />
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <Stack direction="row" spacing={0.75} sx={{ alignItems: 'baseline' }}>
                      <Link
                        component={RouterLink}
                        to={`/tenants/${tenantId}/projects/${projectId}/vnets/${remoteId}`}
                        underline="hover"
                        sx={{ fontWeight: 600 }}
                      >
                        {remoteName}
                      </Link>
                      {isInbound && (
                        <Typography variant="caption" color="text.secondary" sx={{ fontStyle: 'italic' }}>
                          (created from peer)
                        </Typography>
                      )}
                    </Stack>
                  </ListingTable.Cell>
                  <ListingTable.Cell>
                    <Typography variant="body2" color="text.secondary">
                      {fmtDate(p.created_at)}
                    </Typography>
                  </ListingTable.Cell>
                  <ListingTable.Cell align="right">
                    <RowActions label={`Actions for ${p.name}`}>
                      <MenuItem
                        onClick={() => void onDelete(p)}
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

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Create peering</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5}>
            <TextField
              label="Name"
              labelPlacement="top"
              required
              fullWidth
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
              placeholder="e.g. prod-to-dev"
              error={nameError}
              helperText={
                nameError
                  ? 'Must start with a letter; only lowercase letters, numbers, hyphens.'
                  : 'Lowercase letters, numbers, hyphens. Unique within this VNet.'
              }
            />
            <SelectField
              label="Peer with"
              required
              value={peerVnetId}
              onChange={setPeerVnetId}
              placeholder={candidatePeers.length === 0 ? 'No eligible VNets' : 'Select a VNet'}
              options={candidatePeers.map((v) => ({ value: v.id, label: v.name }))}
              helperText="Select another VNet in this project. Must be Active."
            />
            <FormControlLabel
              control={
                <Switch checked={allowForwarded} onChange={(e) => setAllowForwarded(e.target.checked)} />
              }
              label="Allow forwarded traffic (accepted but not yet enforced)"
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setCreateOpen(false)} disabled={createMutation.isPending}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => createMutation.mutate()}
            disabled={!formValid || createMutation.isPending}
          >
            {createMutation.isPending ? 'Creating…' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
