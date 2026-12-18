jest.mock('../../workers/queue', () => ({
  CAMPAIGN_LAUNCH_JOB: 'launch',
  campaignLaunchQueue: { add: jest.fn(), getJob: jest.fn() },
}));
jest.mock('./campaigns.repository', () => ({ findCampaignById: jest.fn() }));
jest.mock('./campaigns.service', () => ({ launchCampaignById: jest.fn() }));
jest.mock('../users/users.service', () => ({ getActiveUserRole: jest.fn() }));

import { campaignLaunchQueue } from '../../workers/queue';
import { getActiveUserRole } from '../users/users.service';
import {
  getLaunchSchedule,
  runScheduledLaunch,
  scheduleLaunch,
} from './campaigns.launchSchedule.service';
import { findCampaignById } from './campaigns.repository';
import { launchCampaignById } from './campaigns.service';

const launchAt = '2026-12-16T04:00:00.000Z';
const jobData = { campaignId: 'campaign', requestedBy: 'user', launchAt };

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-15T04:00:00Z'));
  (findCampaignById as jest.Mock).mockResolvedValue({ status: 'draft', sequence_id: 'sequence' });
  (campaignLaunchQueue.getJob as jest.Mock).mockResolvedValue({
    data: jobData,
    getState: async () => 'delayed',
  });
});
afterEach(() => jest.restoreAllMocks());

it('stores and reads back 9:30 a.m. IST as 04:00 UTC with one job per campaign', async () => {
  await expect(scheduleLaunch('campaign', 'user', '2026-12-16T09:30:00+05:30')).resolves.toEqual({
    launchAt,
    status: 'scheduled',
  });
  expect(campaignLaunchQueue.add).toHaveBeenCalledWith('launch', jobData, {
    jobId: 'campaign',
    delay: 86_400_000,
    timestamp: Date.now(),
  });
  await expect(getLaunchSchedule('campaign')).resolves.toEqual({ launchAt, status: 'scheduled' });
});

it('does not accept a separate workflow or manual launch as the same schedule', async () => {
  const owned = { ...jobData, workflowVersionId: 'version-1' };
  (campaignLaunchQueue.getJob as jest.Mock).mockResolvedValue({
    data: owned,
    getState: async () => 'delayed',
  });

  await expect(scheduleLaunch('campaign', 'user', launchAt, 'version-1')).resolves.toMatchObject({
    status: 'scheduled',
  });
  await expect(scheduleLaunch('campaign', 'user', launchAt, 'version-2')).rejects.toThrow(
    'A launch schedule already exists',
  );
  await expect(scheduleLaunch('campaign', 'user', launchAt)).rejects.toThrow(
    'A launch schedule already exists',
  );
  expect(campaignLaunchQueue.add).toHaveBeenCalledWith('launch', owned, expect.any(Object));
  await expect(getLaunchSchedule('campaign', 'version-2')).resolves.toBeNull();
});

it('reports a previously scheduled time if a competing request wins', async () => {
  await expect(scheduleLaunch('campaign', 'user', '2026-12-16T10:30:00+05:30')).rejects.toThrow(
    'A launch schedule already exists',
  );
});

it('rejects timestamps in the past before writing a job', async () => {
  await expect(scheduleLaunch('campaign', 'user', '2026-12-14T09:30:00+05:30')).rejects.toThrow(
    'in the future',
  );
  expect(campaignLaunchQueue.add).not.toHaveBeenCalled();
});

it('runs the campaign launch with its original requester and requires draft status', async () => {
  jest.mocked(Date.now).mockReturnValue(Date.parse(launchAt));
  jest.mocked(getActiveUserRole).mockResolvedValue('admin');
  (launchCampaignById as jest.Mock).mockResolvedValue({ automation: { schedulingFailures: [] } });
  await runScheduledLaunch(jobData);
  expect(launchCampaignById).toHaveBeenCalledWith(
    'campaign',
    { id: 'user', role: 'admin' },
    { draftOnly: true },
  );
});

it('fails a stale launch without running the campaign', async () => {
  jest.mocked(Date.now).mockReturnValue(Date.parse(launchAt) + 16 * 60 * 1000);
  await expect(runScheduledLaunch(jobData)).rejects.toThrow('missed its 15-minute window');
  expect(launchCampaignById).not.toHaveBeenCalled();
});

it('fails if permission to launch has been revoked', async () => {
  jest.mocked(Date.now).mockReturnValue(Date.parse(launchAt));
  jest.mocked(getActiveUserRole).mockResolvedValue('viewer');
  await expect(runScheduledLaunch(jobData)).rejects.toThrow('no longer has permission');
  expect(launchCampaignById).not.toHaveBeenCalled();
});
