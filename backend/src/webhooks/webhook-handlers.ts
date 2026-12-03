/**
 * Provider-specific webhook business logic.
 *
 * Each function handles a single webhook payload type — message, status
 * update, event batch, or lead form submission — and performs the
 * appropriate action (upsert lead, update outreach_log, etc.).
 *
 * Idempotency is handled by the caller (webhooks.routes.ts) via the
 * webhook_events table.
 */
import { pool, queryOne } from '../shared/utils/db';
import { z } from 'zod';
import { logger } from '../shared/utils/logger';
import {
  cancelPendingOutreachJobs,
  enqueueAiClassifyReply,
  enqueueLeadEvent,
} from '../workers/queue';
import { publishAIDomainEvent } from '../shared/events/eventBus';
import { upsertReplyTask } from '../modules/outreach/outreach.service';
import { buildPendingReplyTaskSpec, resolveDueAt } from '../modules/ai-reply/ai-reply.tasks';
import { findLeadById } from '../modules/leads/leads.repository';
import { createNotification } from '../modules/notifications/notifications.service';

// ── Types ──────────────────────────────────────────────────────────────────

interface WebhookResult {
  action: string;
  leadId?: string;
  details?: string;
}

async function publishLeadReplyReceived(
  leadId: string,
  channel: 'whatsapp' | 'sms' | 'email',
  messageId: string,
  rawBody: string,
): Promise<void> {
  try {
    const lead = await findLeadById(leadId);
    if (lead?.assigned_to) {
      const notification = await createNotification({
        recipientUserId: lead.assigned_to,
        occurrenceKey: `reply:${messageId}`,
        type: 'reply_received',
        title: 'New lead reply',
        message: `${lead.business_name} replied via ${channel}.`,
        metadata: { leadId, deepLink: `/leads/${leadId}` },
      });
      if (!notification.ok) {
        logger.error('Failed to persist incoming-reply notification', {
          leadId,
          messageId,
          error: notification.error.message,
        });
      }
    }
  } catch (error) {
    // Notifications are best-effort: do not make an already-persisted provider
    // reply fail webhook processing and trigger a provider retry.
    logger.error('Incoming-reply notification lookup failed', {
      leadId,
      messageId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  await publishAIDomainEvent({
    type: 'lead.reply.received',
    payload: {
      lead_id: leadId,
      channel,
      message_id: messageId,
      message_text: rawBody.slice(0, 2000),
      received_at: new Date().toISOString(),
    },
  });

  // Keep workflow enrollment best-effort so a Redis outage cannot cause a
  // provider webhook to be retried after the reply was already persisted.
  void Promise.resolve(
    enqueueLeadEvent({
      event: 'message.event',
      eventId: messageId !== 'unknown' ? `message:${messageId}` : undefined,
      leadId,
      payload: {
        messageId,
        channel,
        messageText: rawBody.slice(0, 2000),
        receivedAt: new Date().toISOString(),
      },
    }),
  ).catch((error: unknown) => {
    logger.error('Failed to enqueue message workflow event', {
      leadId,
      channel,
      messageId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

async function stopAutomationForReply(leadId: string, campaignIds: string[]): Promise<void> {
  // Scope cancellation to the campaigns that actually had an in-flight
  // message on the channel the reply came in on — not every campaign the
  // lead happens to be enrolled in. Without this, a reply to Campaign A's
  // WhatsApp message would also cancel Campaign B's unrelated email sequence
  // for the same lead.
  for (const campaignId of campaignIds) {
    await cancelPendingOutreachJobs({ leadId, campaignId });
  }

  const stage = await queryOne<{ id: string }>(
    `SELECT id FROM pipeline_stages WHERE name = 'Follow-Up Required' ORDER BY created_at ASC LIMIT 1`,
  );
  if (stage) {
    await pool.query(
      `UPDATE leads SET pipeline_stage_id = $1, updated_at = NOW() WHERE id = $2 AND deleted_at IS NULL`,
      [stage.id, leadId],
    );
  }

  // Placeholder task, created immediately so the rep is never waiting on the
  // AI. The classifier upgrades this same task in place once the intent is
  // known (see ai-reply.service), so replying twice does not stack up tasks.
  const spec = buildPendingReplyTaskSpec();
  try {
    await upsertReplyTask({
      leadId,
      campaignId: campaignIds[0] ?? null,
      type: spec.type,
      title: spec.title,
      description: 'Inbound reply stopped automation. Review the conversation and respond.',
      dueAt: resolveDueAt(spec),
    });
  } catch (err) {
    // A task failure must not fail the webhook — the provider would retry the
    // whole delivery and we would re-process the reply.
    logger.error('Failed to upsert inbound reply task', {
      leadId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ── WhatsApp ───────────────────────────────────────────────────────────────

/**
 * Handle inbound WhatsApp message (text or interactive reply).
 * Find or create a lead by sender's phone number.
 */
export async function handleWhatsAppMessage(
  payload: Record<string, unknown>,
): Promise<WebhookResult> {
  const entry = (payload.entry as unknown[])?.[0] as Record<string, unknown> | undefined;
  const change = (entry?.changes as unknown[])?.[0] as Record<string, unknown> | undefined;
  const value = change?.value as Record<string, unknown> | undefined;
  const messages = value?.messages as unknown[] | undefined;
  const metadata = value?.metadata as Record<string, unknown> | undefined;

  if (!messages || messages.length === 0) {
    return { action: 'noop', details: 'No messages in payload' };
  }

  const msg = messages[0] as Record<string, unknown>;
  const from = msg.from as string; // sender phone number
  const msgType = msg.type as string;
  const phoneNumberId = metadata?.phone_number_id as string;
  const wamId = (msg.id as string | undefined) ?? 'unknown';
  const textBody =
    ((msg.text as Record<string, unknown> | undefined)?.body as string | undefined) ??
    (msg.interactive as Record<string, unknown> | undefined)?.button_reply?.toString() ??
    '';

  logger.info('WhatsApp inbound message', {
    from: maskPhone(from),
    type: msgType,
    phoneNumberId,
  });

  // Check if lead exists with this phone number
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM leads WHERE phone = $1 AND deleted_at IS NULL LIMIT 1`,
    [from],
  );

  if (existing) {
    // Update outreach_log for the lead — mark messages from this number as "replied"
    let affectedCampaignIds: string[];
    try {
      const result = await pool.query<{ campaign_id: string | null }>(
        `UPDATE outreach_logs SET status = 'replied', replied_at = NOW(), updated_at = NOW()
         WHERE lead_id = $1 AND channel = 'whatsapp' AND status NOT IN ('replied', 'failed')
         RETURNING campaign_id`,
        [existing.id],
      );
      affectedCampaignIds = [
        ...new Set(result.rows.map((r) => r.campaign_id).filter((id): id is string => id != null)),
      ];
    } catch (error) {
      logger.error('Failed to persist WhatsApp reply', {
        leadId: existing.id,
        from: maskPhone(from),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    await publishLeadReplyReceived(existing.id, 'whatsapp', `wam:${wamId}`, textBody);
    await stopAutomationForReply(existing.id, affectedCampaignIds);

    if (textBody) {
      void enqueueAiClassifyReply({
        leadId: existing.id,
        channel: 'whatsapp',
        messageText: textBody,
        externalMessageId: wamId !== 'unknown' ? `wam:${wamId}` : undefined,
      }).catch((err: unknown) => {
        logger.warn('WhatsApp: failed to enqueue AI reply classification', {
          leadId: existing.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    logger.info('WhatsApp reply recorded', { leadId: existing.id, from: maskPhone(from) });
    return {
      action: 'reply_recorded',
      leadId: existing.id,
      details: `Reply from ${maskPhone(from)}`,
    };
  }

  // New lead from inbound WhatsApp message
  let created: { id: string } | null;
  try {
    created = await queryOne<{ id: string }>(
      `INSERT INTO leads (business_name, contact_name, phone, source_platform, status)
       VALUES ($1, $2, $3, 'whatsapp', 'active')
       RETURNING id`,
      [`WhatsApp Lead ${from.slice(-4)}`, `Contact ${from.slice(-4)}`, from],
    );
  } catch (error) {
    logger.error('Failed to create lead from WhatsApp message', {
      from: maskPhone(from),
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  if (created) {
    await publishLeadReplyReceived(created.id, 'whatsapp', `wam:${wamId}`, textBody);
  }

  logger.info('WhatsApp lead created', { leadId: created?.id, from: maskPhone(from) });
  return {
    action: 'lead_created',
    leadId: created?.id,
    details: `New lead from ${maskPhone(from)}`,
  };
}

/**
 * Handle WhatsApp message status update (sent, delivered, read, failed).
 */
export async function handleWhatsAppStatus(
  payload: Record<string, unknown>,
): Promise<WebhookResult> {
  const entry = (payload.entry as unknown[])?.[0] as Record<string, unknown> | undefined;
  const change = (entry?.changes as unknown[])?.[0] as Record<string, unknown> | undefined;
  const value = change?.value as Record<string, unknown> | undefined;
  const statuses = value?.statuses as unknown[] | undefined;

  if (!statuses || statuses.length === 0) {
    return { action: 'noop', details: 'No statuses in payload' };
  }

  for (const s of statuses) {
    const status = s as Record<string, unknown>;
    const wamId = status.id as string;
    const waStatus = status.status as string; // sent, delivered, read, failed
    const externalId = `wam:${wamId}`;

    // Map WhatsApp status to outreach_log status
    let logStatus: string;
    switch (waStatus) {
      case 'sent':
        logStatus = 'sent';
        break;
      case 'delivered':
        logStatus = 'delivered';
        break;
      case 'read':
        logStatus = 'opened';
        break;
      case 'failed':
        logStatus = 'failed';
        break;
      default:
        logStatus = waStatus;
    }

    const result = await pool.query(
      `UPDATE outreach_logs SET status = $1, updated_at = NOW()
       WHERE external_msg_id = $2
         AND status != $1
         AND status NOT IN ('replied', 'failed', 'bounced')
         AND CASE
           WHEN $1 = 'sent'      THEN status IN ('queued')
           WHEN $1 = 'delivered'  THEN status IN ('queued', 'sent')
           WHEN $1 = 'opened'     THEN status IN ('queued', 'sent', 'delivered')
           WHEN $1 = 'clicked'    THEN status IN ('queued', 'sent', 'delivered', 'opened')
           WHEN $1 = 'replied'    THEN status IN ('queued', 'sent', 'delivered', 'opened', 'clicked')
           ELSE true
         END
       RETURNING lead_id`,
      [logStatus, externalId],
    );

    if (result.rowCount && result.rowCount > 0) {
      logger.info('WhatsApp status updated', { wamId, waStatus, logStatus });
    }
  }

  return { action: 'status_updated', details: `Processed ${statuses.length} status updates` };
}

// ── Twilio ─────────────────────────────────────────────────────────────────

/**
 * Handle inbound Twilio SMS or delivery status callback.
 */
export async function handleTwilioMessage(
  payload: Record<string, unknown>,
): Promise<WebhookResult> {
  const from = payload.From as string;
  const body = payload.Body as string;
  const smsSid =
    typeof payload.MessageSid === 'string'
      ? payload.MessageSid
      : typeof payload.SmsSid === 'string'
        ? payload.SmsSid
        : undefined;

  logger.info('Twilio inbound', { from: maskPhone(from), smsSid });

  if (!from) {
    return { action: 'noop', details: 'No sender number' };
  }

  // Format phone to E.164 if needed
  const phone = from.startsWith('+') ? from : `+${from}`;

  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM leads WHERE phone = $1 AND deleted_at IS NULL LIMIT 1`,
    [phone],
  );

  if (existing) {
    let affectedCampaignIds: string[];
    try {
      const result = await pool.query<{ campaign_id: string | null }>(
        `UPDATE outreach_logs SET status = 'replied', replied_at = NOW(), updated_at = NOW()
         WHERE lead_id = $1 AND channel = 'sms' AND status NOT IN ('replied', 'failed')
         RETURNING campaign_id`,
        [existing.id],
      );
      affectedCampaignIds = [
        ...new Set(result.rows.map((r) => r.campaign_id).filter((id): id is string => id != null)),
      ];
    } catch (error) {
      logger.error('Failed to persist Twilio SMS reply', {
        leadId: existing.id,
        phone: maskPhone(phone),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    await publishLeadReplyReceived(
      existing.id,
      'sms',
      smsSid ? `tw:${smsSid}` : 'unknown',
      body ?? '',
    );
    await stopAutomationForReply(existing.id, affectedCampaignIds);

    if (body) {
      void enqueueAiClassifyReply({
        leadId: existing.id,
        channel: 'sms',
        messageText: body,
        externalMessageId: smsSid ? `tw:${smsSid}` : undefined,
      }).catch((err: unknown) => {
        logger.warn('Twilio: failed to enqueue AI reply classification', {
          leadId: existing.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    return { action: 'reply_recorded', leadId: existing.id, details: `SMS reply from ${phone}` };
  }

  let created: { id: string } | null;
  try {
    created = await queryOne<{ id: string }>(
      `INSERT INTO leads (business_name, contact_name, phone, source_platform, notes, status)
       VALUES ($1, $2, $3, 'sms_inbound', $4, 'active')
       RETURNING id`,
      [`SMS Lead ${phone.slice(-4)}`, `Contact ${phone.slice(-4)}`, phone, body ?? ''],
    );
  } catch (error) {
    logger.error('Failed to create lead from Twilio SMS', {
      phone: maskPhone(phone),
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  if (created) {
    await publishLeadReplyReceived(
      created.id,
      'sms',
      smsSid ? `tw:${smsSid}` : 'unknown',
      body ?? '',
    );
  }

  return {
    action: 'lead_created',
    leadId: created?.id,
    details: `New lead from SMS ${maskPhone(phone)}`,
  };
}

/**
 * Handle Twilio delivery status callback.
 */
export async function handleTwilioStatus(payload: Record<string, unknown>): Promise<WebhookResult> {
  const messageSid = payload.MessageSid as string;
  const deliveryStatus = payload.MessageStatus as string; // delivered, failed, undelivered, etc.

  if (!messageSid) {
    return { action: 'noop', details: 'No MessageSid' };
  }

  let logStatus: string;
  switch (deliveryStatus) {
    case 'delivered':
      logStatus = 'delivered';
      break;
    case 'failed':
    case 'undelivered':
      logStatus = 'failed';
      break;
    case 'sent':
      logStatus = 'sent';
      break;
    default:
      logStatus = deliveryStatus;
  }

  await pool.query(
    `UPDATE outreach_logs SET status = $1, updated_at = NOW()
     WHERE external_msg_id = $2
       AND status != $1
       AND status NOT IN ('replied', 'failed', 'bounced')
       AND CASE
         WHEN $1 = 'sent'      THEN status IN ('queued')
         WHEN $1 = 'delivered'  THEN status IN ('queued', 'sent')
         WHEN $1 = 'opened'     THEN status IN ('queued', 'sent', 'delivered')
         WHEN $1 = 'clicked'    THEN status IN ('queued', 'sent', 'delivered', 'opened')
         WHEN $1 = 'replied'    THEN status IN ('queued', 'sent', 'delivered', 'opened', 'clicked')
         ELSE true
       END`,
    [logStatus, `tw:${messageSid}`],
  );

  return { action: 'status_updated', details: `Twilio status: ${deliveryStatus}` };
}

// ── SendGrid ───────────────────────────────────────────────────────────────

const sendGridEventSchema = z.object({
  sg_message_id: z.string().min(1).max(512).optional(),
  crm_outreach_log_id: z.string().uuid().optional().catch(undefined),
  event: z.string(),
  timestamp: z.number().int().positive().max(9_999_999_999).optional(),
});

/**
 * Handle SendGrid event webhook (array of events).
 * Events include: delivered, opened, clicked, bounced, dropped, unsubscribe.
 */
export async function handleSendGridEvents(events: unknown[]): Promise<WebhookResult> {
  if (!Array.isArray(events) || events.length === 0) {
    return { action: 'noop', details: 'No events' };
  }

  let updated = 0;
  for (const evt of events) {
    const parsed = sendGridEventSchema.safeParse(evt);
    if (!parsed.success) continue;
    const {
      sg_message_id: sgMessageId,
      crm_outreach_log_id: logId,
      event: eventName,
      timestamp,
    } = parsed.data;
    if (!sgMessageId && !logId) continue;

    // SendGrid message IDs often include a dot-separated suffix
    const externalId = sgMessageId?.split('.')[0] ?? null;
    const legacyId = externalId && `sg:${externalId}`;

    let logStatus: string;
    let setClickedAt = false;
    switch (eventName) {
      case 'delivered':
        logStatus = 'delivered';
        break;
      case 'open':
        logStatus = 'opened';
        break;
      case 'click':
        logStatus = 'clicked';
        setClickedAt = true;
        break;
      case 'bounce':
      case 'dropped':
        logStatus = 'failed';
        break;
      case 'unsubscribe':
        // Update lead status to opted_out
        {
          const optedOut = await pool.query<{ id: string }>(
            `UPDATE leads SET status = 'opted_out', updated_at = NOW()
             WHERE id = (
               SELECT lead_id FROM outreach_logs
               WHERE channel = 'email' AND (
                 id = $2::uuid OR ($2::uuid IS NULL AND external_msg_id IN ($1, $3))
               ) LIMIT 1
             )
             AND deleted_at IS NULL
             RETURNING id`,
            [legacyId, logId ?? null, externalId],
          );
          for (const row of optedOut.rows) {
            await cancelPendingOutreachJobs({ leadId: row.id });
          }
        }
        logStatus = 'failed';
        break;
      default:
        continue;
    }

    const eventAt = timestamp === undefined ? new Date() : new Date(timestamp * 1_000);
    // Late delivery and open events still contribute to the funnel after status has advanced.
    const result = await pool.query(
      `UPDATE outreach_logs
       SET status = CASE
             WHEN status IN ('replied', 'failed', 'bounced') THEN status
             WHEN $1 = 'failed' THEN 'failed'
             WHEN $1 = 'delivered' AND status IN ('queued', 'sent') THEN 'delivered'
             WHEN $1 = 'opened' AND status IN ('queued', 'sent', 'delivered') THEN 'opened'
             WHEN $1 = 'clicked' AND status IN ('queued', 'sent', 'delivered', 'opened') THEN 'clicked'
             ELSE status
           END,
           delivered_at = CASE WHEN $1 = 'delivered' THEN LEAST(delivered_at, $3::timestamptz) ELSE delivered_at END,
           opened_at = CASE WHEN $1 = 'opened' THEN LEAST(opened_at, $3::timestamptz) ELSE opened_at END,
           clicked_at = CASE WHEN $4::boolean THEN LEAST(clicked_at, $3::timestamptz) ELSE clicked_at END,
           updated_at = NOW()
       WHERE channel = 'email' AND (
         id = $5::uuid OR ($5::uuid IS NULL AND external_msg_id IN ($2, $6))
       )
       RETURNING lead_id`,
      [logStatus, legacyId, eventAt, setClickedAt, logId ?? null, externalId],
    );
    if (result.rowCount && result.rowCount > 0) updated++;
  }

  return {
    action: 'events_processed',
    details: `Processed ${events.length} events, updated ${updated} logs`,
  };
}

// ── Google Ads ─────────────────────────────────────────────────────────────

/**
 * Handle Google Ads lead form submission.
 * Creates or updates a lead from the form payload.
 */
export async function handleGoogleAdsLeadForm(
  payload: Record<string, unknown>,
): Promise<WebhookResult> {
  logger.info('Google Ads lead form received', {
    providerLeadId: typeof payload.lead_id === 'string' ? payload.lead_id : null,
    fieldCount: Array.isArray(payload.user_column_data) ? payload.user_column_data.length : 0,
  });

  // Google Ads lead form payload typically contains:
  // { lead_id, form_id, google_key, api_version, user_column_data: [{column_name, string_value}] }
  const userColumnData = (payload.user_column_data as unknown[]) ?? [];
  const leadId = payload.lead_id as string;

  // Extract fields from column data
  const fields: Record<string, string> = {};
  for (const col of userColumnData) {
    const c = col as Record<string, unknown>;
    const name = c.column_name as string;
    const value = (c.string_value as string) ?? '';
    if (name) fields[name.toLowerCase()] = value;
  }

  const businessName =
    fields.business_name || fields.company || fields.businessname || 'Google Ads Lead';
  const contactName = fields.full_name || fields.name || fields.contact_name || businessName;
  const phone = fields.phone || fields.phone_number || '';
  const email = fields.email || fields.email_address || '';
  const location = fields.city || fields.location || fields.state || '';

  // Check for existing lead by email or phone within google_ads source
  const existing = email
    ? await queryOne<{ id: string }>(
        `SELECT id FROM leads WHERE source_platform = 'google_ads' AND email = $1 AND deleted_at IS NULL LIMIT 1`,
        [email.toLowerCase()],
      )
    : phone
      ? await queryOne<{ id: string }>(
          `SELECT id FROM leads WHERE source_platform = 'google_ads' AND phone = $1 AND deleted_at IS NULL LIMIT 1`,
          [phone],
        )
      : null;

  if (existing) {
    logger.info('Google Ads lead updated', { leadId: existing.id, googleLeadId: leadId });
    return {
      action: 'lead_updated',
      leadId: existing.id,
      details: `Existing lead updated from ${leadId}`,
    };
  }

  const created = await queryOne<{ id: string }>(
    `INSERT INTO leads (business_name, contact_name, phone, email, location, source_platform, status, notes)
     VALUES ($1, $2, $3, $4, $5, 'google_ads', 'active', $6)
     RETURNING id`,
    [
      businessName,
      contactName,
      phone || '',
      email || `${leadId}@googleads.local`,
      location,
      JSON.stringify(payload),
    ],
  );

  logger.info('Google Ads lead created', { leadId: created?.id, googleLeadId: leadId });
  return {
    action: 'lead_created',
    leadId: created?.id,
    details: `New lead from Google Ads ${leadId}`,
  };
}

// ── Website Contact Form ──────────────────────────────────────────────────

/**
 * Handle website contact form submission.
 * Expected body: { name, email, phone?, company?, message?, source? }
 */
export async function handleWebsiteForm(payload: Record<string, unknown>): Promise<WebhookResult> {
  const name = (payload.name as string) ?? '';
  const email = (payload.email as string) ?? '';
  const phone = (payload.phone as string) ?? '';
  const company = (payload.company as string) ?? '';
  const message = (payload.message as string) ?? '';

  if (!name && !email && !phone) {
    return { action: 'noop', details: 'No identifying fields (name, email, phone)' };
  }

  logger.info('Website form submission', {
    hasName: Boolean(name),
    email: maskEmail(email),
    phone: maskPhone(phone),
  });

  // Dedup by email or phone within website_form source
  const existing = email
    ? await queryOne<{ id: string }>(
        `SELECT id FROM leads WHERE source_platform = 'website_form' AND email = $1 AND deleted_at IS NULL LIMIT 1`,
        [email.toLowerCase()],
      )
    : phone
      ? await queryOne<{ id: string }>(
          `SELECT id FROM leads WHERE source_platform = 'website_form' AND phone = $1 AND deleted_at IS NULL LIMIT 1`,
          [phone],
        )
      : null;

  if (existing) {
    // Append message as note if provided
    if (message) {
      await pool.query(
        `UPDATE leads SET notes = COALESCE(notes, '') || E'\n---\n' || $1, updated_at = NOW()
         WHERE id = $2 AND deleted_at IS NULL`,
        [message, existing.id],
      );
    }
    logger.info('Website form lead updated', { leadId: existing.id });
    return {
      action: 'lead_updated',
      leadId: existing.id,
      details: `Existing lead updated from website form`,
    };
  }

  const contactName = name || `Website Lead ${email || phone.slice(-4)}`;
  const businessName = company || contactName;

  const created = await queryOne<{ id: string }>(
    `INSERT INTO leads (business_name, contact_name, phone, email, source_platform, status, notes)
     VALUES ($1, $2, $3, $4, 'website_form', 'active', $5)
     RETURNING id`,
    [
      businessName,
      contactName,
      phone || '',
      email || `form_${Date.now()}@placeholder.local`,
      message || null,
    ],
  );

  logger.info('Website form lead created', { leadId: created?.id });
  return {
    action: 'lead_created',
    leadId: created?.id,
    details: `New lead from website form`,
  };
}

function maskPhone(value: string | undefined): string {
  if (!value) return '';
  if (value.length <= 4) return '***';
  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}

function maskEmail(value: string): string {
  if (!value) return '';
  const at = value.indexOf('@');
  if (at <= 0) return '***';
  return `${value.slice(0, 1)}***${value.slice(at)}`;
}
