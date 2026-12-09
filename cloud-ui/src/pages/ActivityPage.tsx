import {
  Button,
  Link,
  ListingTable,
  PageContent,
  PageTitle,
  Stack,
  Typography,
} from '@wso2/oxygen-ui';
import { History, RefreshCw } from '@wso2/oxygen-ui-icons-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ACTIVITY_RESOURCE_ROUTES, useActivityQuery, type ActivityEvent } from '../api/activity';
import { useActiveProject } from '../hooks/useActiveProject';
import { EmptyState, ErrorState, LoadingState } from '../components/list/PageStates';
import { listErrorMessage } from '../lib/apiError';
import { fmtDate } from '../lib/date';

const PAGE_SIZE = 20;

const actionColor = (action: string): string | undefined => {
  switch (action) {
    case 'CREATE':
      return 'success.main';
    case 'DELETE':
      return 'error.main';
    case 'STATUS_CHANGE':
      return 'warning.main';
    default:
      return undefined;
  }
};

/**
 * Colored action label. StatusPill is deliberately NOT reused here: its
 * variants map ResourceStatus values, not activity actions.
 */
function ActionText({ action }: { action: string }) {
  return (
    <Typography variant="body2" component="span" sx={{ fontWeight: 600, color: actionColor(action) }}>
      {action}
    </Typography>
  );
}

export default function ActivityPage() {
  const navigate = useNavigate();
  const { tenantId } = useParams<{ tenantId: string }>();
  const { projectId } = useActiveProject();
  const [offset, setOffset] = useState(0);

  const activityQuery = useActivityQuery(tenantId, projectId, PAGE_SIZE, offset);

  const items: ActivityEvent[] = activityQuery.data?.items ?? [];
  const total = activityQuery.data?.total ?? 0;
  const showingFrom = total === 0 ? 0 : offset + 1;
  const showingTo = Math.min(offset + items.length, total);

  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>Activity</PageTitle.Header>
        <PageTitle.SubHeader>
          {activityQuery.isLoading
            ? 'Loading…'
            : `${total} event${total === 1 ? '' : 's'} in this project`}
        </PageTitle.SubHeader>
        <PageTitle.Actions>
          <Button
            variant="outlined"
            startIcon={<RefreshCw size={18} />}
            onClick={() => activityQuery.refetch()}
            disabled={activityQuery.isFetching}
          >
            Refresh
          </Button>
        </PageTitle.Actions>
      </PageTitle>

      <Stack spacing={3} sx={{ mt: 3 }}>
        {activityQuery.isLoading && <LoadingState label="Loading activity…" />}

        {activityQuery.isError && !activityQuery.isLoading && (
          <ErrorState message={listErrorMessage(activityQuery.error, 'activity')} />
        )}

        {!activityQuery.isLoading && !activityQuery.isError && items.length === 0 && (
          <EmptyState
            icon={<History />}
            title="No activity yet"
            description="Events appear here as resources in this project are created, change status, or are deleted."
          />
        )}

        {!activityQuery.isLoading && !activityQuery.isError && items.length > 0 && (
          <>
            <ListingTable.Container disablePaper>
              <ListingTable variant="card" density="standard" aria-label="Project activity">
                <ListingTable.Head>
                  <ListingTable.Row>
                    <ListingTable.Cell>Time</ListingTable.Cell>
                    <ListingTable.Cell>Action</ListingTable.Cell>
                    <ListingTable.Cell>Resource</ListingTable.Cell>
                    <ListingTable.Cell>Actor</ListingTable.Cell>
                    <ListingTable.Cell>Status change</ListingTable.Cell>
                    <ListingTable.Cell>Message</ListingTable.Cell>
                  </ListingTable.Row>
                </ListingTable.Head>
                <ListingTable.Body>
                  {items.map((ev) => {
                    const route = ACTIVITY_RESOURCE_ROUTES[ev.resource_type];
                    return (
                      <ListingTable.Row key={ev.id} variant="card">
                        <ListingTable.Cell>
                          <Typography variant="body2" color="text.secondary">
                            {fmtDate(ev.created_at)}
                          </Typography>
                        </ListingTable.Cell>
                        <ListingTable.Cell>
                          <ActionText action={ev.action} />
                        </ListingTable.Cell>
                        <ListingTable.Cell>
                          {route && ev.resource_id ? (
                            <Link
                              component="button"
                              variant="body2"
                              underline="hover"
                              sx={{ fontWeight: 600 }}
                              onClick={() => navigate(`../${route}/${ev.resource_id}`)}
                            >
                              {ev.resource_name}
                            </Link>
                          ) : (
                            <>
                              <Typography variant="body2">{ev.resource_name}</Typography>
                              <Typography variant="caption" component="div" color="text.secondary">
                                {ev.resource_type}
                              </Typography>
                            </>
                          )}
                        </ListingTable.Cell>
                        <ListingTable.Cell>
                          <Typography variant="body2" color="text.secondary">
                            {ev.actor_id}
                          </Typography>
                        </ListingTable.Cell>
                        <ListingTable.Cell>
                          <Typography variant="body2">
                            {ev.from_status && ev.to_status
                              ? `${ev.from_status} → ${ev.to_status}`
                              : '—'}
                          </Typography>
                        </ListingTable.Cell>
                        <ListingTable.Cell>
                          <Typography variant="body2" color="text.secondary">
                            {ev.message ?? '—'}
                          </Typography>
                        </ListingTable.Cell>
                      </ListingTable.Row>
                    );
                  })}
                </ListingTable.Body>
              </ListingTable>
            </ListingTable.Container>

            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Button
                variant="outlined"
                size="small"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Previous
              </Button>
              <Button
                variant="outlined"
                size="small"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                Next
              </Button>
              <Typography variant="body2" color="text.secondary" sx={{ pl: 1 }}>
                Showing {showingFrom}–{showingTo} of {total}
              </Typography>
            </Stack>
          </>
        )}
      </Stack>
    </PageContent>
  );
}
