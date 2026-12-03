/**
 * Zod schemas for the outreach module.
 *
 * Conventions (per AGENTS.md Input Validation Rules):
 *   • Every request body / query / param is validated here.
 *   • Request and response types are inferred via `z.infer` — never duplicated.
 *   • UUID strings use `.uuid()`; ISO 8601 timestamps use `.datetime()`.
 *
 * The phone_call branch is intentionally a first-class value in the channel
 * enum (PRD §6.1: WhatsApp → Email → SMS → Phone Call). It never auto-sends.
 */
import { z } from 'zod';
import { MessageChannel } from '../../shared/types';

/** Opaque capability token; never accepts a client-supplied lead identifier. */
export const unsubscribeOutreachSchema = z
  .object({
    token: z.string().regex(/^[a-f0-9]{64}$/),
    reason: z.enum(['not_relevant', 'too_frequent', 'not_requested', 'other']).optional(),
  })
  .strict();

// ── Shared enums ────────────────────────────────────────────────────────────

const channelEnum = z.enum(['whatsapp', 'email', 'sms', 'phone_call']) as z.ZodEnum<
  [MessageChannel, ...MessageChannel[]]
>;

// ── Sequences ──────────────────────────────────────────────────────────────

export const sequenceIdParamSchema = z.object({
  id: z.string().uuid('Sequence id must be a valid UUID'),
});

export const sequenceStepSchema = z.object({
  stepNumber: z.number().int().min(1),
  channel: channelEnum,
  delayHours: z
    .number()
    .int()
    .min(0)
    .max(24 * 30), // capped at ~30 days
  templateId: z.string().uuid(),
});

/**
 * The worker advances by step number, so accepting duplicate or gapped numbers
 * would make a persisted sequence ambiguous (or strand a follow-up forever).
 * Keep the invariant at the API boundary; the editor already emits 1..N.
 */
const sequenceStepsSchema = z
  .array(sequenceStepSchema)
  .min(1, 'At least one step is required')
  .superRefine((steps, ctx) => {
    const numbers = steps.map((step) => step.stepNumber);
    const unique = new Set(numbers);
    if (unique.size !== numbers.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stepNumber'],
        message: 'Step numbers must be unique.',
      });
    }

    const expected = [...numbers].sort((a, b) => a - b);
    if (expected.some((number, index) => number !== index + 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stepNumber'],
        message: 'Step numbers must be contiguous and start at 1.',
      });
    }
  });

export const createSequenceSchema = z.object({
  name: z.string().min(1, 'name is required').max(255),
  description: z.string().max(1000).optional().nullable(),
  is_active: z.boolean().optional().default(true),
  steps: sequenceStepsSchema,
});

export const updateSequenceSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(1000).optional().nullable(),
  is_active: z.boolean().optional(),
  steps: sequenceStepsSchema.optional(),
});

export const listSequencesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

// ── Logs / timeline ────────────────────────────────────────────────────────

export const leadIdParamSchema = z.object({
  leadId: z.string().uuid('Lead id must be a valid UUID'),
});

export const listLogsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.string().optional(),
  channel: channelEnum.optional(),
  status: z.string().optional(),
});

// ── Tasks ──────────────────────────────────────────────────────────────────

export const createTaskSchema = z.object({
  leadId: z.string().uuid(),
  campaignId: z.string().uuid().optional().nullable(),
  sequenceId: z.string().uuid().optional().nullable(),
  stepNumber: z.number().int().optional().nullable(),
  assignedTo: z.string().uuid().optional().nullable(),
  type: z.enum(['phone_call', 'follow_up', 'meeting_prep', 'other']),
  title: z.string().min(1).max(255),
  description: z.string().optional().nullable(),
  dueAt: z.string().datetime().optional().nullable(),
});

export const updateTaskSchema = z.object({
  assignedTo: z.string().uuid().optional().nullable(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']).optional(),
  dueAt: z.string().datetime().optional().nullable(),
  title: z.string().min(1).max(255).optional(),
  description: z.string().optional().nullable(),
});

export const taskIdParamSchema = z.object({
  id: z.string().uuid('Task id must be a valid UUID'),
});

export const listTasksQuerySchema = z.object({
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']).optional(),
  assignedTo: z.enum(['me']).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

/**
 * Ad-hoc single-lead send, decoupled from any campaign/sequence — the
 * "quick response" action on the lead detail page. Unlike `manualSendSchema`
 * this never re-triggers a sequence step; it fires once and logs a
 * campaign_id-less outreach_logs row.
 */
export const quickSendSchema = z
  .object({
    channel: channelEnum,
    templateId: z.string().uuid().optional(),
    body: z.string().trim().min(1, 'Message body is required').max(10_000).optional(),
    subject: z.string().trim().max(500).optional(),
    metaTemplate: z
      .object({
        name: z
          .string()
          .max(512)
          .regex(/^[a-z0-9_]+$/),
        language: z
          .string()
          .max(24)
          .regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
        recipientHasOptedIn: z.literal(true),
        headerImageFileId: z.string().uuid().optional(),
      })
      .strict()
      .optional(),
  })
  .superRefine((input, ctx) => {
    if (input.metaTemplate) {
      if (input.channel !== 'whatsapp' || input.templateId || input.body || input.subject) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['metaTemplate'],
          message: 'Send a Meta template by itself on the WhatsApp channel.',
        });
      }
      return;
    }
    if (!input.templateId && !input.body) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['body'],
        message: 'Provide an approved template or a custom message body.',
      });
    }

    if (!input.templateId && input.channel === 'email' && !input.subject) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['subject'],
        message: 'Email subject is required for custom messages.',
      });
    }
  });

export const manualSendSchema = z.object({
  leadId: z.string().uuid(),
  campaignId: z.string().uuid(),
  sequenceId: z.string().uuid(),
  stepNumber: z.number().int().min(1),
  channel: channelEnum,
  templateId: z.string().uuid(),
  mockMode: z.boolean().optional().default(false),
});

// ── Campaign launch ────────────────────────────────────────────────────────

/**
 * Triggered by the campaigns service (or admin) when a campaign goes live.
 * Enqueues the first step for every joined lead — but step 1 is also re-enqueued
 * here for manual re-launch / re-test.
 */
export const launchCampaignSchema = z.object({
  campaignId: z.string().uuid(),
  sequenceId: z.string().uuid(),
  mockMode: z.boolean().optional().default(false),
});

// ── Inferred request types ─────────────────────────────────────────────────

export type CreateSequenceInput = z.infer<typeof createSequenceSchema>;
export type UpdateSequenceInput = z.infer<typeof updateSequenceSchema>;
export type SequenceStepInput = z.infer<typeof sequenceStepSchema>;
export type ListLogsQuery = z.infer<typeof listLogsQuerySchema>;
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
export type ManualSendInput = z.infer<typeof manualSendSchema>;
export type QuickSendInput = z.infer<typeof quickSendSchema>;
export type LaunchCampaignInput = z.infer<typeof launchCampaignSchema>;
