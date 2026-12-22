import { useMutation } from '@tanstack/react-query';
import { apiClient, type ApiResponse } from '@/api/client';
import { Button } from '@/components/ui/button';

interface PreviewInput {
  kind: 'campaign' | 'newsletter';
  id?: string;
  label: string;
  html: string;
}

export function EmailUtmPreview({ kind, id, label, html }: PreviewInput) {
  const preview = useMutation({
    mutationFn: async () => {
      const response = await apiClient.post<ApiResponse<{ position: number; label: string; destination: string }[]>>(
        '/campaigns/email-attribution/preview', { kind, id, label, html },
      );
      return response.data.data;
    },
  });

  if (!html) return null;
  return (
    <div className="space-y-2 rounded border p-3 text-sm">
      <Button type="button" variant="outline" size="sm" disabled={preview.isPending} onClick={() => preview.mutate()}>
        {preview.isPending ? 'Preparing…' : 'Preview tracked links'}
      </Button>
      {preview.isError && <p role="alert">Could not preview the tracked links.</p>}
      {preview.data && (
        <>
          {!id && <p className="text-xs text-muted-foreground">The CRM assigns the send ID when saved.</p>}
          {preview.data.length ? (
            <ul className="space-y-2">{preview.data.map((link) => (
              <li key={link.position}><span className="font-medium">{link.label}</span><p className="break-all text-xs">{link.destination}</p></li>
            ))}</ul>
          ) : <p>No eligible website links in this message.</p>}
        </>
      )}
    </div>
  );
}
