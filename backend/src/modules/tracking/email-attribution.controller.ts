import { prepareTrackedEmailLinks } from './email-link-tracking';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { sendSuccess } from '../../shared/utils/response';
import { getEmailAttributionReport } from './email-attribution.repository';

const reportParams = z.object({ id: z.string().uuid() });
const tag = z.string().max(256).optional();
const reportQuery = z
  .object({
    from: z.string().date().optional(),
    to: z.string().date().optional(),
    source: tag,
    medium: tag,
    campaign: tag,
    content: tag,
  })
  .refine(({ from, to }) => !from || !to || from <= to, 'Start date must precede end date');

export async function campaignAttributionHandler(req: Request, res: Response): Promise<void> {
  const { id } = reportParams.parse(req.params);
  sendSuccess(res, await getEmailAttributionReport('campaign', id, reportQuery.parse(req.query)));
}

export async function newsletterAttributionHandler(req: Request, res: Response): Promise<void> {
  const { id } = reportParams.parse(req.params);
  sendSuccess(res, await getEmailAttributionReport('newsletter', id, reportQuery.parse(req.query)));
}

const previewBody = z.object({
  kind: z.enum(['campaign', 'newsletter']),
  id: z.string().uuid().optional(),
  label: z.string().max(255),
  html: z.string().max(250_000),
});

export async function emailAttributionPreviewHandler(req: Request, res: Response): Promise<void> {
  const input = previewBody.parse(req.body);
  const { links } = prepareTrackedEmailLinks(input.html, 'https://preview.invalid', {
    id: input.id ?? 'assigned-on-send',
    label: input.label,
    source: input.kind === 'campaign' ? 'crm' : 'newsletter',
  });
  sendSuccess(
    res,
    links
      .slice(0, 100)
      .map(({ position, label, destination }) => ({ position, label, destination })),
  );
}
