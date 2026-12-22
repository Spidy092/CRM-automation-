import { pool, queryOne } from '../../shared/utils/db';
import type { TrackedEmailLink } from './email-link-tracking';

export async function saveNewsletterEmailLinks(
  broadcastId: string,
  subscriberId: string,
  links: TrackedEmailLink[],
): Promise<void> {
  if (!links.length) return;
  await pool.query(
    `INSERT INTO newsletter_email_links (id, broadcast_id, subscriber_id, position, label, destination)
     SELECT id, $1, $2, position, label, destination
     FROM jsonb_to_recordset($3::jsonb) AS link(id uuid, position int, label text, destination text)`,
    [broadcastId, subscriberId, JSON.stringify(links)],
  );
}

export function recordNewsletterEmailClick(
  id: string,
): Promise<{ destination: string; reference: string } | null> {
  return queryOne(
    `WITH click AS (
       INSERT INTO email_attribution_clicks (newsletter_link_id)
       SELECT id FROM newsletter_email_links WHERE id = $1
       RETURNING id, newsletter_link_id
     )
     SELECT link.destination, click.id AS reference
     FROM click JOIN newsletter_email_links link ON link.id = click.newsletter_link_id`,
    [id],
  );
}

export function recordCampaignAttributionClick(id: string): Promise<{ reference: string } | null> {
  return queryOne(
    `INSERT INTO email_attribution_clicks (campaign_link_id)
     SELECT id FROM outreach_email_links WHERE id = $1
     RETURNING id AS reference`,
    [id],
  );
}

export async function recordEmailConversion(input: {
  kind: 'form' | 'booking';
  conversionId: string;
  requestId: string;
  reference?: string;
  email?: string;
}): Promise<void> {
  await pool.query(
    `WITH eligible AS (
       SELECT click.id
       FROM email_attribution_clicks click
       LEFT JOIN outreach_email_links campaign_link ON campaign_link.id = click.campaign_link_id
       LEFT JOIN outreach_logs log ON log.id = campaign_link.outreach_log_id
       LEFT JOIN leads lead ON lead.id = log.lead_id AND lead.deleted_at IS NULL
       LEFT JOIN newsletter_email_links newsletter_link ON newsletter_link.id = click.newsletter_link_id
       LEFT JOIN newsletter_subscribers subscriber ON subscriber.id = newsletter_link.subscriber_id
       WHERE $4::uuid IS NOT NULL AND $5::text IS NOT NULL
         AND click.clicked_at >= now() - interval '30 days'
         AND ((log.campaign_id IS NOT NULL AND lower(lead.email) = lower($5))
           OR lower(subscriber.email) = lower($5))
     )
     INSERT INTO email_attribution_conversions (kind, conversion_id, request_id, click_id)
     VALUES ($1, $2, $3, CASE WHEN EXISTS (SELECT 1 FROM eligible WHERE id = $4::uuid)
        THEN (SELECT click.id FROM email_attribution_clicks click JOIN eligible ON eligible.id = click.id
              ORDER BY click.clicked_at DESC, click.id DESC LIMIT 1) ELSE NULL END)
     ON CONFLICT DO NOTHING`,
    [
      input.kind,
      input.conversionId,
      input.requestId,
      input.reference ?? null,
      input.email?.trim() ?? null,
    ],
  );
}

interface AttributionRow {
  label: string;
  position: number;
  step_number: number | null;
  source: string | null;
  medium: string | null;
  campaign: string | null;
  content: string | null;
  clicks: number;
  recipients: number;
  forms: number;
  bookings: number;
}

export async function getEmailAttributionReport(
  source: 'campaign' | 'newsletter',
  id: string,
  filters: {
    from?: string;
    to?: string;
    source?: string;
    medium?: string;
    campaign?: string;
    content?: string;
  },
): Promise<{ totals: AttributionRow; links: AttributionRow[]; hasMore: boolean }> {
  const result = await pool.query<AttributionRow & { is_total: boolean }>(
    `WITH activity AS (
       SELECT click.id, link.label, link.position, log.step_number, log.lead_id AS recipient, link.destination
       FROM outreach_logs log
       JOIN outreach_email_links link ON link.outreach_log_id = log.id
       JOIN email_attribution_clicks click ON click.campaign_link_id = link.id
       JOIN campaigns campaign ON campaign.id = log.campaign_id AND campaign.deleted_at IS NULL
       WHERE $1 = 'campaign' AND log.campaign_id = $2
         AND ($3::date IS NULL OR click.clicked_at >= ($3::date::timestamp AT TIME ZONE 'UTC'))
         AND ($4::date IS NULL OR click.clicked_at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC'))
       UNION ALL
       SELECT click.id, link.label, link.position, NULL, link.subscriber_id, link.destination
       FROM newsletter_email_links link
       JOIN email_attribution_clicks click ON click.newsletter_link_id = link.id
       WHERE $1 = 'newsletter' AND link.broadcast_id = $2
         AND ($3::date IS NULL OR click.clicked_at >= ($3::date::timestamp AT TIME ZONE 'UTC'))
         AND ($4::date IS NULL OR click.clicked_at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC'))
     ), tags AS (
       SELECT activity.*,
              substring(destination from '[?&]utm_source=([^&#]*)') AS source,
              substring(destination from '[?&]utm_medium=([^&#]*)') AS medium,
              substring(destination from '[?&]utm_campaign=([^&#]*)') AS campaign,
              substring(destination from '[?&]utm_content=([^&#]*)') AS content
       FROM activity
     )
     SELECT label, position, step_number, source, medium, campaign, content,
            GROUPING(label) = 1 AS is_total,
            COUNT(DISTINCT tags.id)::int AS clicks, COUNT(DISTINCT recipient)::int AS recipients,
            COUNT(conversion.conversion_id) FILTER (WHERE conversion.kind = 'form')::int AS forms,
            COUNT(conversion.conversion_id) FILTER (WHERE conversion.kind = 'booking')::int AS bookings
     FROM tags
     LEFT JOIN email_attribution_conversions conversion ON conversion.click_id = tags.id
     WHERE ($5::text IS NULL OR source = $5) AND ($6::text IS NULL OR medium = $6)
       AND ($7::text IS NULL OR campaign = $7) AND ($8::text IS NULL OR content = $8)
     GROUP BY GROUPING SETS ((), (label, position, step_number, source, medium, campaign, content))
     ORDER BY is_total DESC, clicks DESC, label, position
     LIMIT 102`,
    [
      source,
      id,
      filters.from ?? null,
      filters.to ?? null,
      filters.source ?? null,
      filters.medium ?? null,
      filters.campaign ?? null,
      filters.content ?? null,
    ],
  );
  const [totals, ...links] = result.rows;
  return { totals, links: links.slice(0, 100), hasMore: links.length > 100 };
}
