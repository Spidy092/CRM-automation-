import { setTimeout as delay } from 'node:timers/promises';
import { logger } from '../shared/utils/logger';
import { redis } from '../shared/utils/redis';
import {
  OUTREACH_DISPATCH,
  OUTREACH_FOLLOW_UP,
  outreachQueue,
  type OutreachDispatchJob,
  type OutreachFollowUpJob,
} from './queue';

interface QueuedOutreach {
  count: number;
  nextDelayedAt: string | null;
}

type QueueSummary = Map<string, QueuedOutreach>;

const MAX_PENDING_JOBS = 2000;
let pendingRead: Promise<QueueSummary | null> | undefined;

async function readPendingOutreach(): Promise<QueueSummary | null> {
  const jobIds = await outreachQueue.getRanges(
    ['waiting', 'delayed', 'prioritized', 'paused'],
    0,
    MAX_PENDING_JOBS,
  );
  // A partial snapshot could give a false zero for an individual campaign.
  if (jobIds.length > MAX_PENDING_JOBS) return null;
  if (!jobIds.length) return new Map();

  const pipeline = redis.pipeline();
  for (const jobId of jobIds) {
    pipeline.hmget(outreachQueue.toKey(jobId), 'name', 'data');
    pipeline.zscore(outreachQueue.toKey('delayed'), jobId);
  }
  const rows = await pipeline.exec();
  if (!rows || rows.some(([error]) => error)) return null;

  const summary: QueueSummary = new Map();
  const counted = new Set<string>();
  for (let index = 0; index < rows.length; index += 2) {
    const [name, payload] = rows[index][1] as [string | null, string | null];
    if (!payload || (name !== OUTREACH_DISPATCH && name !== OUTREACH_FOLLOW_UP)) continue;
    const job = JSON.parse(payload) as OutreachDispatchJob | OutreachFollowUpJob;
    const step = 'nextStepNumber' in job ? job.nextStepNumber : job.stepNumber;
    if (!job.campaignId || !job.leadId || !Number.isInteger(step)) continue;

    const campaign = summary.get(job.campaignId) ?? { count: 0, nextDelayedAt: null };
    const key = [job.campaignId, job.leadId, step].join(':');
    if (!counted.has(key)) {
      campaign.count += 1;
      counted.add(key);
    }
    const score = rows[index + 1][1] as string | null;
    if (score !== null) {
      // BullMQ encodes a millisecond timestamp and a 12-bit tie breaker in the score.
      const dueAt = new Date(Math.floor(Number(score) / 4096)).toISOString();
      if (campaign.nextDelayedAt === null || dueAt < campaign.nextDelayedAt) {
        campaign.nextDelayedAt = dueAt;
      }
    }
    summary.set(job.campaignId, campaign);
  }
  return summary;
}

export async function getQueuedOutreachSummary(): Promise<QueueSummary | null> {
  pendingRead ??= readPendingOutreach()
    .catch(() => {
      logger.warn('Unable to read pending outreach queue summary');
      return null;
    })
    .finally(() => {
      pendingRead = undefined;
    });

  const timeout = new AbortController();
  try {
    return await Promise.race([
      pendingRead,
      delay(2000, null, { signal: timeout.signal, ref: false }),
    ]);
  } finally {
    timeout.abort();
  }
}
