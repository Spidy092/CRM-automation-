import { query, queryOne } from '../../shared/utils/db';
import { AppError } from '../../shared/middleware/errorHandler';
import { OutreachLogRow, SequenceRow, TaskRow, TimelineEntry } from './outreach.types';
import { LeadAiProfileRow } from '../ai-intelligence/ai-intelligence.types';

// ── Outreach Sequences ─────────────────────────────────────────────────────

const SEQ_COLS = `id, name, description, is_active, steps, created_by, created_at, updated_at, deleted_at`;

export async function findSequences(limit: number, offset: number): Promise<SequenceRow[]> {
  return query<SequenceRow>(
    `SELECT ${SEQ_COLS} FROM outreach_sequences WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
}

export async function findSequenceById(id: string): Promise<SequenceRow | null> {
  return queryOne<SequenceRow>(
    `SELECT ${SEQ_COLS} FROM outreach_sequences WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  );
}

/** Finds a sequence even if soft-deleted — used by workers processing in-flight jobs. */
export async function findSequenceByIdIncludingDeleted(id: string): Promise<SequenceRow | null> {
  return queryOne<SequenceRow>(`SELECT ${SEQ_COLS} FROM outreach_sequences WHERE id = $1`, [id]);
}

export async function insertSequence(data: {
  name: string;
  description?: string | null;
  is_active?: boolean;
  steps: unknown[];
  created_by: string;
}): Promise<SequenceRow> {
  const row = await queryOne<SequenceRow>(
    `INSERT INTO outreach_sequences (name, description, is_active, steps, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING ${SEQ_COLS}`,
    [
      data.name,
      data.description ?? null,
      data.is_active ?? true,
      JSON.stringify(data.steps),
      data.created_by,
    ],
  );
  if (!row) throw new AppError('Failed to create sequence', 500);
  return row;
}

export async function updateSequence(
  id: string,
  fields: Partial<{
    name: string;
    description: string | null;
    is_active: boolean;
    steps: unknown[];
  }>,
): Promise<SequenceRow> {
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (fields.name !== undefined) {
    sets.push(`name = $${i++}`);
    params.push(fields.name);
  }
  if ('description' in fields) {
    sets.push(`description = $${i++}`);
    params.push(fields.description ?? null);
  }
  if (fields.is_active !== undefined) {
    sets.push(`is_active = $${i++}`);
    params.push(fields.is_active);
  }
  if (fields.steps !== undefined) {
    sets.push(`steps = $${i++}::jsonb`);
    params.push(JSON.stringify(fields.steps));
  }

  if (sets.length === 0) {
    const existing = await findSequenceById(id);
    if (!existing) throw new AppError('Sequence not found', 404);
    return existing;
  }

  params.push(id);
  const sql = `UPDATE outreach_sequences SET ${sets.join(', ')} WHERE id = $${i} RETURNING ${SEQ_COLS}`;
  const row = await queryOne<SequenceRow>(sql, params);
  if (!row) throw new AppError('Sequence not found', 404);
  return row;
}

/**
 * Returns enrollment stats for a sequence:
 *   currently_in — leads in campaign_leads for any campaign using this sequence
 *                  whose lead status is 'active' (still in the funnel)
 *   completed    — leads that have an outreach_log with the max step_number
 *                  for this sequence (reached the final step)
 *   removed      — leads in those campaigns whose lead status is not 'active'
 *                  (won / lost / paused / opted_out)
 */
export async function getSequenceEnrollmentStats(
  sequenceId: string,
): Promise<{ currently_in: number; completed: number; removed: number }> {
  const result = await queryOne<{
    currently_in: string;
    completed: string;
    removed: string;
  }>(
    `WITH seq_campaigns AS (
       SELECT id FROM campaigns
       WHERE sequence_id = $1 AND deleted_at IS NULL
     ),
     enrolled AS (
       SELECT DISTINCT cl.lead_id, l.status AS lead_status
       FROM campaign_leads cl
       JOIN seq_campaigns sc ON sc.id = cl.campaign_id
       JOIN leads l ON l.id = cl.lead_id AND l.deleted_at IS NULL
     ),
     max_step AS (
       SELECT MAX(step_number) AS max_step_number
       FROM outreach_logs
       WHERE campaign_id IN (SELECT id FROM seq_campaigns)
     ),
     completed_leads AS (
       SELECT DISTINCT ol.lead_id
       FROM outreach_logs ol
       JOIN max_step ms ON ol.step_number = ms.max_step_number
       WHERE ol.campaign_id IN (SELECT id FROM seq_campaigns)
         AND ol.status IN ('sent', 'delivered', 'opened', 'replied')
     )
     SELECT
       COUNT(DISTINCT CASE WHEN e.lead_status = 'active' THEN e.lead_id END)::text AS currently_in,
       COUNT(DISTINCT cl2.lead_id)::text AS completed,
       COUNT(DISTINCT CASE WHEN e.lead_status <> 'active' THEN e.lead_id END)::text AS removed
     FROM enrolled e
     LEFT JOIN completed_leads cl2 ON cl2.lead_id = e.lead_id`,
    [sequenceId],
  );
  return {
    currently_in: parseInt(result?.currently_in ?? '0', 10),
    completed: parseInt(result?.completed ?? '0', 10),
    removed: parseInt(result?.removed ?? '0', 10),
  };
}

export async function deleteSequence(id: string): Promise<void> {
  const result = await queryOne<{ id: string }>(
    'UPDATE outreach_sequences SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING id',
    [id],
  );
  if (!result) throw new AppError('Sequence not found', 404);
}

// ── Outreach Logs ──────────────────────────────────────────────────────────

const LOG_COLS = `id, lead_id, campaign_id, channel, template_id, step_number, status,
  external_msg_id, message_body, sent_at, delivered_at, opened_at, clicked_at, replied_at,
  click_url, error_message, created_at, updated_at`;

export async function insertOutreachLog(data: {
  lead_id: string;
  campaign_id: string | null;
  channel: string;
  template_id: string | null;
  step_number: number | null;
  status: string;
  message_body: string | null;
}): Promise<OutreachLogRow> {
  const row = await queryOne<OutreachLogRow>(
    `INSERT INTO outreach_logs
      (lead_id, campaign_id, channel, template_id, step_number, status, message_body)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${LOG_COLS}`,
    [
      data.lead_id,
      data.campaign_id,
      data.channel,
      data.template_id,
      data.step_number,
      data.status,
      data.message_body,
    ],
  );
  if (!row) throw new AppError('Failed to insert outreach log', 500);
  return row;
}

export async function updateOutreachLogStatus(
  id: string,
  status: string,
  extra?: Partial<{
    sentAt: string;
    deliveredAt: string;
    openedAt: string;
    clickedAt: string;
    repliedAt: string;
    clickUrl: string;
    errorMessage: string;
    externalMsgId: string;
  }>,
): Promise<OutreachLogRow> {
  // A delivery or engagement event can arrive before the send worker records acceptance.
  const sets = [
    status === 'sent'
      ? "status = CASE WHEN status = 'queued' THEN $1 ELSE status END"
      : 'status = $1',
  ];
  const params: unknown[] = [status];
  let i = 2;

  if (extra?.externalMsgId !== undefined) {
    sets.push(`external_msg_id = $${i++}`);
    params.push(extra.externalMsgId);
  }
  if (extra?.sentAt !== undefined) {
    sets.push(`sent_at = $${i++}`);
    params.push(extra.sentAt);
  }
  if (extra?.deliveredAt !== undefined) {
    sets.push(`delivered_at = $${i++}`);
    params.push(extra.deliveredAt);
  }
  if (extra?.openedAt !== undefined) {
    sets.push(`opened_at = $${i++}`);
    params.push(extra.openedAt);
  }
  if (extra?.clickedAt !== undefined) {
    sets.push(`clicked_at = $${i++}`);
    params.push(extra.clickedAt);
  }
  if (extra?.clickUrl !== undefined) {
    sets.push(`click_url = $${i++}`);
    params.push(extra.clickUrl);
  }
  if (extra?.repliedAt !== undefined) {
    sets.push(`replied_at = $${i++}`);
    params.push(extra.repliedAt);
  }
  if (extra?.errorMessage !== undefined) {
    sets.push(`error_message = $${i++}`);
    params.push(extra.errorMessage);
  }

  params.push(id);
  const sql = `UPDATE outreach_logs SET ${sets.join(', ')} WHERE id = $${i} RETURNING ${LOG_COLS}`;
  const row = await queryOne<OutreachLogRow>(sql, params);
  if (!row) throw new AppError('Log not found', 404);
  return row;
}

export async function findLogsByLead(leadId: string, limit: number): Promise<OutreachLogRow[]> {
  return query<OutreachLogRow>(
    `SELECT ${LOG_COLS} FROM outreach_logs WHERE lead_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [leadId, limit],
  );
}

export async function recordWhatsAppDeliveryStatus(
  messageId: string,
  status: 'sent' | 'delivered' | 'opened' | 'failed',
  timestamp: Date | null,
  errorMessage: string | null,
): Promise<void> {
  await query(
    `UPDATE outreach_logs
     SET status = $1::text::outreach_status,
         delivered_at = CASE
           WHEN $1 IN ('delivered', 'opened') THEN COALESCE(delivered_at, $4::timestamptz)
           ELSE delivered_at
         END,
         opened_at = CASE WHEN $1 = 'opened' THEN COALESCE(opened_at, $4::timestamptz) ELSE opened_at END,
         error_message = CASE WHEN $1 = 'failed' THEN $5 ELSE error_message END,
         updated_at = NOW()
     WHERE channel = 'whatsapp'
       AND external_msg_id IN ($2, $3)
       AND CASE
         WHEN $1 = 'sent' THEN status = 'queued'
         WHEN $1 IN ('delivered', 'failed') THEN status IN ('queued', 'sent')
         WHEN $1 = 'opened' THEN status IN ('queued', 'sent', 'delivered')
         ELSE false
       END`,
    [status, messageId, `wam:${messageId}`, timestamp, errorMessage],
  );
}

export async function recordCampaignEmailMailboxEvent(
  messageId: string,
  recipient: string,
  receivedAt: Date,
  kind: 'delivery' | 'reply',
): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `UPDATE outreach_logs AS log
     SET delivered_at = LEAST(log.delivered_at, $3::timestamptz),
         replied_at = CASE WHEN $4 = 'reply' THEN LEAST(log.replied_at, $3::timestamptz)
                           ELSE log.replied_at END,
         status = CASE
           WHEN $4 = 'reply' THEN 'replied'
           WHEN log.status IN ('queued', 'sent') THEN 'delivered'
           ELSE log.status
         END,
         updated_at = NOW()
     FROM leads
     WHERE log.lead_id = leads.id AND leads.deleted_at IS NULL AND lower(leads.email) = $2
       AND log.campaign_id IS NOT NULL AND log.channel = 'email'
       AND log.external_msg_id = $1 AND log.created_at <= $3::timestamptz
       AND log.status NOT IN ('failed', 'bounced')
     RETURNING log.id`,
    [messageId, recipient, receivedAt, kind],
  );
  return Boolean(row);
}

// ── Tasks ──────────────────────────────────────────────────────────────────

const TASK_COLS = `id, lead_id, campaign_id, sequence_id, step_number, assigned_to,
  type, title, description, due_at, status, completed_at, created_by, created_at, updated_at`;

export async function insertTask(data: {
  lead_id: string;
  campaign_id: string | null;
  sequence_id: string | null;
  step_number: number | null;
  assigned_to: string | null;
  type: string;
  title: string;
  description: string | null;
  due_at: string | null;
  /** NULL marks a system-generated task (e.g. inbound-reply follow-up). */
  created_by: string | null;
}): Promise<TaskRow> {
  const row = await queryOne<TaskRow>(
    `INSERT INTO tasks
      (lead_id, campaign_id, sequence_id, step_number, assigned_to, type, title, description, due_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING ${TASK_COLS}`,
    [
      data.lead_id,
      data.campaign_id,
      data.sequence_id,
      data.step_number,
      data.assigned_to,
      data.type,
      data.title,
      data.description,
      data.due_at,
      data.created_by,
    ],
  );
  if (!row) throw new AppError('Failed to create task', 500);
  return row;
}

export async function findTaskById(id: string): Promise<TaskRow | null> {
  return queryOne<TaskRow>(`SELECT ${TASK_COLS} FROM tasks WHERE id = $1`, [id]);
}

/**
 * Resolves who a system-generated task for this lead should go to.
 *
 * Falls back to the owner of the lead's active campaign when the lead has no
 * rep assigned. Previously an unassigned lead produced no task at all, so a
 * hot inbound reply could land with nobody owning it.
 *
 * Returns `null` only when neither exists — the caller still creates the task,
 * unassigned, so it surfaces in triage rather than vanishing.
 */
export async function findTaskAssigneeForLead(leadId: string): Promise<string | null> {
  const row = await queryOne<{ assignee: string | null }>(
    `SELECT COALESCE(l.assigned_to, c.created_by) AS assignee
     FROM leads l
     LEFT JOIN campaign_leads cl ON cl.lead_id = l.id
     LEFT JOIN campaigns c ON c.id = cl.campaign_id AND c.status = 'active'
     WHERE l.id = $1 AND l.deleted_at IS NULL
     ORDER BY (l.assigned_to IS NOT NULL) DESC, c.launched_at DESC NULLS LAST
     LIMIT 1`,
    [leadId],
  );
  return row?.assignee ?? null;
}

/**
 * Finds the lead's open system-generated task, if any.
 *
 * `created_by IS NULL` is what distinguishes a system task from one a rep
 * created by hand — it lets the reply pipeline update its own placeholder in
 * place without ever overwriting a rep's manual task.
 */
export async function findOpenSystemTaskByLead(leadId: string): Promise<TaskRow | null> {
  return queryOne<TaskRow>(
    `SELECT ${TASK_COLS} FROM tasks
     WHERE lead_id = $1
       AND created_by IS NULL
       AND status IN ('pending', 'in_progress')
     ORDER BY created_at DESC
     LIMIT 1`,
    [leadId],
  );
}

export async function findTasks(filters: {
  status?: string;
  assignedTo?: string;
  limit: number;
}): Promise<TaskRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (filters.status) {
    conditions.push(`status = $${i++}`);
    params.push(filters.status);
  }
  if (filters.assignedTo) {
    conditions.push(`assigned_to = $${i++}`);
    params.push(filters.assignedTo);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(filters.limit);
  return query<TaskRow>(
    `SELECT ${TASK_COLS} FROM tasks ${where} ORDER BY due_at ASC NULLS LAST, created_at DESC LIMIT $${i}`,
    params,
  );
}

/**
 * Tasks visible to a non-privileged user: assigned to them, created by
 * them, or on lead ids supplied by the leads service. This repository only
 * queries the outreach module's tasks table.
 */
export async function findTasksVisibleToUser(filters: {
  userId: string;
  ownedLeadIds: string[];
  status?: string;
  assignedTo?: string;
  limit: number;
}): Promise<TaskRow[]> {
  const conditions: string[] = [
    `(t.assigned_to = $1 OR t.created_by = $1 OR t.lead_id = ANY($2::uuid[]))`,
  ];
  const params: unknown[] = [filters.userId, filters.ownedLeadIds];
  let i = 3;

  if (filters.status) {
    conditions.push(`t.status = $${i++}`);
    params.push(filters.status);
  }
  if (filters.assignedTo) {
    conditions.push(`t.assigned_to = $${i++}`);
    params.push(filters.assignedTo);
  }

  params.push(filters.limit);
  return query<TaskRow>(
    `SELECT ${TASK_COLS} FROM tasks t WHERE ${conditions.join(' AND ')} ORDER BY t.due_at ASC NULLS LAST, t.created_at DESC LIMIT $${i}`,
    params,
  );
}

export async function updateTask(
  id: string,
  fields: Partial<{
    assigned_to: string | null;
    status: string;
    due_at: string | null;
    title: string;
    description: string | null;
    completed_at: string | null;
    type: string;
  }>,
): Promise<TaskRow> {
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (fields.assigned_to !== undefined) {
    sets.push(`assigned_to = $${i++}`);
    params.push(fields.assigned_to);
  }
  if (fields.status !== undefined) {
    sets.push(`status = $${i++}`);
    params.push(fields.status);
    if (fields.status === 'completed') {
      sets.push(`completed_at = NOW()`);
    }
  }
  if (fields.due_at !== undefined) {
    sets.push(`due_at = $${i++}`);
    params.push(fields.due_at);
  }
  if (fields.title !== undefined) {
    sets.push(`title = $${i++}`);
    params.push(fields.title);
  }
  if (fields.description !== undefined) {
    sets.push(`description = $${i++}`);
    params.push(fields.description);
  }
  if (fields.type !== undefined) {
    sets.push(`type = $${i++}`);
    params.push(fields.type);
  }

  if (sets.length === 0) {
    const existing = await findTaskById(id);
    if (!existing) throw new AppError('Task not found', 404);
    return existing;
  }

  params.push(id);
  const sql = `UPDATE tasks SET ${sets.join(', ')} WHERE id = $${i} RETURNING ${TASK_COLS}`;
  const row = await queryOne<TaskRow>(sql, params);
  if (!row) throw new AppError('Task not found', 404);
  return row;
}

// ── Lead Activity Timeline ─────────────────────────────────────────────────

export async function findTimelineByLead(leadId: string, limit: number): Promise<TimelineEntry[]> {
  return query<TimelineEntry>(
    `SELECT
        id,
        'outreach_log' AS type,
        lead_id,
        campaign_id,
        status,
        channel,
        message_body AS body,
        created_at
      FROM outreach_logs
      WHERE lead_id = $1
    UNION ALL
    SELECT
        id,
        'task' AS type,
        lead_id,
        campaign_id,
        status,
        type AS channel,
        description AS body,
        created_at
      FROM tasks
      WHERE lead_id = $1
    ORDER BY created_at DESC
    LIMIT $2`,
    [leadId, limit],
  );
}

// ── AI Next Best Action ────────────────────────────────────────────────────

export async function findNextBestActionByLeadId(
  leadId: string,
): Promise<{ action: string; reason: string; confidence: number } | null> {
  const row = await queryOne<
    Pick<
      LeadAiProfileRow,
      'next_best_action' | 'next_best_action_reason' | 'next_best_action_confidence'
    >
  >(
    `SELECT next_best_action, next_best_action_reason, next_best_action_confidence
     FROM lead_ai_profiles
     WHERE lead_id = $1`,
    [leadId],
  );
  if (!row || !row.next_best_action) {
    return null;
  }
  return {
    action: row.next_best_action,
    reason: row.next_best_action_reason ?? '',
    confidence: row.next_best_action_confidence ?? 0,
  };
}
