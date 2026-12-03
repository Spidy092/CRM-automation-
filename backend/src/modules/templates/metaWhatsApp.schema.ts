import { z } from 'zod';
import { whatsAppTemplateButtons } from '../integrations/whatsapp/whatsapp-template-buttons';
import {
  META_LEAD_VARIABLES,
  metaBodyVariables,
} from '../integrations/whatsapp/whatsapp-template-variables';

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

const metaTemplateContent = z
  .object({
    header: fixedText(60).optional(),
    headerFormat: metaMediaFormat.optional(),
    body: z
      .string()
      .trim()
      .min(1, 'Enter the template body.')
      .max(1024)
      .refine(
        (body) => metaBodyVariables(body) !== null,
        'Use each supported lead variable once in the message body.',
      ),
    variableExamples: z.record(z.enum(META_LEAD_VARIABLES), fixedText(255)).optional(),
    footer: fixedText(60).optional(),
    buttons: whatsAppTemplateButtons.optional(),
  })
  .strict();

const hasVariableExamples = (input: z.infer<typeof metaTemplateContent>): boolean =>
  metaBodyVariables(input.body)?.every((name) => !!input.variableExamples?.[name]) ?? true;
const requiredExample = {
  path: ['variableExamples'],
  message: 'Enter a sample value for each variable for Meta review.',
};

export const metaTemplateContentSchema = metaTemplateContent.refine(
  hasVariableExamples,
  requiredExample,
);

export const createMetaTemplateSchema = metaTemplateContent
  .extend({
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
  })
  .refine(hasVariableExamples, requiredExample);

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

export const linkMetaWhatsAppTemplateSchema = z
  .object({
    name: z
      .string()
      .max(512)
      .regex(/^[a-z0-9_]+$/),
    language: z
      .string()
      .max(24)
      .regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
    headerImageFileId: z.string().uuid().optional(),
  })
  .strict();
