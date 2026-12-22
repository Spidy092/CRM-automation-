import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient, type ApiResponse } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

type Counts = { clicks: number; recipients: number; forms: number; bookings: number };
type Link = Counts & {
  label: string; position: number; step_number: number | null;
  source: string | null; medium: string | null; campaign: string | null; content: string | null;
};
type Report = { totals: Counts; links: Link[]; hasMore: boolean };

const filters = [
  ['from', 'Click date from', 'date'],
  ['to', 'Click date through', 'date'],
  ['source', 'UTM source', 'text'],
  ['medium', 'UTM medium', 'text'],
  ['campaign', 'UTM campaign', 'text'],
  ['content', 'UTM content', 'text'],
] as const;

export function EmailAttributionReport({ kind, id }: { kind: 'campaign' | 'newsletter'; id: string }) {
  const [applied, setApplied] = useState<Record<string, string>>({});
  const report = useQuery({
    queryKey: ['email-attribution', kind, id, applied],
    queryFn: async () => {
      const path = kind === 'campaign' ? `/campaigns/${id}` : `/newsletter/admin/broadcasts/${id}`;
      const res = await apiClient.get<ApiResponse<Report>>(`${path}/email-attribution`, { params: applied });
      return res.data.data;
    },
  });
  return (
    <Card>
      <CardHeader><CardTitle>Email attribution</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const params: Record<string, string> = {};
          for (const [key] of filters) {
            const value = form.get(key);
            if (typeof value === 'string' && value.trim()) {
              params[key] = key === 'from' || key === 'to' ? value : encodeURIComponent(value.trim());
            }
          }
          setApplied(params);
        }}>
          {filters.map(([name, label, type]) => (
            <label key={name} className="grid gap-1 text-xs">{label}
              <input name={name} type={type} className="w-36 rounded border bg-background p-1.5" />
            </label>
          ))}
          <Button type="submit" variant="outline" size="sm">Apply filters</Button>
        </form>
        <p className="text-xs text-muted-foreground">Dates are UTC. Automated email scanners can register clicks.</p>
        {report.isLoading && <p role="status">Loading attribution…</p>}
        {report.isError && <p role="alert">Could not load attribution. <Button variant="ghost" onClick={() => void report.refetch()}>Retry</Button></p>}
        {report.data && (
          <>
            <p className="text-sm">{report.data.totals.clicks} clicks · {report.data.totals.recipients} unique recipients · {report.data.totals.forms} forms · {report.data.totals.bookings} bookings</p>
            {report.data.links.length === 0 ? <p className="text-sm">No tracked activity for these filters.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr>{['Link', 'Send step', 'UTM tags', 'Clicks', 'Recipients', 'Forms', 'Bookings'].map((label) => <th scope="col" key={label} className="p-2">{label}</th>)}</tr></thead>
                  <tbody>{report.data.links.map((row, index) => (
                    <tr key={index} className="border-t">
                      <td className="p-2">{row.label} · Link {row.position + 1}</td>
                      <td className="p-2">{row.step_number ?? '—'}</td>
                      <td className="p-2">{[row.source, row.medium, row.campaign, row.content].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="p-2">{row.clicks}</td><td className="p-2">{row.recipients}</td>
                      <td className="p-2">{row.forms}</td><td className="p-2">{row.bookings}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            {report.data.hasMore && <p className="text-xs">Showing the 100 links with the most clicks. Narrow the filters to see more.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
