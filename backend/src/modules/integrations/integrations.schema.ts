import { z } from 'zod';

export const integrationIdParamSchema = z.object({
  id: z.string().uuid('Integration id must be a valid UUID'),
});

export const replyToEmailSchema = z.string().trim().email().or(z.literal('')).optional();

/**
 * Each vendor has its own credential shape. We accept any non-empty object
 * here and let the connector (added in Sprint 3b — S3-07/08/09) validate
 * vendor-specific required keys.
 */
export const integrationCredentialsSchema = z
  .record(z.unknown())
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'credentials object must contain at least one field',
  })
  .refine((obj) => replyToEmailSchema.safeParse(obj.replyToEmail).success, {
    message: 'Reply-To Email must be a valid email address or empty',
    path: ['replyToEmail'],
  });

export const updateIntegrationSchema = z
  .object({
    is_enabled: z.boolean().optional(),
    credentials: integrationCredentialsSchema.nullable().optional(),
  })
  .refine((data) => data.is_enabled !== undefined || data.credentials !== undefined, {
    message: 'Provide at least one of: is_enabled, credentials',
  });

export type UpdateIntegrationInput = z.infer<typeof updateIntegrationSchema>;

/** Optional draft credentials used by the setup wizard's pre-save test. */
export const testIntegrationSchema = z
  .object({
    credentials: integrationCredentialsSchema.optional(),
  })
  .strict();

export type TestIntegrationInput = z.infer<typeof testIntegrationSchema>;
