import { getUserDisplayName } from '../users/users.service';
import { resolveMetaWhatsAppTemplate } from '../outreach/meta-whatsapp-template';
import { getLeadEnrollmentOptions, getLeadsByIds } from '../leads/leads.service';
import type { LeadEnrollmentOptions } from '../../shared/types/leadEnrollmentOptions';
/* eslint-disable @typescript-eslint/no-explicit-any -- TODO: replace with a proper runtime type (legacy debt) */
import { AppError } from '../../shared/middleware/errorHandler';
import { writeAuditLog } from '../../shared/utils/audit';
import { logger } from '../../shared/utils/logger';
import {
  cancelPendingOutreachJobs,
  enqueueOutreachDispatch,
  enqueueAiCampaignBrief,
} from '../../workers/queue';
import { findSequenceById } from '../outreach/outreach.repository';
import { findByName as findIntegrationByName } from '../integrations/integrations.repository';
import { findTemplateById } from '../templates/templates.repository';
import { findCampaignBrief } from '../ai-campaign-brain/ai-campaign-brain.repository';
import {
  findCampaigns,
  findCampaignById,
  insertCampaign,
  updateCampaign,
  deleteCampaign,
  launchCampaign,
  pauseCampaign,
  resumeCampaign,
  addLeadsToCampaign,
  removeLeadFromCampaign,
  findCampaignLeadsWithProgress,
  findCampaignLeadRows,
  findEligibleTriggerLeadsForCampaign,
  findLatestOutreachLogForLead,
  getCampaignStats,
  getCampaignStepStatsRows,
} from './campaigns.repository';
import {
  CreateCampaignInput,
  UpdateCampaignInput,
  Campaign,
  CampaignStats,
  CampaignStepStats,
  AutomationPreview,
  LaunchCampaignResult,
  PauseCampaignResult,
  ResumeCampaignResult,
} from './campaigns.types';
import { isCampaignOperationsV2Enabled } from './campaigns.rollout';
import { firstStepDelayIssue } from './campaigns.scheduling';
import {
  enrollWithIntent,
  publishExecution,
  createRetryIntent,
  findPendingExecution,
  restoreForResume,
  lookupEnrollment,
} from './campaigns.execution.service';
import {
  hasDurableEnrollment,
  hasDurableEnrollments,
  findExistingEnrollmentLeadIds,
  listActiveEnrollments,
  pauseCampaignTx,
} from './campaigns.execution.repository';

interface Actor {
  id: string;
  role: string;
  ipAddress?: string | null;
}

class ValidationError extends AppError {
  constructor(message: string) {
    super(message, 400);
    Object.setPrototypeOf(this, ValidationError.prototype);
  }
}

export async function getCampaignEnrollmentOptions(): Promise<LeadEnrollmentOptions> {
  return getLeadEnrollmentOptions();
}

export async function getAllCampaigns(filter?: { pipeline_id?: string }): Promise<Campaign[]> {
  return findCampaigns(filter);
}

export async function getCampaignById(
  id: string,
): Promise<Campaign & { created_by_name: string | null }> {
  const campaign = await findCampaignById(id);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }
  return { ...campaign, created_by_name: await getUserDisplayName(campaign.created_by) };
}

/** Read current campaign message settings through the campaign service boundary. */
export async function getCampaignMessageSettings(
  id: string,
): Promise<Pick<Campaign, 'tone' | 'ai_personalization_enabled'> | null> {
  const campaign = await findCampaignById(id);
  return campaign
    ? { tone: campaign.tone, ai_personalization_enabled: campaign.ai_personalization_enabled }
    : null;
}

export async function createCampaign(input: CreateCampaignInput, actor: Actor): Promise<Campaign> {
  const campaign = await insertCampaign(
    {
      name: input.name,
      tone: input.tone ?? 'professional',
      target_industries: input.target_industries ?? [],
      target_countries: input.target_countries ?? [],
      sequence_id: input.sequence_id,
      pipeline_id: input.pipeline_id,
      trigger_stage_id: input.trigger_stage_id ?? null,
      trigger_source: input.trigger_source ?? null,
      trigger_tags: input.trigger_tags ?? null,
      ai_personalization_enabled: input.ai_personalization_enabled ?? false,
      ab_test_enabled: input.ab_test_enabled ?? false,
      ab_test_metric: input.ab_test_metric ?? 'open_rate',
      ab_test_min_samples: input.ab_test_min_samples ?? 100,
      ab_test_confidence: input.ab_test_confidence ?? 95,
      ab_test_auto_promote: input.ab_test_auto_promote ?? true,
      send_window_enabled: input.send_window_enabled ?? false,
      send_window_start_hour: input.send_window_start_hour ?? 9,
      send_window_end_hour: input.send_window_end_hour ?? 18,
      send_window_days: input.send_window_days ?? [1, 2, 3, 4, 5],
      send_window_timezone: input.send_window_timezone ?? 'UTC',
      daily_send_limit: input.daily_send_limit ?? null,
    },
    actor.id,
  );

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.created',
    entityType: 'campaign',
    entityId: campaign.id,
    newValue: campaign,
    ipAddress: actor.ipAddress ?? null,
  });

  if (campaign.ai_personalization_enabled) {
    await enqueueAiCampaignBrief({ campaignId: campaign.id, triggeredBy: actor.id });
  }

  return campaign;
}

export async function updateCampaignById(
  id: string,
  input: UpdateCampaignInput,
  actor: Actor,
): Promise<Campaign> {
  const existing = await findCampaignById(id);
  if (!existing) {
    throw new AppError('Campaign not found', 404);
  }

  if (existing.status === 'active') {
    throw new AppError('Cannot edit an active campaign. Pause it first.', 400);
  }

  const updated = await updateCampaign(id, {
    name: input.name,
    tone: input.tone,
    target_industries: input.target_industries,
    target_countries: input.target_countries,
    sequence_id: input.sequence_id,
    pipeline_id: input.pipeline_id,
    ...('trigger_stage_id' in input ? { trigger_stage_id: input.trigger_stage_id } : {}),
    ...('trigger_source' in input ? { trigger_source: input.trigger_source } : {}),
    ...('trigger_tags' in input ? { trigger_tags: input.trigger_tags } : {}),
    ai_personalization_enabled: input.ai_personalization_enabled,
    ab_test_enabled: input.ab_test_enabled,
    ab_test_metric: input.ab_test_metric,
    ab_test_min_samples: input.ab_test_min_samples,
    ab_test_confidence: input.ab_test_confidence,
    ab_test_auto_promote: input.ab_test_auto_promote,
    send_window_enabled: input.send_window_enabled,
    send_window_start_hour: input.send_window_start_hour,
    send_window_end_hour: input.send_window_end_hour,
    send_window_days: input.send_window_days,
    send_window_timezone: input.send_window_timezone,
    ...('daily_send_limit' in input ? { daily_send_limit: input.daily_send_limit } : {}),
  });

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.updated',
    entityType: 'campaign',
    entityId: id,
    oldValue: existing,
    newValue: updated,
    ipAddress: actor.ipAddress ?? null,
  });

  if (updated.ai_personalization_enabled) {
    await enqueueAiCampaignBrief({ campaignId: updated.id, triggeredBy: actor.id });
  }

  return updated;
}

export async function deleteCampaignById(id: string, actor: Actor): Promise<void> {
  const existing = await findCampaignById(id);
  if (!existing) {
    throw new AppError('Campaign not found', 404);
  }

  if (existing.status === 'active') {
    throw new AppError('Cannot delete an active campaign. Pause it first.', 400);
  }

  await deleteCampaign(id);

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.deleted',
    entityType: 'campaign',
    entityId: id,
    oldValue: existing,
    ipAddress: actor.ipAddress ?? null,
  });
}

type LaunchStep = NonNullable<AutomationPreview['firstStep']>;

type PreviewBuild = AutomationPreview & { firstStep: LaunchStep | null };

function getDestination(
  lead: { email: string; phone: string },
  channel: LaunchStep['channel'],
): string {
  if (channel === 'email') return lead.email;
  return lead.phone;
}

function integrationNamesForChannel(channel: LaunchStep['channel']): string[] {
  if (channel === 'whatsapp') return ['whatsapp'];
  if (channel === 'sms') return ['twilio'];
  if (channel === 'email') return ['sendgrid', 'smtp'];
  return [];
}

async function buildAutomationPreview(campaign: Campaign, mockMode = false): Promise<PreviewBuild> {
  const templateIssues: string[] = [];
  const connectorIssues: string[] = [];
  let firstStep: LaunchStep | null = null;
  let firstStepUsesMeta = false;

  if (!campaign.sequence_id) {
    templateIssues.push('Campaign has no outreach sequence.');
  } else {
    const sequence = await findSequenceById(campaign.sequence_id);
    if (!sequence || !Array.isArray(sequence.steps) || sequence.steps.length === 0) {
      templateIssues.push('Outreach sequence has no steps.');
    } else {
      const rawStep = sequence.steps[0];
      firstStep = {
        stepNumber: rawStep.stepNumber,
        channel: rawStep.channel,
        templateId: rawStep.templateId,
        delayHours: rawStep.delayHours ?? 0,
      };

      // Validate every step, not just the first — an unapproved or mismatched
      // template on step 2+ would otherwise only fail mid-sequence after launch.
      for (const step of sequence.steps) {
        const label = `Step ${step.stepNumber}`;
        if (!step.templateId) {
          templateIssues.push(`${label}: no template selected.`);
          continue;
        }
        const template = await findTemplateById(step.templateId);
        if (!template) {
          templateIssues.push(`${label}: template was not found.`);
          continue;
        }
        if (template.approval_status !== 'approved') {
          templateIssues.push(`${label}: template "${template.name}" is not approved.`);
        }
        if (template.channel !== step.channel) {
          templateIssues.push(
            `${label}: template channel (${template.channel}) does not match the sequence step (${step.channel}).`,
          );
        }
        if (step.channel === 'whatsapp' && !template.meta_whatsapp) {
          templateIssues.push(`${label}: choose a Meta-approved WhatsApp template.`);
        }
        if (template.meta_whatsapp) {
          if (step === rawStep) firstStepUsesMeta = true;
          if (template.archived_at) {
            templateIssues.push(`${label}: the linked Meta template is archived.`);
          } else {
            try {
              await resolveMetaWhatsAppTemplate(template.meta_whatsapp);
            } catch (error) {
              const message =
                error instanceof AppError ? error.message : 'Unable to verify the Meta template.';
              templateIssues.push(`${label}: ${message}`);
            }
          }
        }
      }

      if (!mockMode) {
        const channels = [...new Set(sequence.steps.map((step) => step.channel))];
        for (const channel of channels) {
          const names = integrationNamesForChannel(channel);
          if (names.length === 0) continue;
          const integrations = await Promise.all(names.map((name) => findIntegrationByName(name)));
          const ready = integrations.some(
            (integration) => integration?.is_enabled && integration.last_test_status === 'ok',
          );
          if (!ready) {
            connectorIssues.push(`No ready connector configured for ${channel}.`);
          }
        }
      }
    }
  }

  const explicitLeads = await findCampaignLeadRows(campaign.id);
  const triggerLeads = await findEligibleTriggerLeadsForCampaign(campaign.id);

  // Deduplicate in case a lead is in both (shouldn't happen with the SQL NOT EXISTS clause, but safe)
  const leadsMap = new Map<string, (typeof explicitLeads)[number]>();
  for (const l of [...explicitLeads, ...triggerLeads]) {
    leadsMap.set(l.id, l);
  }
  const leads = Array.from(leadsMap.values());

  const eligibleLeads: AutomationPreview['eligibleLeads'] = [];
  const skippedLeads: AutomationPreview['skippedLeads'] = [];

  for (const lead of leads) {
    const reasons: string[] = [];
    if (lead.status !== 'active') reasons.push(`Lead status is ${lead.status}.`);
    if (!firstStep) reasons.push('No dispatchable first step.');
    if (templateIssues.length > 0) reasons.push(...templateIssues);
    if (connectorIssues.length > 0) reasons.push(...connectorIssues);
    const destination = firstStep ? getDestination(lead, firstStep.channel) : '';
    if (firstStep && !destination) reasons.push(`Lead has no ${firstStep.channel} destination.`);
    if (firstStepUsesMeta && (!lead.phone || lead.whatsapp_opt_in_phone !== lead.phone)) {
      reasons.push('Lead has no WhatsApp opt-in for this phone number.');
    }

    if (reasons.length > 0) {
      skippedLeads.push({ leadId: lead.id, businessName: lead.business_name, reasons });
    } else {
      eligibleLeads.push({ leadId: lead.id, businessName: lead.business_name, destination });
    }
  }

  return {
    campaignId: campaign.id,
    sequenceId: campaign.sequence_id,
    firstStep,
    eligibleLeads,
    skippedLeads,
    templateIssues,
    connectorIssues,
    schedulingIssues: firstStep ? compact([firstStepDelayIssue(firstStep.delayHours)]) : [],
    expectedJobs: eligibleLeads.length,
    mockMode,
  };
}

function compact(items: Array<string | null>): string[] {
  return items.filter((item): item is string => item != null);
}

export async function getCampaignAutomationPreview(id: string): Promise<AutomationPreview> {
  const campaign = await findCampaignById(id);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }
  return buildAutomationPreview(campaign, false);
}

export async function launchCampaignById(
  id: string,
  actor: Actor,
  options: { draftOnly?: boolean } = {},
): Promise<LaunchCampaignResult> {
  const existing = await findCampaignById(id);
  if (!existing) {
    throw new AppError('Campaign not found', 404);
  }

  if (existing.status !== 'draft' && existing.status !== 'paused') {
    throw new AppError('Campaign can only be launched from draft or paused status', 400);
  }

  if (options.draftOnly && existing.status !== 'draft') {
    throw new AppError('Scheduled launch requires a draft campaign.', 409);
  }
  // AI brief approval is required before launch ONLY if AI is enabled, unless the campaign is explicitly
  // configured as fully supervised with no confidence threshold (manual override).
  const canLaunchWithoutBrief =
    !existing.ai_personalization_enabled ||
    (existing.autonomy_level === 'supervised' && existing.ai_min_confidence === 0);
  if (!canLaunchWithoutBrief) {
    const approvedBrief = await findCampaignBrief(existing.id);
    if (!approvedBrief || approvedBrief.status !== 'approved') {
      throw new ValidationError('AI brief approval required before launch');
    }
  }

  const preview = await buildAutomationPreview(existing, false);
  const readinessIssues = [
    ...preview.templateIssues,
    ...preview.connectorIssues,
    ...preview.schedulingIssues,
  ];
  if (readinessIssues.length > 0) {
    throw new ValidationError(`Campaign is not ready to launch. ${readinessIssues.join(' ')}`);
  }

  const launched = await launchCampaign(id, existing.status);
  const durable = isCampaignOperationsV2Enabled();
  // addLeads enrolls every eligible lead. First-step scheduling has a single
  // owner per path: the legacy loop below, or the durable intents created by
  // addLeads plus restoration of previously frozen enrollments on relaunch.
  const previewLeadIds = preview.eligibleLeads.map((l) => l.leadId);
  const existingEnrollmentIds =
    durable && existing.status === 'paused'
      ? new Set(await findExistingEnrollmentLeadIds(launched.id, previewLeadIds))
      : new Set<string>();
  const leadIdsToInsert = previewLeadIds.filter((leadId) => !existingEnrollmentIds.has(leadId));
  let enqueued = 0;
  let schedulingFailures: Array<{ leadId: string; error: string }> = [];
  if (durable) {
    if (leadIdsToInsert.length > 0) {
      const addResult = await addLeads(launched.id, leadIdsToInsert, actor);
      enqueued = addResult.enqueued;
      schedulingFailures = addResult.schedulingFailures ?? [];
    }
    if (existing.status === 'paused') {
      // Relaunch resumes frozen enrollments where they left off instead of
      // restarting completed steps from step 1. Durable rows were excluded
      // from addLeads above, so their frozen intents cannot be overwritten.
      const enrollments = await listActiveEnrollments(launched.id);
      const { restored } = await restoreForResume({ campaign: launched, enrollments });
      enqueued += restored;
    }
  } else {
    if (leadIdsToInsert.length > 0) {
      await addLeads(launched.id, leadIdsToInsert, actor);
    }
    if (preview.firstStep && launched.sequence_id) {
      for (const lead of preview.eligibleLeads) {
        try {
          await enqueueOutreachDispatch({
            leadId: lead.leadId,
            campaignId: launched.id,
            sequenceId: launched.sequence_id,
            stepNumber: preview.firstStep.stepNumber,
            channel: preview.firstStep.channel,
            templateId: preview.firstStep.templateId,
            mockMode: preview.mockMode,
            aiPersonalizationEnabled: launched.ai_personalization_enabled,
          });
          enqueued += 1;
        } catch (enqueueErr) {
          const message = enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr);
          logger.error('Failed to enqueue outreach dispatch for lead', {
            campaignId: launched.id,
            leadId: lead.leadId,
            error: message,
          });
          schedulingFailures.push({ leadId: lead.leadId, error: message });
        }
      }
    }
  }

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.launched',
    entityType: 'campaign',
    entityId: id,
    oldValue: { status: existing.status },
    newValue: {
      status: launched.status,
      launched_at: launched.launched_at,
      automation: { enqueued, skipped: preview.skippedLeads.length, mockMode: preview.mockMode },
    },
    ipAddress: actor.ipAddress ?? null,
  });

  return {
    campaign: launched,
    automation: {
      enqueued,
      skipped: preview.skippedLeads.length,
      mockMode: preview.mockMode,
      ...(preview.skippedLeads.length > 0
        ? { skippedLeads: preview.skippedLeads.slice(0, 100) }
        : {}),
      ...(schedulingFailures.length > 0 ? { schedulingFailures } : {}),
      ...(durable ? { durable } : {}),
    },
  };
}

export async function pauseCampaignById(id: string, actor: Actor): Promise<PauseCampaignResult> {
  const existing = await findCampaignById(id);
  if (!existing) {
    throw new AppError('Campaign not found', 404);
  }

  if (existing.status !== 'active') {
    throw new AppError('Only active campaigns can be paused', 400);
  }

  // The status flip and the delay freeze commit atomically (pauseCampaignTx
  // locks campaigns-then-enrollments, the same order claims use), so no
  // dispatch claim can slip between them. In-flight provider-accepted
  // messages cannot be recalled and are reported, not promised away.
  const durable = isCampaignOperationsV2Enabled() || (await hasDurableEnrollments(id));
  // `existing` above already guarantees the row exists; a null tx result here
  // means a concurrent transition won the race, reported as a conflict.
  const tx = durable ? await pauseCampaignTx(id, new Date().toISOString()) : null;
  const paused = tx?.campaign ?? (durable ? null : await pauseCampaign(id));
  if (!paused) {
    throw new AppError('Only active campaigns can be paused', 400);
  }
  const frozen = tx?.frozen ?? 0;
  const cancelledJobs = await cancelPendingOutreachJobs({ campaignId: id });
  const inFlight = durable ? await countClaimedExecutions(id) : null;

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.paused',
    entityType: 'campaign',
    entityId: id,
    oldValue: { status: existing.status },
    newValue: { status: paused.status, frozen, cancelledJobs, inFlight },
    ipAddress: actor.ipAddress ?? null,
  });

  return { campaign: paused, operations: { frozen, inFlight, cancelledJobs, durable } };
}

export async function resumeCampaignById(id: string, actor: Actor): Promise<ResumeCampaignResult> {
  const existing = await findCampaignById(id);
  if (!existing) {
    throw new AppError('Campaign not found', 404);
  }

  if (existing.status !== 'paused') {
    throw new AppError('Only paused campaigns can be resumed', 400);
  }

  const durable = isCampaignOperationsV2Enabled() || (await hasDurableEnrollments(id));
  const resumed = await resumeCampaign(id);
  // Individually paused enrollments stay paused — resuming the campaign must
  // not resume a manually paused lead.
  const enrollments = durable ? await listActiveEnrollments(id) : [];
  const { restored, unknownTiming } = durable
    ? await restoreForResume({ campaign: resumed, enrollments })
    : { restored: 0, unknownTiming: 0 };

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.resumed',
    entityType: 'campaign',
    entityId: id,
    oldValue: { status: existing.status },
    newValue: { status: resumed.status, restored, unknownTiming },
    ipAddress: actor.ipAddress ?? null,
  });

  return { campaign: resumed, operations: { restored, unknownTiming, durable } };
}

async function countClaimedExecutions(campaignId: string): Promise<number | null> {
  try {
    const { countExecutionsByState } = await import('./campaigns.execution.repository');
    const rows = await countExecutionsByState(campaignId);
    return rows
      .filter((row) => row.state === 'claimed')
      .reduce((total, row) => total + parseInt(row.count, 10), 0);
  } catch {
    return null;
  }
}

export async function addLeads(
  campaignId: string,
  leadIds: string[],
  actor: Actor,
): Promise<{
  added: number;
  enqueued: number;
  schedulingFailures?: Array<{ leadId: string; error: string }>;
}> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }

  if (campaign.status === 'active') {
    const readiness = await buildAutomationPreview(campaign, false);
    const readinessIssues = [
      ...readiness.templateIssues,
      ...readiness.connectorIssues,
      ...readiness.schedulingIssues,
    ];
    if (readinessIssues.length > 0) {
      throw new ValidationError(
        `Campaign is not ready to contact leads. ${readinessIssues.join(' ')}`,
      );
    }
  }

  const added = await addLeadsToCampaign(campaignId, leadIds);
  let enqueued = 0;
  const schedulingFailures: Array<{ leadId: string; error: string }> = [];
  const durable = isCampaignOperationsV2Enabled();

  const holdUntilResume = campaign.status === 'paused' && durable;
  if ((campaign.status === 'active' || holdUntilResume) && campaign.sequence_id) {
    const requestedLeadIds = new Set(leadIds);
    const pendingLeadIds = holdUntilResume
      ? new Set(added.map((row) => row.lead_id))
      : new Set(
          (await findCampaignLeadsWithProgress(campaignId))
            .filter((row) => requestedLeadIds.has(row.lead_id) && row.latest_step === null)
            .map((row) => row.lead_id),
        );
    const preview = await buildAutomationPreview(campaign, false);
    if (preview.firstStep) {
      const sequence = await findSequenceById(campaign.sequence_id);
      const steps = Array.isArray(sequence?.steps) ? sequence.steps : [];
      for (const lead of preview.eligibleLeads) {
        if (!pendingLeadIds.has(lead.leadId)) continue;
        try {
          if (holdUntilResume) {
            if (steps.length === 0) throw new ValidationError('Outreach sequence has no steps.');
            await enrollWithIntent({
              campaign,
              leadId: lead.leadId,
              steps,
              sequenceId: campaign.sequence_id,
              mockMode: preview.mockMode,
              holdUntilResume: true,
            });
            continue;
          }
          if (durable && steps.length > 0) {
            // Single scheduling owner: persist the intent, then publish the
            // wake-up. Publication failures stay recoverable via the sweep.
            // The dispatch mode is stored on the intent so recovery, resume,
            // and retry preserve it instead of converting simulated sends.
            const intent = await enrollWithIntent({
              campaign,
              leadId: lead.leadId,
              steps,
              sequenceId: campaign.sequence_id,
              mockMode: preview.mockMode,
            });
            if (intent.durable && intent.dedupeKey) {
              const enrollment = await lookupEnrollment(campaignId, lead.leadId);
              const published = await publishExecution({
                dedupeKey: intent.dedupeKey,
                leadId: lead.leadId,
                campaignId: campaign.id,
                sequenceId: campaign.sequence_id,
                stepNumber: preview.firstStep.stepNumber,
                channel: preview.firstStep.channel,
                templateId: preview.firstStep.templateId,
                generation: enrollment?.scheduling_generation ?? 0,
                delayMs: intent.due?.delayMs ?? 0,
                mockMode: preview.mockMode,
                aiPersonalizationEnabled: campaign.ai_personalization_enabled,
              });
              if (!published.published) {
                throw new Error('Queue publication failed — intent retained for recovery sweep.');
              }
            } else {
              await enqueueLegacyFirstStep(campaign, lead.leadId, preview);
            }
          } else {
            await enqueueLegacyFirstStep(campaign, lead.leadId, preview);
          }
          enqueued += 1;
        } catch (enqueueErr) {
          const message = enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr);
          logger.error('Failed to enqueue outreach dispatch for newly added lead', {
            campaignId: campaign.id,
            leadId: lead.leadId,
            error: message,
          });
          schedulingFailures.push({ leadId: lead.leadId, error: message });
        }
      }
    }
  }

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.leads_added',
    entityType: 'campaign',
    entityId: campaignId,
    newValue: { lead_ids: leadIds, count: added.length, enqueued },
    ipAddress: actor.ipAddress ?? null,
  });

  return {
    added: added.length,
    enqueued,
    ...(schedulingFailures.length > 0 ? { schedulingFailures } : {}),
  };
}

async function enqueueLegacyFirstStep(
  campaign: Campaign,
  leadId: string,
  preview: PreviewBuild,
): Promise<void> {
  if (!preview.firstStep || !campaign.sequence_id) return;
  await enqueueOutreachDispatch({
    leadId,
    campaignId: campaign.id,
    sequenceId: campaign.sequence_id,
    stepNumber: preview.firstStep.stepNumber,
    channel: preview.firstStep.channel,
    templateId: preview.firstStep.templateId,
    mockMode: preview.mockMode,
    aiPersonalizationEnabled: campaign.ai_personalization_enabled,
  });
}

export async function removeLead(campaignId: string, leadId: string, actor: Actor): Promise<void> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }

  await removeLeadFromCampaign(campaignId, leadId);

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.lead_removed',
    entityType: 'campaign',
    entityId: campaignId,
    newValue: { lead_id: leadId },
    ipAddress: actor.ipAddress ?? null,
  });
}

export async function getCampaignLeads(campaignId: string): Promise<any[]> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }
  return findCampaignLeadsWithProgress(campaignId);
}

/**
 * Re-enqueues the most recent outreach step for a lead after it failed —
 * e.g. a transient connector error (SendGrid down, SMTP timeout) rather than
 * a config problem the user needs to fix first. Only retries when the latest
 * logged attempt actually failed, and re-validates the template is still
 * approved (a rejected/edited template shouldn't be silently retried).
 *
 * A paused campaign cannot send through manual retry: the retry records
 * nothing and is rejected with an explanation until the campaign resumes.
 * Opted-out, replied, or otherwise ineligible leads are rejected before
 * anything is scheduled. On the durable path each intentional retry gets a
 * fresh attempt identity; concurrent duplicates collapse to the pending
 * attempt, and uncertain deliveries require review first.
 */
export async function retryLeadOutreachStep(
  campaignId: string,
  leadId: string,
  actor: Actor,
): Promise<{ enqueued: boolean; duplicate?: boolean; attempt?: number | null }> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) throw new AppError('Campaign not found', 404);
  if (!campaign.sequence_id) throw new AppError('Campaign has no outreach sequence', 400);
  if (campaign.status === 'paused') {
    throw new AppError('Campaign is paused — resume it before retrying a send.', 409);
  }
  if (campaign.status !== 'active') {
    throw new AppError('Campaign must be active to retry a send', 400);
  }

  const latest = await findLatestOutreachLogForLead(campaignId, leadId);
  if (!latest || latest.status !== 'failed') {
    throw new AppError('No failed send found for this lead', 400);
  }
  if (!latest.template_id) {
    throw new AppError('Original send has no template on record — cannot retry', 400);
  }

  const template = await findTemplateById(latest.template_id);
  if (!template || template.approval_status !== 'approved') {
    throw new AppError('Template is no longer approved — fix the sequence before retrying', 400);
  }

  const [lead] = await getLeadsByIds([leadId]);
  if (!lead || lead.status !== 'active') {
    throw new AppError(
      lead?.status === 'opted_out'
        ? 'Lead has opted out — cannot retry outreach.'
        : `Lead is ${lead?.status ?? 'missing'} — resolve it before retrying this send.`,
      400,
    );
  }

  const durableOwned = await hasDurableEnrollment(campaignId, leadId);
  if (durableOwned && !isCampaignOperationsV2Enabled()) {
    throw new AppError(
      'Durable dispatch is disabled — re-enable it before retrying this lead.',
      409,
    );
  }
  if (durableOwned) {
    const enrollment = await lookupEnrollment(campaignId, leadId);
    if (enrollment) {
      if (enrollment.enrollment_status === 'paused') {
        throw new AppError('Enrollment is paused — resume it before retrying.', 409);
      }
      if (enrollment.enrollment_status !== 'active') {
        throw new AppError(`Enrollment is ${enrollment.enrollment_status} — cannot retry.`, 400);
      }
    }
    const generation = enrollment?.scheduling_generation ?? 0;
    const { findLatestStepExecution } = await import('./campaigns.execution.repository');
    const latestExec = await findLatestStepExecution(
      campaignId,
      leadId,
      latest.step_number,
      generation,
    );
    if (latestExec?.state === 'uncertain') {
      throw new AppError(
        'This send has an uncertain outcome — resolve it in review before retrying.',
        422,
      );
    }
    const pending = await findPendingExecution(campaignId, leadId, latest.step_number, generation);
    const intent = await createRetryIntent({
      campaign,
      leadId,
      stepNumber: latest.step_number,
      channel: latest.channel,
      templateId: latest.template_id,
      generation,
      snapshotId: enrollment?.sequence_snapshot_id ?? null,
      existingPending: pending,
    });
    if (!intent.duplicate) {
      const published = await publishExecution({
        dedupeKey: intent.dedupeKey,
        leadId,
        campaignId,
        sequenceId: campaign.sequence_id,
        stepNumber: latest.step_number,
        channel: latest.channel,
        templateId: latest.template_id,
        generation,
        delayMs: 0,
        mockMode: intent.mockMode,
        aiPersonalizationEnabled: campaign.ai_personalization_enabled,
      });
      if (!published.published) {
        throw new AppError(
          'Queue publication failed — retry intent retained for recovery sweep.',
          503,
        );
      }
    }
    await writeAuditLog({
      userId: actor.id,
      action: 'campaign.outreach.retried',
      entityType: 'campaign',
      entityId: campaignId,
      newValue: {
        leadId,
        stepNumber: latest.step_number,
        channel: latest.channel,
        attempt: intent.attempt,
        duplicate: intent.duplicate,
      },
      ipAddress: actor.ipAddress ?? null,
    });
    return intent.duplicate
      ? { enqueued: false, duplicate: true, attempt: null }
      : { enqueued: true, duplicate: false, attempt: intent.attempt };
  }

  // Unique jobIdSuffix — the original dispatch job for this step already has a
  // terminal (failed) job under the deterministic id, so re-using it here
  // would make BullMQ silently no-op instead of actually retrying the send.
  await enqueueOutreachDispatch(
    {
      leadId,
      campaignId,
      sequenceId: campaign.sequence_id,
      stepNumber: latest.step_number,
      channel: latest.channel,
      templateId: latest.template_id,
      mockMode: false,
      aiPersonalizationEnabled: campaign.ai_personalization_enabled,
    },
    { jobIdSuffix: `retry-${Date.now()}` },
  );

  await writeAuditLog({
    userId: actor.id,
    action: 'campaign.outreach.retried',
    entityType: 'campaign',
    entityId: campaignId,
    newValue: { leadId, stepNumber: latest.step_number, channel: latest.channel },
    ipAddress: actor.ipAddress ?? null,
  });

  return { enqueued: true };
}

export async function getStats(campaignId: string): Promise<CampaignStats> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }
  return getCampaignStats(campaignId);
}

export async function getStepStats(campaignId: string): Promise<CampaignStepStats[]> {
  const campaign = await findCampaignById(campaignId);
  if (!campaign) {
    throw new AppError('Campaign not found', 404);
  }
  return getCampaignStepStatsRows(campaignId);
}
