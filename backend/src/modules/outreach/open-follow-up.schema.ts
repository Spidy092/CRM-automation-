import { z } from 'zod';

export const openFollowUpParams = z.object({ id: z.string().uuid() });
export const openFollowUpInput = z.object({
  channel: z.enum(['email', 'sms']),
  templateId: z.string().uuid(),
  delayHours: z.number().int().min(0).max(720),
  includePast: z.boolean(),
});

export type OpenFollowUpInput = z.infer<typeof openFollowUpInput>;
