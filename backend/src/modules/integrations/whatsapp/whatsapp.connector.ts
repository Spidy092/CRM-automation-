/**
 * WhatsApp Cloud API connector.
 *
 * Auth: Bearer token in `Authorization` header. Credentials shape:
 *   { phoneNumberId: string, apiToken: string, apiVersion?: string }
 *
 * Vendor docs (verified 2026-06):
 *   Send message: POST https://graph.facebook.com/{apiVersion}/PHONE_NUMBER_ID/messages
 *   Verify token: GET  /webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
 *   Sign payload : HMAC-SHA256(rawBody, appSecret), hex digest, header X-Hub-Signature-256: sha256=<hex>
 *
 * Reference: https://developers.facebook.com/docs/whatsapp/cloud-api
 */

import { z } from 'zod';
import { decryptJson } from '../../../shared/utils/encryption';
import { AppError } from '../../../shared/middleware/errorHandler';
import { findByName } from '../integrations.repository';
import { findCredentialsById } from '../integrations.repository';
import { loggedFetch, type ConnectorResult } from '../connector.base';
import { whatsAppTemplateButtons } from './whatsapp-template-buttons';
import {
  metaBodyVariables,
  type MetaLeadParameter,
  type MetaLeadVariable,
} from './whatsapp-template-variables';

export const WHATSAPP_PROVIDER_NAME = 'whatsapp';

export const whatsappCredentialsSchema = z
  .object({
    phoneNumberId: z.string().min(1, 'phoneNumberId is required'),
    businessAccountId: z.string().regex(/^\d+$/).optional(),
    appId: z.string().regex(/^\d+$/).optional(),
    apiToken: z.string().min(1, 'apiToken is required'),
    apiVersion: z.string().default('v20.0'),
    /** Optional app secret used to verify inbound webhook HMAC-SHA256 signatures. */
    appSecret: z.string().optional(),
  })
  .strict();

export type WhatsappCredentials = z.infer<typeof whatsappCredentialsSchema>;

export interface SendMessageMedia {
  /** Public URL — the Cloud API fetches the file itself, it does not accept uploads inline. */
  url: string;
  mimeType: string;
  filename: string;
}

export interface SendMessageInput {
  leadId: string;
  campaignId?: string | null;
  to: string; // E.164 phone number
  body: string;
  /** Optional template name (required for outbound session messages outside 24h window). */
  templateName?: string;
  templateLanguage?: string;
  templateBusinessAccountId?: string;
  templateVariables?: string[];
  templateLeadParameters?: MetaLeadParameter[];
  templateHeaderImageUrl?: string;
  /** When set, sends an image/document message instead of plain text —
   *  the Cloud API allows only one message "type" per call, so a media
   *  message carries `body` as its caption rather than as a separate text message. */
  media?: SendMessageMedia;
}

function whatsappMediaKind(mimeType: string): 'image' | 'document' {
  return mimeType.startsWith('image/') ? 'image' : 'document';
}

export interface SendMessageOutput {
  externalId: string | undefined;
  latencyMs: number;
}

/**
 * Loads + validates credentials for the WhatsApp integration.
 * Throws AppError(404) if the integration row is missing, AppError(422) if
 * the stored credential blob doesn't match the expected shape.
 */
export async function loadCredentials(
  providedCredentials?: unknown,
  requireEnabled = false,
): Promise<WhatsappCredentials> {
  let parsed: unknown = providedCredentials;

  if (providedCredentials === undefined) {
    const row = await findByName(WHATSAPP_PROVIDER_NAME);
    if (!row) throw new AppError('WhatsApp integration not configured', 404);
    if (requireEnabled && !row.is_enabled)
      throw new AppError('WhatsApp Cloud API is disabled', 422);
    const enc = await findCredentialsById(row.id);
    if (!enc) throw new AppError('WhatsApp credentials not set', 422);

    try {
      parsed = decryptJson<unknown>(enc);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      throw new AppError(`WhatsApp credential decryption failed: ${message}`, 422);
    }
  }
  const result = whatsappCredentialsSchema.safeParse(parsed);
  if (!result.success) {
    throw new AppError(
      `WhatsApp credentials invalid: ${result.error.errors.map((e) => e.message).join(', ')}`,
      422,
    );
  }
  return result.data;
}

/**
 * Sends a text or template message through the WhatsApp Cloud API.
 * Result is returned even on failure — never throws for HTTP errors.
 */
export async function sendMessage(
  input: SendMessageInput,
): Promise<ConnectorResult<SendMessageOutput>> {
  const creds = await loadCredentials(undefined, Boolean(input.templateBusinessAccountId));
  if (
    input.templateBusinessAccountId &&
    input.templateBusinessAccountId !== creds.businessAccountId
  ) {
    throw new AppError(
      'This template belongs to a different WhatsApp account. Link it again.',
      422,
    );
  }
  const url = `https://graph.facebook.com/${creds.apiVersion}/${creds.phoneNumberId}/messages`;

  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    to: input.to,
  };
  if (input.media) {
    const kind = whatsappMediaKind(input.media.mimeType);
    payload.type = kind;
    payload[kind] =
      kind === 'image'
        ? { link: input.media.url, caption: input.body || undefined }
        : {
            link: input.media.url,
            filename: input.media.filename,
            caption: input.body || undefined,
          };
  } else if (input.templateName) {
    const bodyParameters = input.templateLeadParameters?.length
      ? input.templateLeadParameters.map(({ name, text }) => ({
          type: 'text',
          parameter_name: name,
          text,
        }))
      : input.templateVariables?.map((text) => ({ type: 'text', text }));
    const components = [
      ...(input.templateHeaderImageUrl
        ? [
            {
              type: 'header',
              parameters: [{ type: 'image', image: { link: input.templateHeaderImageUrl } }],
            },
          ]
        : []),
      ...(bodyParameters ? [{ type: 'body', parameters: bodyParameters }] : []),
    ];
    payload.type = 'template';
    payload.template = {
      name: input.templateName,
      language: { code: input.templateLanguage ?? 'en' },
      components: components.length ? components : undefined,
    };
  } else {
    payload.type = 'text';
    payload.text = { body: input.body };
  }

  const res = await loggedFetch<unknown>(
    url,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    },
    {
      channel: 'whatsapp',
      leadId: input.leadId,
      campaignId: input.campaignId,
      context: { to: maskPhone(input.to) },
    },
  );

  if (!res.ok) {
    return { ...res, error: res.error };
  }
  const externalId = res.externalId;
  return {
    ok: true,
    status: res.status,
    data: { externalId, latencyMs: res.latencyMs },
    externalId,
    latencyMs: res.latencyMs,
  };
}

const templatePageSchema = z.object({
  data: z.array(
    z.object({
      id: z
        .string()
        .regex(/^\d{1,30}$/)
        .optional(),
      name: z.string(),
      language: z.string(),
      status: z.string(),
      category: z.string().optional(),
      rejected_reason: z.string().nullish(),
      components: z.array(
        z.object({
          type: z.string(),
          format: z.string().optional(),
          text: z.string().optional(),
          buttons: z.unknown().optional(),
        }),
      ),
    }),
  ),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});

export interface ApprovedWhatsAppTemplate {
  name: string;
  language: string;
  body: string;
  requiresHeaderImage?: true;
  bodyVariables?: MetaLeadVariable[];
}

type MetaTemplate = z.infer<typeof templatePageSchema>['data'][number];

export async function getWhatsAppTemplateCredentials(): Promise<
  WhatsappCredentials & { businessAccountId: string }
> {
  const creds = await loadCredentials(undefined, true);
  if (!creds.businessAccountId) {
    throw new AppError(
      'Set the Meta business account ID in WhatsApp Cloud API settings to load templates.',
      422,
    );
  }
  if (!/^v\d+\.\d+$/.test(creds.apiVersion))
    throw new AppError('Invalid WhatsApp API version', 422);
  return { ...creds, businessAccountId: creds.businessAccountId };
}

export async function readMetaWhatsAppCatalog(
  creds: WhatsappCredentials & { businessAccountId: string },
  name?: string,
): Promise<MetaTemplate[]> {
  const url = new URL(
    `https://graph.facebook.com/${creds.apiVersion}/${creds.businessAccountId}/message_templates`,
  );
  url.searchParams.set('fields', 'id,name,language,status,category,components,rejected_reason');
  url.searchParams.set('limit', '100');
  if (name) url.searchParams.set('name', name);

  const signal = AbortSignal.timeout(10_000);
  const templates: MetaTemplate[] = [];
  const seenCursors = new Set<string>();
  for (;;) {
    if (signal.aborted) throw new AppError('The Meta template catalog request timed out.', 502);
    const response = await loggedFetch(
      url.toString(),
      { headers: { authorization: `Bearer ${creds.apiToken}` }, redirect: 'error', signal },
      { channel: 'whatsapp' },
    );
    if (!response.ok) {
      const message =
        response.status === 401 || response.status === 403
          ? 'Meta denied access to the WhatsApp template catalog. Check account access and token permissions.'
          : 'Could not load the WhatsApp template catalog from Meta.';
      throw new AppError(message, 502);
    }
    const result = templatePageSchema.safeParse(response.data);
    if (!result.success)
      throw new AppError('Meta returned an invalid WhatsApp template catalog.', 502);

    templates.push(...result.data.data);

    if (!result.data.paging?.next) return templates;
    // Never follow Meta's pagination URL, which can include credentials.
    const cursor = result.data.paging.cursors?.after;
    if (!cursor || seenCursors.has(cursor))
      throw new AppError('Meta returned invalid WhatsApp template pagination.', 502);
    seenCursors.add(cursor);
    url.searchParams.set('after', cursor);
  }
}

export function isSupportedMetaTemplate(template: MetaTemplate, allowMedia = false): boolean {
  const types = new Set(template.components.map(({ type }) => type));
  return (
    types.has('BODY') &&
    types.size === template.components.length &&
    template.components.every(({ type, format, text, buttons }) => {
      if (type === 'BUTTONS') return whatsAppTemplateButtons.safeParse(buttons).success;
      if (type === 'BODY') return !!text && metaBodyVariables(text) !== null;
      if (
        allowMedia &&
        type === 'HEADER' &&
        ['IMAGE', 'DOCUMENT', 'VIDEO'].includes(format ?? '')
      ) {
        return true;
      }
      return (
        (type === 'FOOTER' || (type === 'HEADER' && format === 'TEXT')) &&
        !!text &&
        !text.includes('{{')
      );
    })
  );
}

export async function listApprovedWhatsAppTemplates(
  name?: string,
  credentials?: Awaited<ReturnType<typeof getWhatsAppTemplateCredentials>>,
): Promise<ApprovedWhatsAppTemplate[]> {
  const templates = await readMetaWhatsAppCatalog(
    credentials ?? (await getWhatsAppTemplateCredentials()),
    name,
  );
  return templates
    .filter(
      (template) =>
        template.status === 'APPROVED' &&
        (!name || template.name === name) &&
        isSupportedMetaTemplate(template, true) &&
        !template.components.some(
          ({ type, format }) => type === 'HEADER' && (format === 'DOCUMENT' || format === 'VIDEO'),
        ) &&
        !template.components.some(({ buttons }) => {
          const result = whatsAppTemplateButtons.safeParse(buttons);
          return result.success && result.data.some(({ type }) => type === 'QUICK_REPLY');
        }),
    )
    .map(({ name, language, components }) => {
      const bodyVariables = metaBodyVariables(
        components.find(({ type }) => type === 'BODY')?.text ?? '',
      );
      return {
        name,
        language,
        body: components.flatMap(({ text }) => (text ? [text] : [])).join('\n'),
        ...(components.some(({ type, format }) => type === 'HEADER' && format === 'IMAGE')
          ? { requiresHeaderImage: true as const }
          : {}),
        ...(bodyVariables?.length ? { bodyVariables } : {}),
      };
    });
}

export async function uploadMetaWhatsAppHeaderSample(
  creds: WhatsappCredentials,
  file: { bytes: Buffer; mime: string; name: string },
): Promise<string> {
  if (!creds.appId) {
    throw new AppError(
      'Set the Meta App ID in WhatsApp Cloud API settings to upload header samples.',
      422,
    );
  }
  const graph = `https://graph.facebook.com/${creds.apiVersion}`;
  const params = new URLSearchParams({
    file_name: file.name,
    file_length: String(file.bytes.length),
    file_type: file.mime,
  });
  const session = await loggedFetch(
    `${graph}/${creds.appId}/uploads?${params.toString()}`,
    { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${creds.apiToken}` } },
    { channel: 'whatsapp' },
  );
  const id = z
    .object({
      id: z
        .string()
        .max(4096)
        .regex(/^upload:[A-Za-z0-9_=+-]+(?:\?sig=[A-Za-z0-9_.=:+/%-]+)?$/),
    })
    .safeParse(session.ok && session.data);
  if (!id.success) throw new AppError('Meta could not start the header sample upload.', 502);
  // The upload ID may include a signature query. Its validated prefix keeps the request on Graph.
  const uploaded = await loggedFetch(
    `${graph}/${id.data.id}`,
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        authorization: `OAuth ${creds.apiToken}`,
        file_offset: '0',
        'content-type': 'application/octet-stream',
      },
      body: new Uint8Array(file.bytes),
      signal: AbortSignal.timeout(25_000),
    },
    { channel: 'whatsapp', timeoutMs: 25_000 },
  );
  const handle = z
    .object({ h: z.string().min(1).max(4096) })
    .safeParse(uploaded.ok && uploaded.data);
  if (!handle.success) throw new AppError('Meta could not accept the header sample file.', 502);
  return handle.data.h;
}

export async function submitMetaWhatsAppTemplate(
  creds: WhatsappCredentials & { businessAccountId: string },
  payload: object,
  templateId?: string,
): Promise<{ id?: string; status?: string }> {
  const target = templateId ?? `${creds.businessAccountId}/message_templates`;
  const result = await loggedFetch(
    `https://graph.facebook.com/${creds.apiVersion}/${target}`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${creds.apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
    { channel: 'whatsapp' },
  );
  if (!result.ok) {
    if (result.status === 400)
      throw new AppError(`Meta declined the submission: ${result.error}`, 422);
    throw new AppError(
      'Meta could not confirm the submission. Refresh the catalog before trying again.',
      502,
    );
  }
  const parsed = templateId
    ? z.object({ success: z.literal(true) }).safeParse(result.data)
    : z.object({ id: z.string(), status: z.string().optional() }).safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'Meta returned an unexpected submission result. Refresh the catalog before retrying.',
      502,
    );
  }
  return 'id' in parsed.data ? parsed.data : { id: templateId };
}

function maskPhone(p: string): string {
  if (p.length <= 4) return '***';
  return `${p.slice(0, 2)}***${p.slice(-2)}`;
}

export async function testConnection(
  creds: WhatsappCredentials,
): Promise<{ ok: boolean; error?: string; latencyMs: number }> {
  const start = Date.now();
  try {
    const url = `https://graph.facebook.com/${creds.apiVersion}/${creds.phoneNumberId}`;
    const res = await fetch(url, {
      headers: {
        authorization: `Bearer ${creds.apiToken}`,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      return { ok: true, latencyMs: Date.now() - start };
    }

    // Attempt to parse error
    let errorMessage = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error && body.error.message) {
        errorMessage = body.error.message;
      }
    } catch {
      // Ignore JSON parse error
    }

    return { ok: false, error: errorMessage, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unknown WhatsApp error',
      latencyMs: Date.now() - start,
    };
  }
}
