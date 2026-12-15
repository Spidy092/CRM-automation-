/**
 * Exercise BullMQ with an isolated Redis on 127.0.0.1:6380.
 * Stub the worker's campaign service boundary so no campaign can send messages.
 */
import { randomUUID } from 'node:crypto';
import { QueueEvents, UnrecoverableError } from 'bullmq';
import type { CampaignLaunchJobData } from './queue';

process.env.REDIS_URL = 'redis://127.0.0.1:6380';

jest.mock('../modules/campaigns/campaigns.launchSchedule.service', () => ({
  runScheduledLaunch: jest.fn(),
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const { runScheduledLaunch } =
  require('../modules/campaigns/campaigns.launchSchedule.service') as typeof import('../modules/campaigns/campaigns.launchSchedule.service');
const { campaignLaunchQueue, CAMPAIGN_LAUNCH_QUEUE, CAMPAIGN_LAUNCH_JOB } =
  require('./queue') as typeof import('./queue');
const { startCampaignLaunchWorker } =
  require('./campaignLaunch.worker') as typeof import('./campaignLaunch.worker');
/* eslint-enable @typescript-eslint/no-require-imports */

const run = jest.mocked(runScheduledLaunch);
let worker: ReturnType<typeof startCampaignLaunchWorker>;
let events: QueueEvents;

beforeAll(async () => {
  events = new QueueEvents(CAMPAIGN_LAUNCH_QUEUE, {
    connection: { host: '127.0.0.1', port: 6380, maxRetriesPerRequest: null },
  });
  await events.waitUntilReady();
  worker = startCampaignLaunchWorker();
  await worker.waitUntilReady();
});

afterAll(async () => {
  await worker?.close();
  await events?.close();
});

function payload(launchTime: number): CampaignLaunchJobData {
  return {
    campaignId: randomUUID(),
    requestedBy: randomUUID(),
    launchAt: new Date(launchTime).toISOString(),
  };
}

it('persists a delayed job and runs it once after the due time', async () => {
  const launchTime = Date.now() + 1_500;
  const data = payload(launchTime);
  const executions: number[] = [];
  run.mockImplementationOnce(async () => {
    executions.push(Date.now());
  });
  const job = await campaignLaunchQueue.add(CAMPAIGN_LAUNCH_JOB, data, {
    jobId: data.campaignId,
    delay: launchTime - Date.now(),
  });
  expect(await job.getState()).toBe('delayed');
  await job.waitUntilFinished(events, 8_000);
  expect(await job.getState()).toBe('completed');
  expect(executions).toHaveLength(1);
  expect(executions[0]).toBeGreaterThanOrEqual(launchTime - 10);
  expect(run).toHaveBeenCalledWith(data);
});

it('records an unrecoverable launch failure without retrying', async () => {
  const data = payload(Date.now());
  run.mockRejectedValueOnce(new UnrecoverableError('Campaign is not ready'));
  const job = await campaignLaunchQueue.add(CAMPAIGN_LAUNCH_JOB, data, { jobId: data.campaignId });
  await expect(job.waitUntilFinished(events, 8_000)).rejects.toThrow('Campaign is not ready');
  expect(await job.getState()).toBe('failed');
  const saved = await campaignLaunchQueue.getJob(data.campaignId);
  expect(saved?.attemptsMade).toBe(1);
});
