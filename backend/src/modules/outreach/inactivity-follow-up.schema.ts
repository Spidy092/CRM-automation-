import { z } from 'zod';
import { openFollowUpInput } from './open-follow-up.schema';

const trigger = z.enum(['no-open', 'no-reply']);
export const inactivityParams = z.object({ id: z.string().uuid(), trigger });
export const inactivityPreviewQuery = z.object({
  delayHours: z.coerce.number().int().min(1).max(720),
  channel: z.enum(['email', 'sms']),
  includePast: z.enum(['true', 'false']).transform((value) => value === 'true'),
});
export const inactivityRuleInput = openFollowUpInput.extend({
  delayHours: z.number().int().min(1).max(720),
});
