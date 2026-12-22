import { dispatchInactivityFollowUps } from '../modules/outreach/inactivity-follow-up.service';
import { dispatchClickFollowUps } from '../modules/outreach/click-follow-up.service';
import { logger } from '../shared/utils/logger';
import { dispatchOpenFollowUps } from '../modules/outreach/open-follow-up.service';

export function startOpenFollowUpWorker(): void {
  const poll = async (): Promise<void> => {
    try {
      await dispatchOpenFollowUps();
      await dispatchClickFollowUps();
      await dispatchInactivityFollowUps();
    } catch {
      logger.error('Campaign follow-up sweep failed');
    } finally {
      setTimeout(() => void poll(), 60_000).unref();
    }
  };
  void poll();
}
