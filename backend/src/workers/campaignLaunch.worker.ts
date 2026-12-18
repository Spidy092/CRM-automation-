import { UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';
import { isWorkflowVersionPublishedForLaunch } from '../modules/workflows/workflow.service';
import { moveToDLQ } from '../lib/dlq';
import { runScheduledLaunch } from '../modules/campaigns/campaigns.launchSchedule.service';
import { logger } from '../shared/utils/logger';
import { incJobsFailed, incJobsProcessed, observeJobDuration } from '../shared/utils/metrics';
import { CAMPAIGN_LAUNCH_QUEUE, getBullConnection, type CampaignLaunchJobData } from './queue';

export function startCampaignLaunchWorker(): Worker<CampaignLaunchJobData> {
  const worker = new Worker<CampaignLaunchJobData>(
    CAMPAIGN_LAUNCH_QUEUE,
    async (job): Promise<void> => {
      const start = Date.now();
      const metrics = { name: job.name, queue: CAMPAIGN_LAUNCH_QUEUE };
      const context = { jobId: job.id, jobName: job.name };
      logger.info('Scheduled campaign launch started', context);
      try {
        const { workflowVersionId } = job.data;
        if (workflowVersionId && !(await isWorkflowVersionPublishedForLaunch(workflowVersionId))) {
          throw new UnrecoverableError('The workflow was paused or unpublished at launch time.');
        }
        await runScheduledLaunch(job.data);
        incJobsProcessed({ ...metrics, status: 'success' });
        logger.info('Scheduled campaign launch completed', context);
      } catch (error) {
        incJobsFailed(metrics);
        throw error;
      } finally {
        observeJobDuration(metrics, (Date.now() - start) / 1000);
      }
    },
    { connection: getBullConnection() as unknown as ConnectionOptions },
  );

  worker.on('failed', (job, error) => {
    logger.error('Scheduled campaign launch failed', {
      jobId: job?.id,
      jobName: job?.name,
      error: error.message,
    });
    if (
      job &&
      (error.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1))
    ) {
      void moveToDLQ(CAMPAIGN_LAUNCH_QUEUE, {
        id: job.id,
        name: job.name,
        data: job.data,
        failedReason: error.message,
        attemptsMade: job.attemptsMade,
      });
    }
  });

  return worker;
}
