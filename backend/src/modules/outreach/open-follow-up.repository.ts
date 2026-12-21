import { pool, queryOne } from '../../shared/utils/db';
import type { OpenFollowUpInput } from './open-follow-up.schema';

type Rule = { channel: 'email' | 'sms'; template_id: string; created_by: string };
type Delivery = { campaign_id: string; lead_id: string };

export async function saveOpenFollowUp(
  id: string,
  input: OpenFollowUpInput,
  actorId: string,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO campaign_open_follow_ups
      (campaign_id, channel, template_id, delay_hours, include_past, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (campaign_id) DO NOTHING`,
    [id, input.channel, input.templateId, input.delayHours, input.includePast, actorId],
  );
  return result.rowCount === 1;
}

export function getOpenFollowUp(id: string): Promise<Rule | null> {
  return queryOne<Rule>(
    'SELECT channel, template_id, created_by FROM campaign_open_follow_ups WHERE campaign_id = $1',
    [id],
  );
}

export async function claimOpenFollowUp(): Promise<Delivery | undefined> {
  const result = await pool.query<Delivery>(
    `INSERT INTO campaign_open_follow_up_deliveries (campaign_id, lead_id, state)
     SELECT rule.campaign_id, log.lead_id, 'claimed'
     FROM campaign_open_follow_ups rule
     JOIN campaigns campaign ON campaign.id = rule.campaign_id
     JOIN outreach_logs log ON log.campaign_id = rule.campaign_id
     WHERE campaign.status IN ('active', 'completed') AND campaign.deleted_at IS NULL
       AND log.channel = 'email' AND log.opened_at IS NOT NULL
       AND (rule.include_past OR log.opened_at >= rule.created_at)
       AND GREATEST(log.opened_at, rule.created_at) + rule.delay_hours * interval '1 hour' <= now()
       AND NOT EXISTS (
         SELECT 1 FROM campaign_open_follow_up_deliveries delivery
         WHERE delivery.campaign_id = rule.campaign_id AND delivery.lead_id = log.lead_id
       )
     ORDER BY log.opened_at, log.id
     LIMIT 1
     ON CONFLICT (campaign_id, lead_id) DO NOTHING
     RETURNING campaign_id, lead_id`,
  );
  return result.rows[0];
}

export async function hasCampaignReply(delivery: Delivery): Promise<boolean> {
  return Boolean(
    await queryOne(
      'SELECT 1 FROM outreach_logs WHERE campaign_id = $1 AND lead_id = $2 AND replied_at IS NOT NULL LIMIT 1',
      [delivery.campaign_id, delivery.lead_id],
    ),
  );
}

export async function finishOpenFollowUp(
  delivery: Delivery,
  state: 'sent' | 'skipped' | 'needs_review',
): Promise<void> {
  await pool.query(
    'UPDATE campaign_open_follow_up_deliveries SET state = $3 WHERE campaign_id = $1 AND lead_id = $2',
    [delivery.campaign_id, delivery.lead_id, state],
  );
}
