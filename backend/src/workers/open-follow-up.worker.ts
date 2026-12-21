import { logger } from '../shared/utils/logger';
import { dispatchOpenFollowUps } from '../modules/outreach/open-follow-up.service';

export function startOpenFollowUpWorker(): void {
  const poll = async (): Promise<void> => {
    try {
      await dispatchOpenFollowUps();
    } catch {
      logger.error('Campaign open follow-up sweep failed');
    } finally {
      setTimeout(() => void poll(), 60_000).unref();
    }
  };
  void poll();
}
