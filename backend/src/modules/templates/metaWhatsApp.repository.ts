import { query } from '../../shared/utils/db';

export interface MetaTemplateReview {
  templateId: string;
  time: number;
  status: string;
  reason: string | null;
}

export async function storeMetaTemplateReviews(
  records: Array<{ key: string; accountId: string; review: MetaTemplateReview }>,
): Promise<void> {
  await query(
    `INSERT INTO webhook_events (provider, event_id, raw_payload, status, processed_at)
     SELECT 'whatsapp_template', event->>'key', event - 'key', 'processed', NOW()
     FROM jsonb_array_elements($1::jsonb) AS events(event)
     ON CONFLICT (provider, event_id) DO NOTHING`,
    [JSON.stringify(records)],
  );
}

export async function findMetaTemplateReviews(accountId: string): Promise<MetaTemplateReview[]> {
  const rows = await query<{ review: MetaTemplateReview }>(
    `SELECT DISTINCT ON (raw_payload->'review'->>'templateId') raw_payload->'review' AS review
     FROM webhook_events
     WHERE provider = 'whatsapp_template' AND event_id LIKE $1 AND status = 'processed'
     ORDER BY raw_payload->'review'->>'templateId', (raw_payload->'review'->>'time')::bigint DESC,
       received_at DESC, event_id DESC`,
    [`${accountId}:%`],
  );
  return rows.map(({ review }) => review);
}
