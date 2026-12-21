import { z } from 'zod';

export const trackedLinkIdSchema = z.string().uuid();
export const campaignLinkClicksQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export const clickFollowUpParams = z.object({ id: z.string().uuid(), linkId: z.string().uuid() });
