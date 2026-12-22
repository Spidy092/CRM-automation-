import { pool, queryOne } from '../../shared/utils/db';
import type { z } from 'zod';
import type {
  inactivityParams,
  inactivityPreviewQuery,
  inactivityRuleInput,
} from './inactivity-follow-up.schema';

export type InactivityTrigger = z.infer<typeof inactivityParams>['trigger'];

// Both the preview and worker supply a rules relation with the same columns.
// Use the latest sent sequence email per lead so an older send cannot start the wait.
const eligibleLeads = `
  SELECT rule.campaign_id, rule.trigger, latest.lead_id, latest.sent_at
  FROM rules rule
  JOIN campaigns campaign ON campaign.id = rule.campaign_id
    AND campaign.status IN ('active', 'completed') AND campaign.deleted_at IS NULL
  CROSS JOIN LATERAL (
    SELECT DISTINCT ON (log.lead_id) log.lead_id, log.sent_at, log.opened_at, log.clicked_at, log.status
    FROM outreach_logs log
    WHERE log.campaign_id = rule.campaign_id AND log.channel = 'email'
      AND log.sent_at IS NOT NULL AND log.step_number IS NOT NULL
      AND log.status <> 'failed'
      AND (rule.only_lead_id IS NULL OR log.lead_id = rule.only_lead_id)
    ORDER BY log.lead_id, log.sent_at DESC, log.id DESC
  ) latest
  JOIN leads lead ON lead.id = latest.lead_id
    AND lead.status = 'active' AND lead.deleted_at IS NULL
  WHERE latest.sent_at + rule.delay_hours * interval '1 hour' <= now()
    AND (rule.include_past OR latest.sent_at >= rule.created_at)
    AND (rule.trigger = 'no-reply' OR (latest.opened_at IS NULL AND latest.clicked_at IS NULL
      AND latest.status NOT IN ('opened', 'clicked', 'replied')))
    AND NOT EXISTS (
      SELECT 1 FROM outreach_logs replied
      WHERE replied.campaign_id = rule.campaign_id AND replied.lead_id = lead.id
        AND (replied.replied_at IS NOT NULL OR replied.status = 'replied')
    )
    AND (
      (rule.channel = 'email' AND NULLIF(btrim(lead.email), '') IS NOT NULL)
      OR (rule.channel = 'sms' AND NULLIF(btrim(lead.phone), '') IS NOT NULL
        AND lead.custom_fields->'sms_consent' = 'true'::jsonb)
    )`;

export async function countInactivityFollowUpLeads(
  campaignId: string,
  trigger: InactivityTrigger,
  input: z.infer<typeof inactivityPreviewQuery>,
): Promise<number> {
  const result = await queryOne<{ count: number }>(
    `WITH rules AS (
       SELECT $1::uuid AS campaign_id, $2::text AS trigger, $3::int AS delay_hours,
          $4::text AS channel, $5::boolean AS include_past, now() AS created_at, NULL::uuid AS only_lead_id
     )
     SELECT count(*)::int AS count FROM (${eligibleLeads}) eligible`,
    [campaignId, trigger, input.delayHours, input.channel, input.includePast],
  );
  return result?.count ?? 0;
}

export interface InactivityDelivery {
  campaign_id: string;
  lead_id: string;
  trigger: InactivityTrigger;
  channel: 'email' | 'sms';
  template_id: string;
  created_by: string;
}

export async function hasInactivityFollowUp(
  campaignId: string,
  trigger: InactivityTrigger,
): Promise<boolean> {
  return Boolean(
    await queryOne(
      'SELECT 1 FROM campaign_inactivity_follow_ups WHERE campaign_id = $1 AND trigger = $2',
      [campaignId, trigger],
    ),
  );
}

export async function saveInactivityFollowUp(
  campaignId: string,
  trigger: InactivityTrigger,
  input: z.infer<typeof inactivityRuleInput>,
  actorId: string,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO campaign_inactivity_follow_ups
       (campaign_id, trigger, channel, template_id, delay_hours, include_past, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (campaign_id, trigger) DO NOTHING`,
    [
      campaignId,
      trigger,
      input.channel,
      input.templateId,
      input.delayHours,
      input.includePast,
      actorId,
    ],
  );
  return result.rowCount === 1;
}

export function claimInactivityFollowUp(): Promise<InactivityDelivery | null> {
  return queryOne<InactivityDelivery>(
    `WITH rules AS (
       SELECT rule.*, NULL::uuid AS only_lead_id FROM campaign_inactivity_follow_ups rule
     ), eligible AS (${eligibleLeads}), candidate AS (
       SELECT campaign_id, trigger, lead_id FROM eligible
       WHERE NOT EXISTS (
         SELECT 1 FROM campaign_inactivity_follow_up_deliveries delivery
         WHERE delivery.campaign_id = eligible.campaign_id AND delivery.trigger = eligible.trigger
           AND delivery.lead_id = eligible.lead_id
       )
       ORDER BY sent_at, campaign_id, trigger, lead_id
       LIMIT 1
     ), claim AS (
       INSERT INTO campaign_inactivity_follow_up_deliveries (campaign_id, trigger, lead_id, state)
       SELECT campaign_id, trigger, lead_id, 'claimed' FROM candidate
       ON CONFLICT (campaign_id, trigger, lead_id) DO NOTHING
       RETURNING campaign_id, trigger, lead_id
     )
     SELECT claim.*, rules.channel, rules.template_id, rules.created_by
     FROM claim JOIN rules USING (campaign_id, trigger)`,
    [],
  );
}

export async function recheckInactivityFollowUp(delivery: InactivityDelivery): Promise<boolean> {
  const result = await queryOne(
    `WITH rules AS (
       SELECT rule.*, $3::uuid AS only_lead_id
       FROM campaign_inactivity_follow_ups rule WHERE campaign_id = $1 AND trigger = $2
     )
     SELECT 1 FROM (${eligibleLeads}) eligible`,
    [delivery.campaign_id, delivery.trigger, delivery.lead_id],
  );
  return Boolean(result);
}

export async function releaseInactivityFollowUp(delivery: InactivityDelivery): Promise<void> {
  await pool.query(
    `DELETE FROM campaign_inactivity_follow_up_deliveries
     WHERE campaign_id = $1 AND trigger = $2 AND lead_id = $3 AND state = 'claimed'`,
    [delivery.campaign_id, delivery.trigger, delivery.lead_id],
  );
}

export async function finishInactivityFollowUp(
  delivery: InactivityDelivery,
  state: 'sent' | 'skipped' | 'needs_review',
): Promise<void> {
  await pool.query(
    `UPDATE campaign_inactivity_follow_up_deliveries SET state = $4
     WHERE campaign_id = $1 AND trigger = $2 AND lead_id = $3 AND state = 'claimed'`,
    [delivery.campaign_id, delivery.trigger, delivery.lead_id, state],
  );
}
