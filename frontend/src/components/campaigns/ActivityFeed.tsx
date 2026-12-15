import { useState } from 'react';
import { CAMPAIGN_DETAILS_PAGE_SIZE, useCampaignActivity } from '@/api/campaigns';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingTable } from '@/components/ui/LoadingTable';
import { Activity } from 'lucide-react';
import { CampaignPager } from './CampaignPager';

interface Props {
  campaignId: string;
}

const KIND_STYLES: Record<string, string> = {
  send: 'bg-green-100 text-green-700',
  failure: 'bg-red-100 text-red-700',
  reply: 'bg-purple-100 text-purple-700',
  operator: 'bg-slate-100 text-slate-700',
};

/** Chronological scheduling, sending, reply, failure, and operator history. */
const OPERATOR_LABELS: Record<string, string> = {
  'campaign.created': 'Campaign created',
  'campaign.updated': 'Campaign updated',
  'campaign.launched': 'Campaign launched',
  'campaign.paused': 'Campaign paused',
  'campaign.resumed': 'Campaign resumed',
  'campaign.leads_added': 'Leads added',
};

export function ActivityFeed({ campaignId }: Props) {
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const cursor = cursors[cursors.length - 1];
  const { data, isLoading, isFetching, isError, refetch } = useCampaignActivity(campaignId, {
    limit: CAMPAIGN_DETAILS_PAGE_SIZE,
    ...(cursor ? { cursor } : {}),
  });
  const items = data?.items ?? [];
  const nextCursor = data?.nextCursor;

  return (
    <Card aria-labelledby="activity-title">
      <CardHeader>
        <CardTitle id="activity-title" className="text-lg">
          Activity
        </CardTitle>
        <CardDescription>Sends, replies, failures, and operator actions.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <LoadingTable rows={4} cols={2} />
        ) : isError ? (
          <ErrorState
            title="Could not load activity"
            message="Operational history is unavailable right now."
            onRetry={() => refetch()}
          />
        ) : items.length > 0 ? (
          <ol className="space-y-2">
            {items.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm"
              >
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${KIND_STYLES[item.kind] ?? KIND_STYLES.operator}`}
                >
                  {item.kind}
                </span>
                <span className="text-slate-600">
                  {item.stepNumber != null && `Step ${item.stepNumber} · `}
                  {item.kind === 'operator'
                    ? OPERATOR_LABELS[item.status ?? ''] ?? 'Campaign activity'
                    : item.channel ?? item.status ?? ''}
                </span>
                <span className="ml-auto text-xs text-slate-400">
                  {new Date(item.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState
            icon={<Activity className="h-6 w-6" />}
            title={cursors.length > 1 ? 'No activity on this page' : 'No activity yet'}
            description={cursors.length > 1 ? 'Go back to see a newer page of activity.' : 'Launches, sends, pauses, and retries will appear here.'}
          />
        )}
        {(items.length > 0 || cursors.length > 1) && (
          <CampaignPager name="Activity" page={cursors.length} count={items.length}
            busy={isFetching} hasNext={Boolean(data?.hasMore && nextCursor && nextCursor !== cursor)}
            onPrevious={() => setCursors((prev) => prev.slice(0, -1))}
            onNext={() => { if (nextCursor) setCursors((prev) => [...prev, nextCursor]); }}
          />
        )}
      </CardContent>
    </Card>
  );
}
