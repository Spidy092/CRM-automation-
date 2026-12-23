import { AppError } from '../../shared/middleware/errorHandler';
import { localDateTimeInZoneToUtc } from '../newsletter/newsletter.timezone';
import { scheduledCampaignActionSchema } from './workflow.schema';
import type { WorkflowDefinition } from './workflow.types';

export function getScheduledCampaignId(definition: WorkflowDefinition): string | null {
  const action = definition.nodes.find((node) => node.action?.type === 'campaign.launch');
  const input = scheduledCampaignActionSchema.safeParse(action?.action?.input);
  return input.success ? input.data.campaign_id : null;
}

export function resolveCampaignLaunchSchedule(
  definition: WorkflowDefinition,
): { campaignId: string; runAt: string } | null {
  const trigger = definition.nodes.find((node) => node.type === 'trigger');
  const action = definition.nodes.find((node) => node.action?.type === 'campaign.launch');
  const isScheduled = trigger?.trigger?.event === 'schedule.reached';
  if (!isScheduled && !action && !definition.nodes.some((node) => node.trigger?.schedule)) {
    return null;
  }

  const end = definition.nodes.find((node) => node.type === 'end');
  const schedule = trigger?.trigger?.schedule;
  if (
    !isScheduled ||
    !trigger ||
    !schedule ||
    trigger.trigger?.filters ||
    definition.nodes.length !== 3 ||
    definition.entryNodeId !== trigger.id ||
    !action ||
    action.type !== 'action' ||
    !end ||
    trigger.next.length !== 1 ||
    trigger.next[0] !== action.id ||
    action.next.length !== 1 ||
    action.next[0] !== end.id
  ) {
    throw new AppError(
      'A scheduled workflow needs a date, time, timezone, and one Launch campaign action.',
      422,
    );
  }

  const campaignId = getScheduledCampaignId(definition);
  if (!campaignId) throw new AppError('Select a campaign to launch.', 422);
  const resolved = localDateTimeInZoneToUtc(schedule.localDateTime, schedule.timezone);
  if (resolved.ambiguous) {
    throw new AppError(
      'This local time occurs twice in the selected timezone. Choose a different time.',
      422,
    );
  }
  if (Date.parse(resolved.utcIso) <= Date.now()) {
    throw new AppError('Choose a launch time in the future.', 422);
  }
  return { campaignId, runAt: resolved.utcIso };
}
