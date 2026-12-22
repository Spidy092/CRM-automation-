import { AppError } from '../../shared/middleware/errorHandler';
import { logger } from '../../shared/utils/logger';
import { findCampaignById } from '../campaigns/campaigns.repository';
import { findLeadById } from '../leads/leads.repository';
import { findTemplateById } from '../templates/templates.repository';
import { sendQuickMessage } from './outreach.service';
import {
  claimOpenFollowUp,
  finishOpenFollowUp,
  getOpenFollowUp,
  hasCampaignReply,
  saveOpenFollowUp,
} from './open-follow-up.repository';
import type { OpenFollowUpInput } from './open-follow-up.schema';

export async function validateFollowUp(id: string, input: OpenFollowUpInput): Promise<void> {
  const campaign = await findCampaignById(id);
  if (!campaign) throw new AppError('Campaign not found', 404);
  if (!campaign.launched_at || campaign.status === 'archived') {
    throw new AppError('Follow-ups require a launched campaign', 409);
  }
  const template = await findTemplateById(input.templateId);
  if (template?.approval_status !== 'approved' || template.channel !== input.channel) {
    throw new AppError('Select an approved template for this channel', 400);
  }
}

export async function createOpenFollowUp(
  id: string,
  input: OpenFollowUpInput,
  actorId: string,
): Promise<void> {
  await validateFollowUp(id, input);
  if (!(await saveOpenFollowUp(id, input, actorId))) {
    throw new AppError('This campaign already has an open follow-up', 409);
  }
}

export async function dispatchOpenFollowUps(): Promise<void> {
  for (let count = 0; count < 25; count++) {
    const delivery = await claimOpenFollowUp();
    if (!delivery) return;

    // Once claimed, an interrupted or ambiguous provider call requires review.
    // Automatically replaying it could send a second message.
    try {
      const rule = await getOpenFollowUp(delivery.campaign_id);
      const sent = rule && (await sendEligibleFollowUp(delivery, rule));
      await finishOpenFollowUp(delivery, sent ? 'sent' : 'skipped');
    } catch {
      await finishOpenFollowUp(delivery, 'needs_review');
      logger.warn('Campaign open follow-up delivery needs review', {
        campaignId: delivery.campaign_id,
      });
    }
  }
}

export async function sendEligibleFollowUp(
  delivery: { campaign_id: string; lead_id: string },
  rule: { channel: 'email' | 'sms'; template_id: string; created_by: string },
): Promise<boolean> {
  const lead = await findLeadById(delivery.lead_id);
  if (
    !lead ||
    lead.status !== 'active' ||
    (await hasCampaignReply(delivery)) ||
    (rule.channel === 'sms' && (lead.custom_fields.sms_consent !== true || !lead.phone)) ||
    (rule.channel === 'email' && !lead.email)
  ) {
    return false;
  }

  await sendQuickMessage(
    lead.id,
    { channel: rule.channel, templateId: rule.template_id },
    {
      id: rule.created_by,
      role: 'system',
    },
    delivery.campaign_id,
  );
  return true;
}
