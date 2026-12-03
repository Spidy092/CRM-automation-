import { z } from 'zod';
import { whatsAppTemplateButtons } from '../integrations/whatsapp/whatsapp-template-buttons';

export const metaTemplateId = z.string().regex(/^\d{1,30}$/);
export const metaMediaFormat = z.enum(['IMAGE', 'DOCUMENT', 'VIDEO']);
export type MetaMediaFormat = z.infer<typeof metaMediaFormat>;
const fixedText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !text.includes('{{'), {
      message: 'Template variables are not supported in this editor.',
    });

export const metaTemplateContentSchema = z
  .object({
    header: fixedText(60).optional(),
    headerFormat: metaMediaFormat.optional(),
    body: fixedText(1024).refine(Boolean, 'Enter the template body.'),
    footer: fixedText(60).optional(),
    buttons: whatsAppTemplateButtons.optional(),
  })
  .strict();

export const createMetaTemplateSchema = metaTemplateContentSchema.extend({
  name: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[a-z0-9_]+$/),
  language: z
    .string()
    .min(2)
    .max(24)
    .regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
  category: z.enum(['UTILITY', 'MARKETING']),
});

const webhookId = z.union([
  metaTemplateId,
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
]);

export const metaTemplateWebhookSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.unknown()),
});

export const metaTemplateWebhookEntrySchema = z.object({
  id: metaTemplateId,
  time: z.number().int().positive().max(9_999_999_999),
  changes: z.array(z.unknown()),
});

export const metaTemplateWebhookChangeSchema = z.object({
  field: z.literal('message_template_status_update'),
  value: z.unknown(),
});

export const metaTemplateReviewSchema = z.object({
  message_template_id: webhookId,
  event: z.string().regex(/^[A-Z_]{1,50}$/),
  reason: z.string().max(1000).nullish(),
  rejection_info: z
    .object({
      reason: z.string().max(2000).optional(),
      recommendation: z.string().max(2000).optional(),
    })
    .nullish(),
});

export type MetaTemplateContent = z.infer<typeof metaTemplateContentSchema>;
export type NewMetaTemplate = z.infer<typeof createMetaTemplateSchema>;
