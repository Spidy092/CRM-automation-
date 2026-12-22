import { AppError } from '../../shared/middleware/errorHandler';
import { logger } from '../../shared/utils/logger';
import {
  claimInactivityFollowUp,
  finishInactivityFollowUp,
  recheckInactivityFollowUp,
  releaseInactivityFollowUp,
  saveInactivityFollowUp,
  type InactivityTrigger,
} from './inactivity-follow-up.repository';
import { sendEligibleFollowUp, validateFollowUp } from './open-follow-up.service';
import type { OpenFollowUpInput } from './open-follow-up.schema';

export async function activateInactivityFollowUp(
  campaignId: string,
  trigger: InactivityTrigger,
  input: OpenFollowUpInput,
  actorId: string,
): Promise<void> {
  await validateFollowUp(campaignId, input);
  if (!(await saveInactivityFollowUp(campaignId, trigger, input, actorId))) {
    throw new AppError('This follow-up is already active for the campaign', 409);
  }
}

export async function dispatchInactivityFollowUps(): Promise<void> {
  for (let count = 0; count < 25; count++) {
    const delivery = await claimInactivityFollowUp();
    if (!delivery) return;
    try {
      if (!(await recheckInactivityFollowUp(delivery))) {
        await releaseInactivityFollowUp(delivery);
        continue;
      }
      const sent = await sendEligibleFollowUp(delivery, delivery);
      await finishInactivityFollowUp(delivery, sent ? 'sent' : 'skipped');
    } catch {
      await finishInactivityFollowUp(delivery, 'needs_review');
      logger.warn('Campaign inactivity follow-up delivery needs review', {
        campaignId: delivery.campaign_id,
        trigger: delivery.trigger,
      });
    }
  }
}
