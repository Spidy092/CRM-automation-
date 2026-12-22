import { pool, queryOne } from '../../shared/utils/db';
import type { OpenFollowUpInput } from './open-follow-up.schema';

type Link = { template_id: string; position: number; label: string };
export type ClickDelivery = {
  rule_id: string;
  campaign_id: string;
  lead_id: string;
  template_id: string;
  created_by: string;
  channel: 'email' | 'sms';
};

export function findCampaignFollowUpLink(campaignId: string, linkId: string): Promise<Link | null> {
  return queryOne<Link>(
    `SELECT log.template_id, link.position, link.label
     FROM outreach_email_links link
     JOIN outreach_logs log ON log.id = link.outreach_log_id
     JOIN campaigns campaign ON campaign.id = log.campaign_id AND campaign.deleted_at IS NULL
     WHERE log.campaign_id = $1 AND link.id = $2 AND log.template_id IS NOT NULL`,
    [campaignId, linkId],
  );
}

export async function hasClickFollowUp(campaignId: string, link: Link): Promise<boolean> {
  return Boolean(
    await queryOne(
      `SELECT 1 FROM campaign_click_follow_ups
     WHERE campaign_id = $1 AND source_template_id = $2 AND link_position = $3 AND link_label = $4`,
      [campaignId, link.template_id, link.position, link.label],
    ),
  );
}

export async function saveClickFollowUp(
  campaignId: string,
  link: Link,
  input: OpenFollowUpInput,
  actorId: string,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO campaign_click_follow_ups
       (campaign_id, source_template_id, link_position, link_label, channel, template_id, delay_hours, include_past, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (campaign_id, source_template_id, link_position, link_label) DO NOTHING`,
    [
      campaignId,
      link.template_id,
      link.position,
      link.label,
      input.channel,
      input.templateId,
      input.delayHours,
      input.includePast,
      actorId,
    ],
  );
  return result.rowCount === 1;
}

export async function claimClickFollowUp(): Promise<ClickDelivery | undefined> {
  const result = await pool.query<ClickDelivery>(
    `WITH candidate AS (
       SELECT rule.id AS rule_id, log.lead_id
       FROM campaign_click_follow_ups rule
       JOIN campaigns campaign ON campaign.id = rule.campaign_id
       JOIN outreach_logs log ON log.campaign_id = rule.campaign_id AND log.template_id = rule.source_template_id
       JOIN outreach_email_links link ON link.outreach_log_id = log.id
         AND link.position = rule.link_position AND link.label = rule.link_label
       CROSS JOIN LATERAL (
         SELECT CASE WHEN rule.include_past THEN link.first_clicked_at ELSE (
           SELECT MIN(event.clicked_at) FROM outreach_email_link_click_events event
           WHERE event.link_id = link.id AND event.clicked_at >= rule.created_at
         ) END AS qualified_at
       ) click
       WHERE campaign.status IN ('active', 'completed') AND campaign.deleted_at IS NULL
         AND link.first_clicked_at IS NOT NULL AND click.qualified_at IS NOT NULL
         AND GREATEST(click.qualified_at, rule.created_at) + rule.delay_hours * interval '1 hour' <= now()
         AND NOT EXISTS (
           SELECT 1 FROM campaign_click_follow_up_deliveries delivery
           WHERE delivery.rule_id = rule.id AND delivery.lead_id = log.lead_id
         )
       ORDER BY click.qualified_at, rule.id, log.lead_id
       LIMIT 1
     ), claim AS (
       INSERT INTO campaign_click_follow_up_deliveries (rule_id, lead_id, state)
       SELECT rule_id, lead_id, 'claimed' FROM candidate
       ON CONFLICT (rule_id, lead_id) DO NOTHING
       RETURNING rule_id, lead_id
     )
     SELECT claim.*, rule.campaign_id, rule.template_id, rule.channel, rule.created_by
     FROM claim JOIN campaign_click_follow_ups rule ON rule.id = claim.rule_id`,
  );
  return result.rows[0];
}

export async function finishClickFollowUp(
  delivery: ClickDelivery,
  state: 'sent' | 'skipped' | 'needs_review',
): Promise<void> {
  await pool.query(
    'UPDATE campaign_click_follow_up_deliveries SET state = $3 WHERE rule_id = $1 AND lead_id = $2',
    [delivery.rule_id, delivery.lead_id, state],
  );
}
