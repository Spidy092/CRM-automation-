import { pool, queryOne } from '../../shared/utils/db';
import type { TrackedEmailLink } from './email-link-tracking';

export async function saveTrackedEmailLinks(
  logId: string,
  links: TrackedEmailLink[],
): Promise<void> {
  if (!links.length) return;
  await pool.query(
    `INSERT INTO outreach_email_links (id, outreach_log_id, position, label, destination)
     SELECT link.id, $1, link.position, link.label, link.destination
     FROM jsonb_to_recordset($2::jsonb) AS link(id uuid, position integer, label text, destination text)`,
    [logId, JSON.stringify(links)],
  );
}

export async function recordTrackedEmailClick(id: string): Promise<string | null> {
  const result = await queryOne<{ destination: string }>(
    `WITH clicked_link AS (
       UPDATE outreach_email_links
       SET first_clicked_at = COALESCE(first_clicked_at, NOW()),
           last_clicked_at = GREATEST(last_clicked_at, NOW()),
           click_count = click_count + 1
       WHERE id = $1
       RETURNING id, outreach_log_id, destination
     ), event AS (
       INSERT INTO outreach_email_link_click_events (link_id)
       SELECT id FROM clicked_link
     )
     UPDATE outreach_logs log
     SET clicked_at = COALESCE(log.clicked_at, NOW()),
         status = CASE WHEN log.status IN ('queued', 'sent', 'delivered', 'opened') THEN 'clicked' ELSE log.status END,
         updated_at = NOW()
     FROM clicked_link
     WHERE log.id = clicked_link.outreach_log_id
     RETURNING clicked_link.destination`,
    [id],
  );
  return result?.destination ?? null;
}

interface CampaignLinkClick {
  id: string;
  label: string;
  position: number;
  lead_id: string;
  lead_name: string;
  first_clicked_at: string;
  last_clicked_at: string;
  click_count: number;
}

export async function listCampaignLinkClicks(
  campaignId: string,
  offset: number,
  limit: number,
): Promise<CampaignLinkClick[]> {
  const result = await pool.query<CampaignLinkClick>(
    `SELECT link.id, link.label, link.position, log.lead_id,
            COALESCE(NULLIF(lead.business_name, ''), NULLIF(lead.contact_name, ''), 'Lead') AS lead_name,
            link.first_clicked_at, link.last_clicked_at, link.click_count
     FROM outreach_email_links link
     JOIN outreach_logs log ON log.id = link.outreach_log_id
     JOIN leads lead ON lead.id = log.lead_id AND lead.deleted_at IS NULL
     JOIN campaigns campaign ON campaign.id = log.campaign_id AND campaign.deleted_at IS NULL
     WHERE log.campaign_id = $1 AND link.first_clicked_at IS NOT NULL
     ORDER BY link.last_clicked_at DESC, link.id DESC
     OFFSET $2 LIMIT $3`,
    [campaignId, offset, limit],
  );
  return result.rows;
}

export async function listCampaignTrackedLinks(campaignId: string): Promise<
  {
    id: string;
    label: string;
    position: number;
    template_name: string;
  }[]
> {
  const result = await pool.query<{
    id: string;
    label: string;
    position: number;
    template_name: string;
  }>(
    `SELECT DISTINCT ON (template.name, template.id, link.position, link.label)
        link.id, link.label, link.position, template.name AS template_name
     FROM outreach_logs log
     JOIN outreach_email_links link ON link.outreach_log_id = log.id
     JOIN templates template ON template.id = log.template_id
     JOIN campaigns campaign ON campaign.id = log.campaign_id AND campaign.deleted_at IS NULL
     WHERE log.campaign_id = $1
     ORDER BY template.name, template.id, link.position, link.label, link.id`,
    [campaignId],
  );
  return result.rows;
}
