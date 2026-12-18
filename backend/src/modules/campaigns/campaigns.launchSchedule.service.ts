import { UnrecoverableError, type Job } from 'bullmq';
import { AppError } from '../../shared/middleware/errorHandler';
import {
  CAMPAIGN_LAUNCH_JOB,
  campaignLaunchQueue,
  type CampaignLaunchJobData,
} from '../../workers/queue';
import { getActiveUserRole } from '../users/users.service';
import { findCampaignById } from './campaigns.repository';
import { launchCampaignById } from './campaigns.service';

const MAX_LAUNCH_LATENESS_MS = 15 * 60 * 1000;

export interface LaunchSchedule {
  launchAt: string;
  status: 'scheduled' | 'running' | 'completed' | 'failed';
  failureReason?: string;
}

async function describeSchedule(job: Job<CampaignLaunchJobData>): Promise<LaunchSchedule> {
  const state = await job.getState();
  const launchAt = job.data.launchAt;
  if (state === 'completed') return { launchAt, status: 'completed' };
  if (state === 'failed') {
    const reason = job.failedReason;
    const knownReason =
      reason === 'The scheduled launch missed its 15-minute window.' ||
      reason === 'The user who scheduled the launch no longer has permission.' ||
      reason === 'The workflow was paused or unpublished at launch time.' ||
      reason ===
        'Campaign launched, but some messages could not be queued. Check campaign activity.' ||
      reason === 'Campaign launch readiness checks failed. Check the campaign settings.';
    return {
      launchAt,
      status: 'failed',
      failureReason: knownReason
        ? reason
        : 'The launch could not complete. Check campaign activity.',
    };
  }
  if (state === 'active') return { launchAt, status: 'running' };
  if (state === 'unknown')
    throw new AppError('Launch schedule changed. Refresh and try again.', 409);
  return { launchAt, status: 'scheduled' };
}

export async function getLaunchSchedule(
  campaignId: string,
  workflowVersionId?: string,
): Promise<LaunchSchedule | null> {
  const job = await campaignLaunchQueue.getJob(campaignId);
  if (!job || (workflowVersionId && workflowVersionId !== job.data.workflowVersionId)) return null;
  return describeSchedule(job);
}

export async function scheduleLaunch(
  campaignId: string,
  requestedBy: string,
  timestamp: string,
  workflowVersionId?: string,
): Promise<LaunchSchedule> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) throw new AppError('Campaign not found', 404);
  if (campaign.status !== 'draft' || !campaign.sequence_id) {
    throw new AppError('Only a draft campaign with a sequence can be scheduled.', 409);
  }

  const launchTimeMs = Date.parse(timestamp);
  const now = Date.now();
  const delay = launchTimeMs - now;
  if (!Number.isFinite(delay) || delay <= 0) {
    throw new AppError('Choose a launch date and time in the future.', 400);
  }

  const launchAt = new Date(launchTimeMs).toISOString();
  // A campaign ID can identify only one job. Reload it to detect a racing request.
  await campaignLaunchQueue.add(
    CAMPAIGN_LAUNCH_JOB,
    { campaignId, requestedBy, launchAt, ...(workflowVersionId && { workflowVersionId }) },
    {
      jobId: campaignId,
      delay,
      timestamp: now,
    },
  );
  const job = await campaignLaunchQueue.getJob(campaignId);
  if (job && job.data.workflowVersionId !== workflowVersionId) {
    throw new AppError('A launch schedule already exists for this campaign.', 409);
  }
  const saved = job ? await describeSchedule(job) : null;
  if (!saved)
    throw new AppError('Could not confirm the saved launch schedule. Refresh and check.', 409);
  if (saved.launchAt !== launchAt) {
    throw new AppError(
      'A launch schedule already exists. Cancel it before choosing another time.',
      409,
    );
  }
  return saved;
}

export async function cancelLaunchSchedule(campaignId: string): Promise<void> {
  const job = await campaignLaunchQueue.getJob(campaignId);
  if (!job) return;
  const state = await job.getState();
  if (state === 'active' || state === 'completed') {
    throw new AppError('This launch has started and cannot be cancelled.', 409);
  }
  try {
    await job.remove();
  } catch (error) {
    if (await job.isActive()) throw new AppError('This launch has already started.', 409);
    throw error;
  }
}

export async function runScheduledLaunch(data: CampaignLaunchJobData): Promise<void> {
  if (Date.now() - Date.parse(data.launchAt) > MAX_LAUNCH_LATENESS_MS) {
    throw new UnrecoverableError('The scheduled launch missed its 15-minute window.');
  }
  const role = await getActiveUserRole(data.requestedBy);
  if (role !== 'admin' && role !== 'manager') {
    throw new UnrecoverableError('The user who scheduled the launch no longer has permission.');
  }

  try {
    const result = await launchCampaignById(
      data.campaignId,
      { id: data.requestedBy, role },
      {
        draftOnly: true,
      },
    );
    if (result.automation?.schedulingFailures?.length) {
      throw new UnrecoverableError(
        'Campaign launched, but some messages could not be queued. Check campaign activity.',
      );
    }
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) {
      throw new UnrecoverableError(
        'Campaign launch readiness checks failed. Check the campaign settings.',
      );
    }
    throw error;
  }
}
