import { OpenFollowUp } from './OpenFollowUp';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useCampaignLinkClicks } from '@/api/campaigns';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

const pageSize = 25;
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function CampaignLinkClicks({ campaignId }: { campaignId: string }) {
  const [offset, setOffset] = useState(0);
  const [linkId, setLinkId] = useState('');
  const clicks = useCampaignLinkClicks(campaignId, offset);

  return (
    <Card>
      <CardHeader><CardTitle>Link clicks</CardTitle></CardHeader>
      <CardContent>
        {clicks.isLoading && <p role="status">Loading link clicks…</p>}
        {clicks.isError && (
          <div role="alert">
            Could not load link clicks. <Button variant="outline" onClick={() => void clicks.refetch()}>Retry</Button>
          </div>
        )}
        {clicks.data && (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              Clicks are attributed to the email recipient. Forwarded emails and automated scanners can register clicks.
            </p>
            {clicks.data.links?.length > 0 && (
              <div className="mb-4 rounded border p-3">
                <label className="block text-sm font-medium">
                  Link for follow-up
                  <select value={linkId} onChange={(event) => setLinkId(event.target.value)}
                    className="mt-1 block w-full rounded border bg-background p-2 text-sm">
                    <option value="">Choose a tracked link</option>
                    {clicks.data.links.map((link) => (
                      <option key={link.id} value={link.id}>
                        {link.label} · {link.template_name} · Link {link.position + 1}
                      </option>
                    ))}
                  </select>
                </label>
                {linkId && <OpenFollowUp key={linkId} id={campaignId} linkId={linkId} />}
              </div>
            )}
            {!clicks.data.items.length ? (
              <p className="text-sm">No per-link clicks recorded for this campaign yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b">
                      <th scope="col" className="p-2">Link</th>
                      <th scope="col" className="p-2">Lead</th>
                      <th scope="col" className="p-2">First click</th>
                      <th scope="col" className="p-2">Latest click</th>
                      <th scope="col" className="p-2">Clicks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clicks.data.items.map((click) => (
                      <tr key={click.id} className="border-b">
                        <td className="p-2">{click.label}</td>
                        <td className="p-2">
                          <Link to={`/leads/${click.lead_id}`} className="underline">{click.lead_name}</Link>
                        </td>
                        <td className="p-2"><time dateTime={click.first_clicked_at}>{dateTime.format(new Date(click.first_clicked_at))}</time></td>
                        <td className="p-2"><time dateTime={click.last_clicked_at}>{dateTime.format(new Date(click.last_clicked_at))}</time></td>
                        <td className="p-2">{click.click_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {(offset > 0 || clicks.data.hasMore) && (
              <div className="mt-3 flex gap-2">
                <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>Previous</Button>
                <Button variant="outline" size="sm" disabled={!clicks.data.hasMore} onClick={() => setOffset(offset + pageSize)}>Next</Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
