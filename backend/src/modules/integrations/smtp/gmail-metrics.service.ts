import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../../shared/middleware/errorHandler';
import { withAdvisoryLock } from '../../../shared/utils/db';
import { decryptJson, encryptJson } from '../../../shared/utils/encryption';
import { redis } from '../../../shared/utils/redis';
import { recordCampaignEmailMailboxEvent } from '../../outreach/outreach.service';
import {
  findByName,
  findCredentialsById,
  replaceIntegrationCredentials,
} from '../integrations.repository';
import { smtpCredentialsSchema } from './smtp.connector';

const googleTokenUrl = 'https://oauth2.googleapis.com/token';
const gmailUrl = 'https://gmail.googleapis.com/gmail/v1/users/me';
const mailboxScope = 'https://www.googleapis.com/auth/gmail.metadata';
const historyId = z.string().regex(/^\d{1,30}$/);
const gmailMessageId = z.string().regex(/^[a-f0-9]{1,64}$/i);
const profileSchema = z.object({ emailAddress: z.string().email(), historyId });
const stateSchema = z.object({
  actorId: z.string(),
  verifier: z.string(),
  redirectUri: z.string().url(),
  configFingerprint: z.string(),
});
export const gmailConsentSchema = z
  .object({
    code: z.string().min(1).max(2048),
    state: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

async function mailboxSettings() {
  const integration = await findByName('smtp');
  if (!integration?.is_enabled) return null;
  const encrypted = await findCredentialsById(integration.id);
  if (!encrypted) return null;
  const credentials = smtpCredentialsSchema.parse(decryptJson(encrypted));
  const {
    gmailClientId: clientId,
    gmailClientSecret: clientSecret,
    gmailReplyMailbox,
  } = credentials;
  if (!clientId || !clientSecret || !gmailReplyMailbox) return null;
  return {
    id: integration.id,
    encrypted,
    credentials,
    clientId,
    clientSecret,
    mailbox: gmailReplyMailbox.toLowerCase(),
  };
}

type MailboxSettings = NonNullable<Awaited<ReturnType<typeof mailboxSettings>>>;

function configFingerprint(settings: MailboxSettings): string {
  return createHash('sha256')
    .update(
      JSON.stringify([settings.id, settings.clientId, settings.clientSecret, settings.mailbox]),
    )
    .digest('hex');
}

function consentKey(state: string): string {
  return `crm:gmail-metrics:consent:${state}`;
}

async function googleRequest<T>(url: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new AppError(
      `Google returned HTTP ${response.status} for Gmail metrics.`,
      response.status === 404 ? 404 : 502,
    );
  }
  return schema.parse(await response.json());
}

async function requestToken(settings: MailboxSettings, fields: Record<string, string>) {
  return googleRequest(
    googleTokenUrl,
    z.object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.number().positive(),
      scope: z.string().optional(),
    }),
    {
      method: 'POST',
      body: new URLSearchParams({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        ...fields,
      }),
    },
  );
}

export async function beginGmailMetricsConsent(actorId: string): Promise<{ url: string }> {
  const settings = await mailboxSettings();
  if (!settings)
    throw new AppError(
      'Enable SMTP and save the Gmail mailbox and OAuth client settings first.',
      422,
    );
  const base = process.env.FRONTEND_URL ?? process.env.APP_BASE_URL;
  if (!base) throw new AppError('Set the public CRM origin before connecting Gmail.', 422);
  const redirectUri = new URL('/settings/integrations', base).toString();
  const state = randomBytes(32).toString('hex');
  const verifier = randomBytes(32).toString('base64url');
  await redis.set(
    consentKey(state),
    JSON.stringify({
      actorId,
      verifier,
      redirectUri,
      configFingerprint: configFingerprint(settings),
    }),
    'EX',
    600,
  );
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: mailboxScope,
    access_type: 'offline',
    prompt: 'consent',
    login_hint: settings.mailbox,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return { url: url.toString() };
}

export async function finishGmailMetricsConsent(
  actorId: string,
  { code, state }: z.infer<typeof gmailConsentSchema>,
): Promise<void> {
  const raw = await redis.getdel(consentKey(state));
  if (!raw) throw new AppError('Gmail consent expired. Start the connection again.', 422);
  const pending = stateSchema.parse(JSON.parse(raw));
  const settings = await mailboxSettings();
  if (
    !settings ||
    pending.actorId !== actorId ||
    pending.configFingerprint !== configFingerprint(settings)
  ) {
    throw new AppError(
      'Gmail consent no longer matches these settings. Start the connection again.',
      422,
    );
  }
  const token = await requestToken(settings, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  });
  if (!token.refresh_token || !token.scope?.split(' ').includes(mailboxScope)) {
    throw new AppError('Google did not grant ongoing access to Gmail message headers.', 422);
  }
  const profile = await googleRequest(`${gmailUrl}/profile`, profileSchema, {
    headers: { authorization: `Bearer ${token.access_token}` },
  });
  if (profile.emailAddress.toLowerCase() !== settings.mailbox) {
    throw new AppError('Authorize the Gmail mailbox saved in SMTP settings.', 422);
  }
  const stored = await replaceIntegrationCredentials(
    settings.id,
    settings.encrypted,
    encryptJson({
      ...settings.credentials,
      gmailConnection: {
        mailbox: settings.mailbox,
        clientId: settings.clientId,
        refreshToken: token.refresh_token,
        initialHistoryId: profile.historyId,
      },
    }),
    actorId,
  );
  if (!stored) throw new AppError('SMTP settings changed. Start Gmail consent again.', 409);
}

const messageSchema = z.object({
  internalDate: z.string().regex(/^\d{1,14}$/),
  labelIds: z.array(z.string()).optional(),
  payload: z.object({
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  }),
});
const historySchema = z.object({
  historyId,
  nextPageToken: z.string().optional(),
  history: z
    .array(
      z.object({
        messagesAdded: z.array(z.object({ message: z.object({ id: gmailMessageId }) })).optional(),
      }),
    )
    .optional(),
});

function mailboxAddress(header: string | undefined): string | null {
  const value = header?.match(/<([^<>]+)>\s*$/)?.[1] ?? header;
  const parsed = z.string().trim().email().safeParse(value);
  return parsed.success ? parsed.data.toLowerCase() : null;
}

function messageIds(header: string | undefined): string[] {
  return [...(header ?? '').matchAll(/<([^<>\s]{1,255}@[^<>\s]{1,255})>/g)]
    .map((match) => match[1])
    .filter((id) => id.length <= 255);
}

export async function recordGmailMessageMetrics(
  message: z.infer<typeof messageSchema>,
  mailbox: string,
): Promise<void> {
  const labels = message.labelIds ?? [];
  if (labels.some((label) => ['SPAM', 'TRASH', 'DRAFT'].includes(label))) return;
  const headers = new Map(
    message.payload.headers?.map(({ name, value }) => [name.toLowerCase(), value]),
  );
  const receivedAt = new Date(Number(message.internalDate));
  const [ownId] = messageIds(headers.get('message-id'));
  if (ownId && labels.includes('INBOX')) {
    await recordCampaignEmailMailboxEvent(ownId, mailbox, receivedAt, 'delivery');
  }
  if (labels.includes('SENT') && !labels.includes('INBOX')) return;
  const autoSubmitted = headers.get('auto-submitted')?.toLowerCase().trim();
  if (autoSubmitted && autoSubmitted !== 'no') return;
  const sender = mailboxAddress(headers.get('from'));
  if (!sender) return;
  const parents = messageIds(headers.get('in-reply-to'));
  const references = parents.length ? parents : messageIds(headers.get('references')).reverse();
  for (const id of references) {
    if (await recordCampaignEmailMailboxEvent(id, sender, receivedAt, 'reply')) break;
  }
}

let cachedToken: { key: string; value: string; expiresAt: number } | undefined;

export async function synchronizeGmailMetrics(): Promise<void> {
  const settings = await mailboxSettings();
  const connection = settings?.credentials.gmailConnection;
  if (
    !settings ||
    connection?.mailbox !== settings.mailbox ||
    connection.clientId !== settings.clientId
  )
    return;
  const key = createHash('sha256').update(connection.refreshToken).digest('hex');
  await withAdvisoryLock(`gmail-metrics:${settings.id}`, async () => {
    if (!cachedToken || cachedToken.key !== key || cachedToken.expiresAt <= Date.now()) {
      const token = await requestToken(settings, {
        grant_type: 'refresh_token',
        refresh_token: connection.refreshToken,
      });
      cachedToken = {
        key,
        value: token.access_token,
        expiresAt: Date.now() + Math.max(0, token.expires_in - 60) * 1000,
      };
    }
    const request = { headers: { authorization: `Bearer ${cachedToken.value}` } };
    const cursorKey = `crm:gmail-metrics:history:${key}`;
    const start = (await redis.get(cursorKey)) ?? connection.initialHistoryId;
    const handled = new Set<string>();
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams({ startHistoryId: start, historyTypes: 'messageAdded' });
      if (pageToken) query.set('pageToken', pageToken);
      const history = await googleRequest(
        `${gmailUrl}/history?${query.toString()}`,
        historySchema,
        request,
      );
      for (const entry of history.history ?? []) {
        for (const { message } of entry.messagesAdded ?? []) {
          if (handled.has(message.id)) continue;
          handled.add(message.id);
          const params = new URLSearchParams({ format: 'metadata' });
          for (const header of [
            'Message-ID',
            'In-Reply-To',
            'References',
            'From',
            'Auto-Submitted',
          ]) {
            params.append('metadataHeaders', header);
          }
          let data;
          try {
            data = await googleRequest(
              `${gmailUrl}/messages/${message.id}?${params.toString()}`,
              messageSchema,
              request,
            );
          } catch (error) {
            if (error instanceof AppError && error.statusCode === 404) continue;
            throw error;
          }
          await recordGmailMessageMetrics(data, settings.mailbox);
        }
      }
      pageToken = history.nextPageToken;
      if (!pageToken) await redis.set(cursorKey, history.historyId);
    } while (pageToken);
  });
}
