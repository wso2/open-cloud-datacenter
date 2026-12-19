import {
  Box,
  Button,
  ListingTable,
  PageContent,
  PageTitle,
  Stack,
} from '@wso2/oxygen-ui';
import { Image as ImageIcon, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { useApi } from '../api/useApi';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import StatusPill from '../components/StatusPill';

/**
 * Images is a read-only view of the platform's image catalog. Platform
 * admins manage the catalog (`dcctl admin image`, /v1/admin/images); dc-api
 * downloads every catalog image into every zone. Tenants cannot add images.
 * Each row shows the image's state in the local zone; the VM and cluster
 * forms offer only ready images.
 *
 * No upload, no delete, no row actions. If a tenant needs a new
 * image, that's a request to the platform team, not a self-serve
 * operation.
 */

type ImageStatus = 'pending' | 'importing' | 'ready' | 'failed' | 'unknown';

interface Image {
  id: string;
  display_name: string;
  namespace: string;
  status: ImageStatus;
  progress: number;
}

/** Maps an image's zone state onto the shared status pill. */
function imagePill(img: Image): { status: string; label?: string } {
  switch (img.status) {
    case 'ready':
      return { status: 'AVAILABLE' };
    case 'importing':
      return { status: 'PENDING', label: `Downloading ${img.progress}%` };
    case 'pending':
      return { status: 'PENDING', label: 'Queued' };
    case 'failed':
      return { status: 'FAILED', label: 'Failed, retrying' };
    default:
      return { status: 'UNKNOWN', label: 'Unknown' };
  }
}

export default function ImagesPage() {
  const api = useApi();
  const { tenantId } = useParams<{ tenantId: string }>();

  const imagesQuery = useQuery({
    queryKey: ['images', tenantId],
    enabled: Boolean(tenantId),
    queryFn: async () => {
      const { data, error } = await api.GET('/v1/tenants/{tenant_id}/images', {
        params: { path: { tenant_id: tenantId! } },
      });
      if (error) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
      return (data ?? []) as Image[];
    },
  });

  const images = imagesQuery.data ?? [];
  const count = images.length;
  const ready = images.filter((i) => i.status === 'ready').length;

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Images</PageTitle.Header>
        <PageTitle.SubHeader>
          {imagesQuery.isLoading
            ? 'Loading…'
            : `${count} image${count === 1 ? '' : 's'} in the catalog, ${ready} ready for VM and cluster creation`}
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => imagesQuery.refetch()}
            disabled={imagesQuery.isFetching}
          >
            Refresh
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        <Box
          sx={{
            p: 2,
            border: 1,
            borderStyle: 'dashed',
            borderColor: 'divider',
            borderRadius: 1,
            bgcolor: 'action.hover',
            color: 'text.secondary',
            typography: 'body2',
          }}
        >
          Images are curated by the platform team. To request a new image, contact the platform
          team — uploads aren&apos;t self-service.
        </Box>

        {imagesQuery.isLoading && <LoadingState label="Loading images…" />}

        {imagesQuery.isError && !imagesQuery.isLoading && (
          <ErrorState message={`Failed to load images: ${(imagesQuery.error as Error).message}`} />
        )}

        {!imagesQuery.isLoading && !imagesQuery.isError && count === 0 && (
          <EmptyState
            icon={<ImageIcon />}
            title="No images yet"
            description="The platform team hasn't published any images for this datacenter yet. Contact the platform team to get started."
          />
        )}

        {!imagesQuery.isLoading && !imagesQuery.isError && count > 0 && (
          <ListingTable.Container disablePaper>
            <ListingTable variant="card" density="standard" aria-label="Images">
              <ListingTable.Head>
                <ListingTable.Row>
                  <ListingTable.Cell>Name</ListingTable.Cell>
                  <ListingTable.Cell>Status</ListingTable.Cell>
                </ListingTable.Row>
              </ListingTable.Head>
              <ListingTable.Body>
                {images.map((img) => (
                  <ListingTable.Row key={img.id} variant="card">
                    <ListingTable.Cell>
                      <ListingTable.CellIcon
                        icon={
                          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                            <ImageIcon size={20} />
                          </Box>
                        }
                        primary={img.display_name}
                      />
                    </ListingTable.Cell>
                    <ListingTable.Cell>
                      <StatusPill {...imagePill(img)} />
                    </ListingTable.Cell>
                  </ListingTable.Row>
                ))}
              </ListingTable.Body>
            </ListingTable>
          </ListingTable.Container>
        )}
      </Stack>
    </PageContent>
  );
}
