import { z } from 'zod';
import { logger } from '../../shared/utils/logger';
import { recordEmailConversion } from './email-attribution.repository';

const conversionQuery = z.object({
  crm_ref: z.string().uuid().optional(),
  crm_request: z.string().uuid().optional(),
});

export async function captureEmailConversion(
  kind: 'form' | 'booking',
  conversionId: string,
  email: string | undefined,
  query: unknown,
): Promise<void> {
  const parsed = conversionQuery.safeParse(query);
  if (!parsed.success) return;
  try {
    await recordEmailConversion({
      kind,
      conversionId,
      requestId: parsed.data.crm_request ?? conversionId,
      reference: parsed.data.crm_ref,
      email,
    });
  } catch {
    logger.warn('Email conversion attribution unavailable', { kind });
  }
}
