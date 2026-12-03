import { synchronizeGmailMetrics } from '../modules/integrations/smtp/gmail-metrics.service';
import { logger } from '../shared/utils/logger';

export function startGmailMetricsScheduler(): NodeJS.Timeout {
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    void synchronizeGmailMetrics()
      .catch(() => logger.warn('Gmail campaign metrics sync failed'))
      .finally(() => {
        running = false;
      });
  };
  tick();
  return setInterval(tick, 60_000).unref();
}
