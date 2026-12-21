import { AppError } from '../../shared/middleware/errorHandler';
import { logger } from '../../shared/utils/logger';
import {
  claimClickFollowUp,
  findCampaignFollowUpLink,
  finishClickFollowUp,
  hasClickFollowUp,
  saveClickFollowUp,
} from './click-follow-up.repository';
import type { OpenFollowUpInput } from './open-follow-up.schema';
import { sendEligibleFollowUp, validateFollowUp } from './open-follow-up.service';

export async function getClickFollowUp(campaignId: string, linkId: string): Promise<boolean> {
  const link = await findCampaignFollowUpLink(campaignId, linkId);
  if (!link) throw new AppError('Tracked campaign link not found', 404);
  return hasClickFollowUp(campaignId, link);
}

export async function createClickFollowUp(
  campaignId: string,
  linkId: string,
  input: OpenFollowUpInput,
  actorId: string,
): Promise<void> {
  await validateFollowUp(campaignId, input);
  const link = await findCampaignFollowUpLink(campaignId, linkId);
  if (!link) throw new AppError('Tracked campaign link not found', 404);
  if (!(await saveClickFollowUp(campaignId, link, input, actorId))) {
    throw new AppError('This link already has a follow-up', 409);
  }
}

export async function dispatchClickFollowUps(): Promise<void> {
  for (let count = 0; count < 25; count++) {
    const delivery = await claimClickFollowUp();
    if (!delivery) return;
    try {
      const sent = await sendEligibleFollowUp(delivery, delivery);
      await finishClickFollowUp(delivery, sent ? 'sent' : 'skipped');
    } catch {
      await finishClickFollowUp(delivery, 'needs_review');
      logger.warn('Campaign click follow-up delivery needs review', {
        campaignId: delivery.campaign_id,
      });
    }
  }
}
