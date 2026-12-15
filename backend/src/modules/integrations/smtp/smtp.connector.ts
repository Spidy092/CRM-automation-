/**
 * SMTP fallback email connector (Nodemailer).
 *
 * Used when SendGrid is not configured or fails. Credentials shape:
 *   { host: string, port: number, secure?: boolean, user: string, pass: string,
 *     fromEmail: string, replyToEmail?: string, fromName?: string }
 *
 * Vendor docs: https://nodemailer.com/about/
 */

import nodemailer from 'nodemailer';
import { z } from 'zod';
import { decryptJson } from '../../../shared/utils/encryption';
import { AppError } from '../../../shared/middleware/errorHandler';
import { findByName, findCredentialsById } from '../integrations.repository';
import { logger } from '../../../shared/utils/logger';
import { emailHtmlToText } from '../emailContent';
import { replyToEmailSchema } from '../integrations.schema';

export const SMTP_PROVIDER_NAME = 'smtp';

export const smtpCredentialsSchema = z
  .object({
    host: z.string().min(1, 'host is required'),
    port: z.preprocess(
      (val) => (typeof val === 'string' ? parseInt(val, 10) : val),
      z.number().int().min(1).max(65535),
    ),
    secure: z
      .preprocess(
        (val) => (typeof val === 'string' ? val === 'true' || val === '1' : val),
        z.boolean(),
      )
      .default(false),
    user: z.string().min(1, 'user is required'),
    pass: z.string().min(1, 'pass is required'),
    fromEmail: z.string().email('fromEmail must be a valid email'),
    replyToEmail: replyToEmailSchema,
    fromName: z.string().max(120).optional(),
    gmailReplyMailbox: z.string().email().optional(),
    gmailClientId: z.string().max(256).optional(),
    gmailClientSecret: z.string().max(512).optional(),
    gmailConnection: z
      .object({
        mailbox: z.string().email(),
        clientId: z.string(),
        refreshToken: z.string().min(1),
        initialHistoryId: z.string().regex(/^\d+$/),
      })
      .optional(),
  })
  .strict();

export type SmtpCredentials = z.infer<typeof smtpCredentialsSchema>;

export interface SendEmailAttachment {
  filename: string;
  mimeType: string;
  storagePath: string;
}

export interface SendEmailInput {
  leadId: string;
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

export type SmtpResult =
  | { ok: true; externalId?: string; latencyMs: number }
  | { ok: false; error: string; retryable: boolean; latencyMs: number };

export async function loadCredentials(providedCredentials?: unknown): Promise<SmtpCredentials> {
  let parsed: unknown = providedCredentials;

  if (providedCredentials === undefined) {
    const row = await findByName(SMTP_PROVIDER_NAME);
    if (!row) throw new AppError('SMTP integration not configured', 404);
    const enc = await findCredentialsById(row.id);
    if (!enc) throw new AppError('SMTP credentials not set', 422);

    try {
      parsed = decryptJson<unknown>(enc);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      throw new AppError(`SMTP credential decryption failed: ${message}`, 422);
    }
  }

  const result = smtpCredentialsSchema.safeParse(parsed);
  if (!result.success) {
    throw new AppError(
      `SMTP credentials invalid: ${result.error.errors.map((e) => e.message).join(', ')}`,
      422,
    );
  }
  return result.data;
}

export async function sendEmail(input: SendEmailInput): Promise<SmtpResult> {
  const start = Date.now();

  let creds: SmtpCredentials;
  try {
    creds = await loadCredentials();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    logger.warn('SMTP loadCredentials failed', {
      channel: 'smtp',
      lead_id: input.leadId,
      campaign_id: input.campaignId,
      error: message,
    });
    return { ok: false, error: message, retryable: false, latencyMs: Date.now() - start };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: creds.host,
      port: creds.port,
      secure: creds.secure,
      auth: { user: creds.user, pass: creds.pass },
    });

    const effectiveFromEmail = input.fromEmail ?? creds.fromEmail;
    const effectiveFromName = input.fromName ?? creds.fromName;

    const info = await transporter.sendMail({
      from: effectiveFromName
        ? `"${effectiveFromName}" <${effectiveFromEmail}>`
        : effectiveFromEmail,
      to: input.to,
      ...((input.campaignId || input.useConfiguredReplyTo) && creds.replyToEmail
        ? { replyTo: creds.replyToEmail }
        : {}),
      subject: input.subject,
      text: input.textBody ?? emailHtmlToText(input.htmlBody),
      html: input.htmlBody,
      attachments: input.attachments?.map((a) => ({
        filename: a.filename,
        path: a.storagePath,
        contentType: a.mimeType,
      })),
    });

    const latencyMs = Date.now() - start;
    const externalId = (info.messageId as string | undefined)?.replace(/[<>]/g, '');

    logger.info('SMTP email sent', {
      channel: 'smtp',
      lead_id: input.leadId,
      campaign_id: input.campaignId,
      status: 'sent',
      latency_ms: latencyMs,
    });

    return { ok: true, externalId, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const message = err instanceof Error ? err.message : 'unknown error';
    logger.error('SMTP email failed', {
      channel: 'smtp',
      lead_id: input.leadId,
      campaign_id: input.campaignId,
      error: message,
      latency_ms: latencyMs,
    });
    return { ok: false, error: message, retryable: true, latencyMs };
  }
}

export async function testConnection(
  creds: SmtpCredentials,
): Promise<{ ok: boolean; error?: string; latencyMs: number }> {
  const start = Date.now();
  try {
    const transporter = nodemailer.createTransport({
      host: creds.host,
      port: creds.port,
      secure: creds.secure ?? creds.port === 465,
      auth: { user: creds.user, pass: creds.pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });
    await transporter.verify();
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unknown SMTP error',
      latencyMs: Date.now() - start,
    };
  }
}
