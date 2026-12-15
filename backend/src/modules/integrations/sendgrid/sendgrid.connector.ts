import { readFile } from 'fs/promises';
import { z } from 'zod';
import { decryptJson } from '../../../shared/utils/encryption';
import { AppError } from '../../../shared/middleware/errorHandler';
import { findByName } from '../integrations.repository';
import { findCredentialsById } from '../integrations.repository';
import { loggedFetch, type ConnectorResult } from '../connector.base';
import { logger } from '../../../shared/utils/logger';
import { emailHtmlToText } from '../emailContent';
import { replyToEmailSchema } from '../integrations.schema';

/**
 * SendGrid v3 Mail Send connector.
 *
 * Auth: Bearer API key (sg. ...) in `Authorization` header.
 * Credentials shape:
 *   { apiKey: string, fromEmail: string, replyToEmail?: string, fromName?: string }
 *
 * Vendor docs (verified 2026-06):
 *   Send mail: POST https://api.sendgrid.com/v3/mail/send
 *   Auth     : Authorization: Bearer <SG.xxxxxxxx>
 *   Webhooks : POST events delivered to a configured endpoint — verified via
 *              a shared "Event Webhook Secret" using ECDSA signature in
 *              `X-Twilio-Email-Event-Webhook-Signature` and timestamp in
 *              `X-Twilio-Email-Event-Webhook-Timestamp`. We verify that
 *              header + timestamp + raw body via the shared secret.
 */

export const SENDGRID_PROVIDER_NAME = 'sendgrid';

export const sendgridCredentialsSchema = z
  .object({
    apiKey: z
      .string()
      .regex(/^SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}$/, 'apiKey must look like SG.xxxxx'),
    fromEmail: z.string().email('fromEmail must be a valid email'),
    replyToEmail: replyToEmailSchema,
    fromName: z.string().max(120).optional(),
  })
  .strict();

export type SendgridCredentials = z.infer<typeof sendgridCredentialsSchema>;

export interface SendEmailAttachment {
  filename: string;
  mimeType: string;
  storagePath: string;
}

export interface SendEmailInput {
  leadId: string;
  logId?: string;
  campaignId?: string | null;
  to: string;
  subject: string;
  htmlBody: string;
  textBody?: string;
  fromEmail?: string;
  fromName?: string;
  useConfiguredReplyTo?: boolean;
  attachments?: SendEmailAttachment[];
}

export interface SendEmailOutput {
  externalId: string | undefined;
  latencyMs: number;
}

export async function loadCredentials(providedCredentials?: unknown): Promise<SendgridCredentials> {
  let parsed: unknown = providedCredentials;

  if (providedCredentials === undefined) {
    const row = await findByName(SENDGRID_PROVIDER_NAME);
    if (!row) throw new AppError('SendGrid integration not configured', 404);
    const enc = await findCredentialsById(row.id);
    if (!enc) throw new AppError('SendGrid credentials not set', 422);

    try {
      parsed = decryptJson<unknown>(enc);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      throw new AppError(`SendGrid credential decryption failed: ${message}`, 422);
    }
  }
  const result = sendgridCredentialsSchema.safeParse(parsed);
  if (!result.success) {
    throw new AppError(
      `SendGrid credentials invalid: ${result.error.errors.map((e) => e.message).join(', ')}`,
      422,
    );
  }
  return result.data;
}

export async function sendEmail(input: SendEmailInput): Promise<ConnectorResult<SendEmailOutput>> {
  const creds = await loadCredentials();
  const url = 'https://api.sendgrid.com/v3/mail/send';

  // SendGrid attachments are sent as base64 content, not a URL — read each
  // file from local disk;
  // a missing file blocks the send so selected attachments are never silently omitted.
  const attachments = input.attachments
    ? await Promise.all(
        input.attachments.map(async (a) => {
          try {
            const content = await readFile(a.storagePath);
            return {
              content: content.toString('base64'),
              filename: a.filename,
              type: a.mimeType,
              disposition: 'attachment',
            };
          } catch (err) {
            logger.warn('SendGrid: failed to read attachment, blocking send', {
              lead_id: input.leadId,
              campaign_id: input.campaignId,
              filename: a.filename,
              error: (err as Error).message,
            });
            return null;
          }
        }),
      )
    : undefined;

  if (attachments?.some((attachment) => attachment === null)) {
    return {
      ok: false,
      status: 422,
      error: 'Email not sent: an attachment could not be read. Re-upload the file and retry.',
      latencyMs: 0,
      retryable: false,
    };
  }

  const body = {
    personalizations: [
      {
        to: [{ email: input.to }],
        ...(input.logId && { custom_args: { crm_outreach_log_id: input.logId } }),
      },
    ],
    from: { email: input.fromEmail ?? creds.fromEmail, name: input.fromName ?? creds.fromName },
    ...((input.campaignId || input.useConfiguredReplyTo) && creds.replyToEmail
      ? { reply_to: { email: creds.replyToEmail } }
      : {}),
    subject: input.subject,
    content: [
      { type: 'text/plain', value: input.textBody ?? emailHtmlToText(input.htmlBody) },
      { type: 'text/html', value: input.htmlBody },
    ],
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  };

  const res = await loggedFetch<unknown>(
    url,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    {
      channel: 'sendgrid',
      leadId: input.leadId,
      campaignId: input.campaignId,
      context: { to_domain: input.to.split('@')[1] ?? 'unknown' },
    },
  );

  if (!res.ok) return res;
  return {
    ok: true,
    status: res.status,
    data: { externalId: res.externalId, latencyMs: res.latencyMs },
    externalId: res.externalId,
    latencyMs: res.latencyMs,
  };
}

export async function testConnection(
  creds: SendgridCredentials,
): Promise<{ ok: boolean; error?: string; latencyMs: number }> {
  const start = Date.now();
  try {
    const res = await fetch('https://api.sendgrid.com/v3/scopes', {
      headers: {
        authorization: `Bearer ${creds.apiKey}`,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      return { ok: true, latencyMs: Date.now() - start };
    }

    // Attempt to parse error
    let errorMessage = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { errors?: Array<{ message: string }> };
      if (body.errors && body.errors.length > 0) {
        errorMessage = body.errors.map((e) => e.message).join(', ');
      }
    } catch {
      // Ignore JSON parse error
    }

    return { ok: false, error: errorMessage, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unknown SendGrid error',
      latencyMs: Date.now() - start,
    };
  }
}
