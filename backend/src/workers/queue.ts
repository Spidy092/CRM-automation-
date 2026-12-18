/**
 * Shared BullMQ queue + connection helpers.
 *
 * Queues:
 *   - `scoring:calculate-lead`  — recompute a single lead's score
 *   - `scoring:recalculate-all` — recompute every non-deleted lead
 *   - `assignment:round-robin` — round-robin-assign a lead to a sales rep
 *
 * Jobs are typed via `JobData` so payloads are checked at the queue boundary.
 *
 * Sprint 2 scope:
 *   - The scoring worker enqueues an `assignment:round-robin` job after a
 *     `hot` classification (per the roadmap's "auto-classification →
 *     assignment" sequence).
 *   - The assignment worker calls the assignments service layer to perform
 *     the assignment and then dispatches a Slack/Teams notification.
 */

import { newsletterBroadcastJobId } from '../shared/utils/newsletterJobId';
import IORedis, { type Redis } from 'ioredis';
import { Queue, type ConnectionOptions } from 'bullmq';
import { createHash } from 'crypto';
import { logger } from '../shared/utils/logger';
import { registerTestCleanup } from '../shared/utils/testResources';
import { type AIDomainEvent } from '../shared/events/ai.events';

export const SCORING_CALCULATE_LEAD = 'scoring:calculate-lead';
export const SCORING_RECALCULATE_ALL = 'scoring:recalculate-all';
export const ASSIGNMENT_ROUND_ROBIN = 'assignment:round-robin';

export const SCORING_QUEUE = 'scoring';
export const ASSIGNMENT_QUEUE = 'assignment';

// Sprint 3 — Outreach
export const OUTREACH_DISPATCH = 'outreach:dispatch-step';
export const OUTREACH_FOLLOW_UP = 'outreach:schedule-follow-up';
export const OUTREACH_STOP_CHECK = 'outreach:check-stop-condition';
export const OUTREACH_SEND_AI_REPLY = 'outreach:send-ai-reply';

export const OUTREACH_QUEUE = 'outreach';
export const CAMPAIGN_LAUNCH_QUEUE = 'campaign-launch';
export const CAMPAIGN_LAUNCH_JOB = 'launch';

export interface CampaignLaunchJobData {
  workflowVersionId?: string;
  campaignId: string;
  requestedBy: string;
  launchAt: string;
}

// Report Export
export const REPORT_EXPORT = 'report:export';
export const REPORTS_QUEUE = 'reports';

// Scraper
export const SCRAPER_RUN = 'scraper:run';
export const SCRAPER_QUEUE = 'scraper';

// Lead Events (automation triggers)
export const LEAD_EVENT = 'lead:event';
export const LEAD_EVENTS_QUEUE = 'lead-events';

// Durable domain-event outbox publisher. The consumer is intentionally a
// separate worker slice; database rows remain retryable if Redis is down.
export const OUTBOX_PUBLISH = 'outbox:publish';
export const OUTBOX_QUEUE = 'event-outbox';

// Workflow runtime
export const WORKFLOW_EXECUTE_ENROLLMENT = 'workflow:execute-enrollment';
export const WORKFLOW_QUEUE = 'workflows';

// AI Research (Phase 2 — Sprint 5)
export const AI_RESEARCH_LEAD = 'ai:research-lead';
export const AI_RESEARCH_QUEUE = 'ai-research';

// AI Reply Classifier (Phase 2 — Sprint 6)
export const AI_CLASSIFY_REPLY = 'ai:classify-reply';
export const AI_REPLY_QUEUE = 'ai-reply';

// AI Campaign Brain (Phase 2 — Sprint 6)
export const AI_CAMPAIGN_BRIEF = 'ai:generate-campaign-brief';
export const AI_CAMPAIGN_QUEUE = 'ai-campaign';

// AI Inbox (Phase 2 — Sprint 6)
export const AI_CREATE_INBOX_ITEM = 'ai:create-inbox-item';
export const AI_INBOX_QUEUE = 'ai-inbox';

// AI Sales Operator events (Phase 2)
export const AI_EVENTS_QUEUE = 'ai-events';

// Newsletter (Broadcast & Cron)
export const NEWSLETTER_BROADCAST = 'newsletter:broadcast';
export const NEWSLETTER_AUTOMATED_DIGEST = 'newsletter:automated-digest';
export const NEWSLETTER_QUEUE = 'newsletter';

// AI Next-Best-Action decisions (Phase 2 — Sprint 6)
export const AI_DECISION_LEAD = 'ai:next-action';
export const AI_DECISION_QUEUE = 'ai-decisions';

/**
 * BullMQ requires `maxRetriesPerRequest: null` on the connection that backs
 * the workers. The shared `redis` client in `shared/utils/redis` is configured
 * with `maxRetriesPerRequest: 3` for use by the API. We therefore create a
 * dedicated connection for queue producers and worker consumers.
 *
 * BullMQ bundles its own copy of ioredis; the types are nominally distinct
 * even though they describe the same object. We cast through `unknown` so
 * the project keeps a single ioredis dependency in `package.json`.
 */
let bullConnection: Redis | null = null;
let bullCleanupRegistered = false;

export function getBullConnection(): Redis {
  if (bullConnection) return bullConnection;
  bullConnection = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });
  if (!bullCleanupRegistered) {
    bullCleanupRegistered = true;
    registerTestCleanup(() => {
      if (bullConnection && bullConnection.status !== 'end') bullConnection.disconnect();
      bullConnection = null;
    });
  }
  bullConnection.on('error', (err: Error) => {
    logger.error('BullMQ Redis connection error', { error: err.message });
  });
  return bullConnection;
}

const connectionOpts: ConnectionOptions = {
  url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: true,
};

function createLazyQueue(name: string, options: ConstructorParameters<typeof Queue>[1]): Queue {
  let queue: Queue | null = null;
  const getQueue = (): Queue => {
    queue ??= new Queue(name, options);
    return queue;
  };

  registerTestCleanup(async () => {
    if (queue) await queue.close();
  });

  return new Proxy({} as Queue, {
    get(_target, property) {
      if (typeof property === 'symbol') return undefined;
      if (property === 'then') return undefined;
      if (property === 'toString') return () => '[LazyQueue ' + name + ']';
      const value = getQueue()[property as keyof Queue];
      return typeof value === 'function' ? value.bind(getQueue()) : value;
    },
    set(_target, property, value) {
      Reflect.set(getQueue(), property, value);
      return true;
    },
  });
}

export const scoringQueue = createLazyQueue(SCORING_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const assignmentQueue = createLazyQueue(ASSIGNMENT_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const reportsQueue = createLazyQueue(REPORTS_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const scraperQueue = createLazyQueue(SCRAPER_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const leadEventsQueue = createLazyQueue(LEAD_EVENTS_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1_000 },
    removeOnComplete: { count: 2_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const outboxQueue = createLazyQueue(OUTBOX_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 2_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const workflowQueue = createLazyQueue(WORKFLOW_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 2_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const aiResearchQueue = createLazyQueue(AI_RESEARCH_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3_000 },
    removeOnComplete: { count: 500, age: 24 * 60 * 60 },
    removeOnFail: { count: 200, age: 7 * 24 * 60 * 60 },
  },
});

export const aiReplyQueue = createLazyQueue(AI_REPLY_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 200, age: 7 * 24 * 60 * 60 },
  },
});

export const aiCampaignQueue = createLazyQueue(AI_CAMPAIGN_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { count: 200, age: 7 * 24 * 60 * 60 },
    removeOnFail: { count: 100, age: 7 * 24 * 60 * 60 },
  },
});

export const aiInboxQueue = createLazyQueue(AI_INBOX_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1_000 },
    removeOnComplete: { count: 2_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const aiDecisionQueue = createLazyQueue(AI_DECISION_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3_000 },
    removeOnComplete: { count: 500, age: 24 * 60 * 60 },
    removeOnFail: { count: 200, age: 7 * 24 * 60 * 60 },
  },
});

export const campaignLaunchQueue = createLazyQueue(CAMPAIGN_LAUNCH_QUEUE, {
  get connection(): ConnectionOptions {
    // Use the same URL-aware Redis client as the campaign launch worker.
    return getBullConnection() as unknown as ConnectionOptions;
  },
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 30 * 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 30 * 24 * 60 * 60 },
  },
}) as Queue<CampaignLaunchJobData>;

export const outreachQueue = createLazyQueue(OUTREACH_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

export const newsletterQueue = createLazyQueue(NEWSLETTER_QUEUE, {
  connection: connectionOpts,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
  },
});

// ── Job payload types ──────────────────────────────────────────────────────

export interface ScoringCalculateLeadJob {
  leadId: string;
}

export interface ScoringRecalculateAllJob {
  /** Optional soft cap for batch runs; undefined = process all leads. */
  limit?: number;
}

export interface AssignmentRoundRobinJob {
  leadId: string;
  /** Score + classification captured at enqueue time so the worker can decide
   *  whether to re-validate against `assignment_threshold` even if config
   *  changes between enqueue and process. */
  score: number;
  classification: 'hot' | 'warm' | 'cold';
}

// ── Sprint 3 Outreach Job Payloads ──────────────────────────────────────────

// ── Report Export Job Payload ─────────────────────────────────────────────

export interface ReportExportJob {
  reportType: string;
  format: 'csv' | 'xlsx' | 'pdf';
  filters?: Record<string, unknown>;
  actorId: string;
  actorRole: string;
}

export interface OutreachDispatchJob {
  leadId: string;
  campaignId: string;
  sequenceId: string;
  stepNumber: number;
  channel: 'whatsapp' | 'email' | 'sms' | 'phone_call';
  templateId: string;
  /** If true, the worker simulates a successful dispatch without calling
   *  live APIs (for Sprint 3 pre-credential testing). */
  mockMode: boolean;
  aiPersonalizationEnabled?: boolean;
  /**
   * Opaque durable execution id (campaign_step_executions.dedupe_key).
   * Present only on the durable path; the worker must claim the row before
   * sending. Absent on legacy jobs, which keep the previous behavior.
   */
  executionId?: string;
  /** Scheduling generation — stale generations exit without sending. */
  generation?: number;
}

export interface OutreachFollowUpJob {
  leadId: string;
  campaignId: string;
  sequenceId: string;
  previousStepNumber: number;
  nextStepNumber: number;
  delayHours: number;
  mockMode: boolean;
  aiPersonalizationEnabled?: boolean;
}

export interface ScraperRunJob {
  configId: string;
  triggeredBy: string;
  /** Pre-created log row to write results into. Absent for scheduled
   *  (cron-triggered) runs, which create their own log row when the job
   *  actually executes. */
  logId?: string;
}

// ── Phase 2 AI Job Payloads ───────────────────────────────────────────────

export interface AiResearchLeadJob {
  leadId: string;
  /** Re-research even if a profile already exists (e.g. after new inbound data). */
  force?: boolean;
}

export interface AiClassifyReplyJob {
  leadId: string;
  channel: 'whatsapp' | 'email' | 'sms';
  messageText: string;
  /** External message ID from the provider (wam:xxx, tw:xxx, sg:xxx). */
  externalMessageId?: string;
}

export type AiInboxItemType =
  | 'approve_response'
  | 'urgent_reply'
  | 'pricing_inquiry'
  | 'campaign_review'
  | 'lead_handoff'
  | 'objection_review';

export interface AiCreateInboxItemJob {
  assignedTo: string;
  leadId?: string;
  campaignId?: string;
  itemType: AiInboxItemType;
  title: string;
  summary?: string;
  urgencyScore: number;
  aiDraftResponse?: string;
  aiDraftConfidence?: number;
  expiresInHours?: number;
}

export interface AiGenerateCampaignBriefJob {
  campaignId: string;
  triggeredBy: string;
}

export interface AiDecisionLeadJob {
  leadId: string;
  force?: boolean;
  context?: Record<string, unknown>;
}

export type AiEventJob = {
  event: AIDomainEvent['type'];
  payload: AIDomainEvent['payload'];
  enqueuedAt: string;
};

export type LeadEventType =
  | 'lead.created'
  | 'lead.updated'
  | 'lead.tag_added'
  | 'form.submitted'
  | 'message.event'
  | 'booking.created'
  | 'booking.cancelled'
  | 'lead.scored'
  | 'lead.stage_moved'
  | 'lead.assigned'
  | 'lead.status_changed'
  | 'lead.reply.received'; // Phase 2 — inbound message from any channel

export interface OutboxPublishJob {
  outboxEventId: string;
}

export interface WorkflowExecuteEnrollmentJob {
  enrollmentId: string;
}

export interface LeadEventJob {
  event: LeadEventType;
  leadId: string;
  payload: Record<string, unknown>;
  /** Stable BullMQ job ID, copied by the event worker for workflow dedupe. */
  eventId?: string;
}

export interface OutreachSendAiReplyJob {
  leadId: string;
  /** Null when the lead isn't tied to an active campaign at reply time. */
  campaignId: string | null;
  channel: 'whatsapp' | 'email' | 'sms';
  /** AI-drafted free-text reply body — not template-driven. */
  body: string;
  agentActionId?: string;
}

export interface OutreachStopCheckJob {
  leadId: string;
  campaignId: string;
  /** Stop rules to evaluate (e.g. max_messages, replied, opted_out). */
  rules: Array<{
    type: 'max_messages' | 'replied' | 'opted_out' | 'paused' | 'won' | 'lost' | 'no_engagement';
    value?: unknown;
  }>;
}

export type JobData =
  | { name: typeof SCORING_CALCULATE_LEAD; data: ScoringCalculateLeadJob }
  | { name: typeof SCORING_RECALCULATE_ALL; data: ScoringRecalculateAllJob }
  | { name: typeof ASSIGNMENT_ROUND_ROBIN; data: AssignmentRoundRobinJob }
  | { name: typeof OUTREACH_DISPATCH; data: OutreachDispatchJob }
  | { name: typeof OUTREACH_FOLLOW_UP; data: OutreachFollowUpJob }
  | { name: typeof OUTREACH_STOP_CHECK; data: OutreachStopCheckJob }
  | { name: typeof OUTREACH_SEND_AI_REPLY; data: OutreachSendAiReplyJob }
  | { name: typeof REPORT_EXPORT; data: ReportExportJob }
  | { name: typeof SCRAPER_RUN; data: ScraperRunJob }
  | { name: typeof NEWSLETTER_BROADCAST; data: NewsletterBroadcastJob }
  | { name: typeof NEWSLETTER_AUTOMATED_DIGEST; data: NewsletterAutomatedDigestJob }
  | { name: typeof OUTBOX_PUBLISH; data: OutboxPublishJob }
  | { name: typeof WORKFLOW_EXECUTE_ENROLLMENT; data: WorkflowExecuteEnrollmentJob };

export interface NewsletterBroadcastJob {
  subject: string;
  htmlBody: string;
  previewText?: string;
  topics?: string[];
  frequency?: 'daily' | 'weekly' | 'monthly';
  /** Frequency list for automated sends (e.g. digest targets daily + weekly). */
  frequencies?: Array<'daily' | 'weekly' | 'monthly'>;
  /** Canonical UTC ISO instant the job should run at (queue delay source). */
  scheduledAt?: string;
  /** Original wall-clock input for display/audit. */
  scheduledAtLocal?: string;
  timezone?: string;
  idempotencyKey?: string;
  templateId?: string;
  broadcastRecordId?: string;
  /** Targeted retry: only these subscriber ids are (re)processed. */
  recipientIds?: string[];
  /** Uncertain recipients explicitly approved by the operator for a risky retry. */
  uncertainRecipientIds?: string[];
  /** When set, this job retries failures of an earlier broadcast. */
  retryOf?: string;
}

export interface NewsletterAutomatedDigestJob {
  // Empty or configurable rules for digest creation
}

export async function enqueueScoringCalculate(leadId: string): Promise<void> {
  await scoringQueue.add(SCORING_CALCULATE_LEAD, { leadId });
}

/**
 * Enqueue a round-robin assignment for a lead. Idempotent: callers should not
 * enqueue if the lead already has an active assignment (enforced in the
 * service layer as a defence in depth).
 */
export async function enqueueAssignment(payload: AssignmentRoundRobinJob): Promise<void> {
  await assignmentQueue.add(ASSIGNMENT_ROUND_ROBIN, payload);
}

// ── Sprint 3 Outreach Enqueue Helpers ──────────────────────────────────────

export async function enqueueReportExport(payload: ReportExportJob): Promise<string> {
  const job = await reportsQueue.add(REPORT_EXPORT, payload);
  return job.id as string;
}

function outreachJobId(
  kind: 'dispatch' | 'follow-up' | 'stop-check',
  payload: { campaignId: string; leadId: string; stepNumber?: number; nextStepNumber?: number },
): string {
  const step = payload.stepNumber ?? payload.nextStepNumber ?? 0;
  return `outreach-${kind}-${payload.campaignId}-${payload.leadId}-step-${step}`;
}

/**
 * Stable BullMQ transport ID for a durable execution.
 *
 * The installed BullMQ validator rejects custom IDs containing ':' (unless
 * they split into exactly 3 parts), so the colon-joined execution identity
 * can never travel as the job ID. This maps it to `exec-<sha256 hex>`
 * (fixed length, no colons, never integer-like). The full execution key
 * stays in job data, where no such restriction applies, and stable IDs keep
 * BullMQ's own dedupe from double-enqueueing republished intents.
 */
export function buildTransportJobId(dedupeKey: string): string {
  const digest = createHash('sha256').update(dedupeKey, 'utf8').digest('hex').slice(0, 32);
  return `exec-${digest}`;
}

export async function enqueueOutreachDispatch(
  payload: OutreachDispatchJob,
  opts?: { jobIdSuffix?: string; delayMs?: number },
): Promise<string> {
  // Default jobId is deterministic per (campaign, lead, step) so a campaign
  // launch can be safely re-run without double-enqueueing a step that's
  // already in flight or completed. Retries need a *distinct* id — reusing
  // the original id would make BullMQ silently return the old completed/failed
  // job instead of dispatching again — so callers doing a manual retry must
  // pass a unique `jobIdSuffix`.
  const baseId = outreachJobId('dispatch', payload);
  const jobId = opts?.jobIdSuffix ? `${baseId}-${opts.jobIdSuffix}` : baseId;
  const job = await outreachQueue.add(OUTREACH_DISPATCH, payload, {
    jobId,
    ...(opts?.delayMs && opts.delayMs > 0 ? { delay: opts.delayMs } : {}),
  });
  return job.id as string;
}

/**
 * Look up a dispatch transport job by its full BullMQ job ID. Used by
 * recovery to distinguish live jobs (waiting/delayed/active — leave alone)
 * from retained terminal records (completed/failed — safe to remove and
 * republish). Returns null when no record exists.
 */
export async function getOutreachDispatchJob(jobId: string): Promise<{
  state: string;
  remove: () => Promise<void>;
} | null> {
  const job = await outreachQueue.getJob(jobId);
  if (!job) return null;
  return {
    state: await job.getState(),
    remove: async (): Promise<void> => {
      await job.remove().catch(() => undefined);
    },
  };
}

export async function enqueueOutreachFollowUp(payload: OutreachFollowUpJob): Promise<void> {
  await outreachQueue.add(OUTREACH_FOLLOW_UP, payload, {
    delay: payload.delayHours * 60 * 60 * 1000,
    jobId: outreachJobId('follow-up', payload),
  });
}

export async function enqueueScraperRun(payload: ScraperRunJob): Promise<string> {
  // Key the job on the log id so a double-clicked "Run Now" enqueues once
  // instead of starting two concurrent crawls of the same target — which
  // doubles the request rate against a site we are already rate-limiting
  // ourselves for, and leaves two 'running' rows in the UI.
  //
  // Scheduled (cron) runs carry no logId; those are already deduplicated by
  // the repeatable job's own key in scraper.scheduler.ts.
  const job = await scraperQueue.add(
    SCRAPER_RUN,
    payload,
    payload.logId ? { jobId: `scraper-run-${payload.logId}` } : undefined,
  );
  return job.id as string;
}

export async function enqueueLeadEvent(payload: LeadEventJob): Promise<void> {
  await leadEventsQueue.add(
    LEAD_EVENT,
    payload,
    payload.eventId ? { jobId: `lead-event-${payload.eventId}` } : undefined,
  );
}

/**
 * Enqueue a stable delivery job for an already-persisted outbox row. The
 * database remains the source of truth; the event id makes retries and
 * duplicate scheduling idempotent at the BullMQ boundary.
 */
export async function enqueueOutboxPublish(
  payload: OutboxPublishJob,
  opts?: { jobIdSuffix?: string },
): Promise<void> {
  const suffix = opts?.jobIdSuffix ? `-${opts.jobIdSuffix}` : '';
  await outboxQueue.add(OUTBOX_PUBLISH, payload, {
    jobId: `outbox-publish-${payload.outboxEventId}${suffix}`,
  });
}

export async function enqueueWorkflowExecution(
  payload: WorkflowExecuteEnrollmentJob,
  opts?: { jobIdSuffix?: string },
): Promise<void> {
  const suffix = opts?.jobIdSuffix ? `-${opts.jobIdSuffix}` : '';
  await workflowQueue.add(WORKFLOW_EXECUTE_ENROLLMENT, payload, {
    jobId: `workflow-enrollment-${payload.enrollmentId}${suffix}`,
  });
}

export async function enqueueAiResearch(payload: AiResearchLeadJob): Promise<void> {
  await aiResearchQueue.add(AI_RESEARCH_LEAD, payload, {
    jobId: `ai-research-${payload.leadId}${payload.force ? '-force' : ''}`,
  });
}

export async function enqueueAiClassifyReply(payload: AiClassifyReplyJob): Promise<void> {
  await aiReplyQueue.add(AI_CLASSIFY_REPLY, payload);
}

export async function enqueueAiCreateInboxItem(payload: AiCreateInboxItemJob): Promise<void> {
  await aiInboxQueue.add(AI_CREATE_INBOX_ITEM, payload);
}

export async function enqueueAiCampaignBrief(payload: AiGenerateCampaignBriefJob): Promise<void> {
  await aiCampaignQueue.add(AI_CAMPAIGN_BRIEF, payload, {
    jobId: `ai-brief-${payload.campaignId}`,
  });
}

export async function enqueueAiDecision(payload: AiDecisionLeadJob): Promise<void> {
  await aiDecisionQueue.add(AI_DECISION_LEAD, payload, {
    jobId: `ai-decision-${payload.leadId}${payload.force ? '-force' : ''}`,
  });
}

export async function enqueueOutreachSendAiReply(payload: OutreachSendAiReplyJob): Promise<void> {
  await outreachQueue.add(OUTREACH_SEND_AI_REPLY, payload);
}

export async function enqueueOutreachStopCheck(payload: OutreachStopCheckJob): Promise<void> {
  await outreachQueue.add(OUTREACH_STOP_CHECK, payload, {
    jobId: outreachJobId('stop-check', payload),
  });
}

export async function enqueueNewsletterBroadcast(
  payload: NewsletterBroadcastJob,
): Promise<string | undefined> {
  const opts: { jobId?: string; delay?: number } = {};
  // Idempotency: retries / double-clicks with the same key dedupe instead of
  // sending twice. Without a key each call enqueues a distinct broadcast.
  if (payload.idempotencyKey) {
    opts.jobId = newsletterBroadcastJobId(payload.idempotencyKey);
  }
  // Scheduling: delay the job until scheduledAt (explicit timezone is stored
  // on the payload for display; the delay is computed in UTC here).
  if (payload.scheduledAt) {
    const at = Date.parse(payload.scheduledAt);
    if (Number.isFinite(at)) {
      const delay = at - Date.now();
      if (delay > 0) opts.delay = delay;
    }
  }
  const job = await newsletterQueue.add(
    NEWSLETTER_BROADCAST,
    payload,
    Object.keys(opts).length > 0 ? opts : undefined,
  );
  return job.id;
}

export async function toggleNewsletterAutomatedDigest(enabled: boolean): Promise<void> {
  if (enabled) {
    // Remove any stale repeatable before re-adding so repeated "enable"
    // clicks do not stack duplicate Friday schedules.
    try {
      const repeatableJobs = await newsletterQueue.getRepeatableJobs();
      for (const job of repeatableJobs) {
        if (job.name === NEWSLETTER_AUTOMATED_DIGEST) {
          await newsletterQueue.removeRepeatableByKey(job.key);
        }
      }
    } catch {
      // Best-effort cleanup; the add below is authoritative.
    }
    await newsletterQueue.add(
      NEWSLETTER_AUTOMATED_DIGEST,
      {},
      { repeat: { pattern: '0 9 * * 5' } }, // Every Friday at 9 AM UTC
    );
  } else {
    const repeatableJobs = await newsletterQueue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.name === NEWSLETTER_AUTOMATED_DIGEST) {
        await newsletterQueue.removeRepeatableByKey(job.key);
      }
    }
  }
}

export async function cancelPendingOutreachJobs(filter: {
  leadId?: string;
  campaignId?: string;
}): Promise<number> {
  const jobs = await outreachQueue.getJobs([
    'waiting',
    'delayed',
    'prioritized',
    'waiting-children',
  ]);
  let removed = 0;
  for (const job of jobs) {
    const data = job.data as Partial<
      OutreachDispatchJob & OutreachFollowUpJob & OutreachStopCheckJob
    >;
    if (filter.leadId && data.leadId !== filter.leadId) continue;
    if (filter.campaignId && data.campaignId !== filter.campaignId) continue;
    try {
      await job.remove();
      removed += 1;
    } catch (err) {
      logger.warn('Failed to remove pending outreach job', {
        jobId: job.id,
        leadId: data.leadId,
        campaignId: data.campaignId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return removed;
}

/** Test helper — does not call Redis. */
export function _resetBullConnectionForTests(): void {
  bullConnection = null;
}
