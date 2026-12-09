import type { LeadEnrollmentOptions } from '../../shared/types/leadEnrollmentOptions';
import { pool, query, queryOne, withTransaction } from '../../shared/utils/db';
import { LeadStatus } from '../../shared/types';
import { encodeCursor } from '../../shared/utils/pagination';
import {
  LeadInput,
  ImportCrossSourceMatch,
  LeadListFilters,
  LeadRow,
  LeadSortBy,
  LeadTimelineEntry,
  LeadTimelineFilters,
  LeadTimelineResult,
} from './leads.types';

/** Minimal structural type for running queries on a transaction client. */
type Executor = { query: typeof pool.query };

async function queryOneOn<T extends object>(
  db: Executor,
  text: string,
  params?: unknown[],
): Promise<T | null> {
  const res = await db.query<T>(text, params);
  return res.rows[0] ?? null;
}

/** Update only the recipient whose email still matches the verified token. */
export async function optOutLeadByEmail(id: string, email: string): Promise<LeadRow | null> {
  return queryOne<LeadRow>(
    `UPDATE leads SET status = 'opted_out', updated_at = NOW()
     WHERE id = $1 AND lower(email) = $2 AND deleted_at IS NULL RETURNING ${COLS}`,
    [id, email.trim().toLowerCase()],
  );
}

/** Whitelist of sortable columns — the only place a column name reaches the SQL string. */
const SORT_COLUMNS: Record<LeadSortBy, string> = {
  created_at: 'created_at',
  updated_at: 'updated_at',
  business_name: 'business_name',
  contact_name: 'contact_name',
  email: 'email',
  industry: 'industry',
  location: 'location',
  lead_score: 'lead_score',
  deal_value: 'deal_value',
  status: 'status',
  classification: 'classification',
  next_follow_up_at: 'next_follow_up_at',
};

const COLS = `id, business_name, contact_name, phone, whatsapp_opt_in_phone, email, additional_emails, additional_phones, website, industry, location,
  country, google_rating, review_count, social_links, source_platform, lead_score,
  classification, status, assigned_to, pipeline_stage_id, custom_fields, tags, notes,
  deal_value, won_at, lost_at, next_follow_up_at, created_at, updated_at, deleted_at, scraper_log_id, google_place_id, google_contact_provenance`;

function jsonArray(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return JSON.stringify(value);
}

/**
 * Shared WHERE builder for the list and count queries so both always see the
 * identical filter set. The keyset cursor is only applied when `includeCursor`
 * is true (the count must span every page, not just the ones after the cursor).
 */
function buildLeadFilterClauses(
  filters: LeadListFilters,
  includeCursor: boolean,
): { conditions: string[]; params: unknown[] } {
  const conditions: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  let i = 1;

  if (filters.status) {
    conditions.push(`status = $${i++}`);
    params.push(filters.status);
  }
  if (filters.classification) {
    conditions.push(`classification = $${i++}`);
    params.push(filters.classification);
  }
  if (filters.source_platform) {
    conditions.push(`source_platform = $${i++}`);
    params.push(filters.source_platform);
  }
  if (filters.industry) {
    conditions.push(`industry = $${i++}`);
    params.push(filters.industry);
  }
  if (filters.country) {
    conditions.push(`country = $${i++}`);
    params.push(filters.country);
  }
  if (filters.assigned_to) {
    conditions.push(`assigned_to = $${i++}`);
    params.push(filters.assigned_to);
  }
  if (filters.pipeline_id) {
    conditions.push(
      `pipeline_stage_id IN (SELECT id FROM pipeline_stages WHERE pipeline_id = $${i++})`,
    );
    params.push(filters.pipeline_id);
  }
  if (filters.stage_id) {
    conditions.push(`pipeline_stage_id = $${i++}`);
    params.push(filters.stage_id);
  }
  if (filters.outreach_state === 'replied') {
    conditions.push(`EXISTS (SELECT 1 FROM outreach_logs AS outreach
      WHERE outreach.lead_id = leads.id AND (outreach.replied_at IS NOT NULL OR outreach.status = 'replied'))`);
  } else if (filters.outreach_state) {
    const contacted = `(first_contacted_at IS NOT NULL OR EXISTS (SELECT 1 FROM outreach_logs AS outreach
      WHERE outreach.lead_id = leads.id AND (outreach.sent_at IS NOT NULL OR outreach.replied_at IS NOT NULL
        OR outreach.status IN ('sent', 'delivered', 'opened', 'replied'))))`;
    conditions.push(filters.outreach_state === 'contacted' ? contacted : `NOT ${contacted}`);
  }
  if (filters.contact_availability) {
    const hasEmail = `EXISTS (SELECT 1 FROM unnest(ARRAY[email] || additional_emails) AS contact(value)
      WHERE trim(value) ~* '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
        AND trim(value) NOT ILIKE '%.local')`;
    const hasPhone = `EXISTS (SELECT 1 FROM unnest(ARRAY[phone] || additional_phones) AS contact(value)
      CROSS JOIN LATERAL (SELECT regexp_replace(value, '[[:space:]().-]', '', 'g') AS digits) AS normalized
      WHERE digits ~ '^[+]?[0-9]{6,15}$' AND digits !~ '^[+]0[0-9]{9,}$')`;
    const channelConditions = {
      email_only: `${hasEmail} AND NOT ${hasPhone}`,
      phone_only: `NOT ${hasEmail} AND ${hasPhone}`,
      both: `${hasEmail} AND ${hasPhone}`,
      missing: `NOT ${hasEmail} AND NOT ${hasPhone}`,
    };
    conditions.push(`(${channelConditions[filters.contact_availability]})`);
  }
  if (filters.search) {
    conditions.push(
      `(business_name ILIKE $${i} OR contact_name ILIKE $${i} OR email ILIKE $${i} OR phone ILIKE $${i})`,
    );
    params.push(`%${filters.search}%`);
    i++;
  }
  if (filters.exact_tag !== undefined) {
    conditions.push(`tags @> $${i++}::text[]`);
    params.push([filters.exact_tag]);
  }
  if (filters.tags && filters.tags.length > 0) {
    conditions.push(filters.tags_match === 'all' ? `tags @> $${i++}` : `tags && $${i++}`);
    params.push(filters.tags);
  }
  if (filters.exclude_tags && filters.exclude_tags.length > 0) {
    conditions.push(`NOT (COALESCE(tags, '{}'::text[]) && $${i++})`);
    params.push(filters.exclude_tags);
  }
  if (filters.created_after) {
    conditions.push(`created_at >= $${i++}`);
    params.push(filters.created_after);
  }
  if (filters.unclassified) {
    conditions.push(`classification IS NULL`);
  }
  if (includeCursor && filters.cursorTs && filters.cursorId) {
    conditions.push(`(created_at, id) < ($${i}, $${i + 1})`);
    params.push(filters.cursorTs, filters.cursorId);
    i += 2;
  }

  return { conditions, params };
}

/** Keyset cursors are only valid for the default newest-first ordering. */
function usesKeysetCursor(filters: LeadListFilters): boolean {
  const sortBy = filters.sortBy ?? 'created_at';
  const sortDir = filters.sortDir ?? 'desc';
  return filters.offset === undefined && sortBy === 'created_at' && sortDir === 'desc';
}

export async function findLeads(
  filters: LeadListFilters,
): Promise<{ rows: LeadRow[]; hasMore: boolean }> {
  const keyset = usesKeysetCursor(filters);
  const { conditions, params } = buildLeadFilterClauses(filters, keyset);

  const sortColumn = SORT_COLUMNS[filters.sortBy ?? 'created_at'];
  const sortDir = filters.sortDir === 'asc' ? 'ASC' : 'DESC';
  // `id` is the tiebreaker so ordering is total and paging never repeats a row.
  const orderBy = `ORDER BY ${sortColumn} ${sortDir} NULLS LAST, id DESC`;

  // Fetch one extra row to determine hasMore without a separate COUNT.
  const fetchLimit = filters.limit + 1;
  let sql = `SELECT ${COLS} FROM leads WHERE ${conditions.join(' AND ')}
    ${orderBy} LIMIT $${params.length + 1}`;
  params.push(fetchLimit);

  if (!keyset && filters.offset) {
    sql += ` OFFSET $${params.length + 1}`;
    params.push(filters.offset);
  }

  const rows = await query<LeadRow>(sql, params);
  const hasMore = rows.length > filters.limit;
  const trimmed = hasMore ? rows.slice(0, filters.limit) : rows;
  return { rows: trimmed, hasMore };
}

/** Total number of non-deleted leads matching the same filters, ignoring paging. */
export async function countLeads(filters: LeadListFilters): Promise<number> {
  const { conditions, params } = buildLeadFilterClauses(filters, false);
  const row = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM leads WHERE ${conditions.join(' AND ')}`,
    params,
  );
  return row ? Number(row.count) : 0;
}

export async function findLeadById(id: string): Promise<LeadRow | null> {
  return queryOne<LeadRow>(`SELECT ${COLS} FROM leads WHERE id = $1 AND deleted_at IS NULL`, [id]);
}

export async function findDueFollowUpLeads(
  limit = 100,
  after?: { nextFollowUpAt: string; id: string },
): Promise<Array<Pick<LeadRow, 'id' | 'business_name' | 'assigned_to' | 'next_follow_up_at'>>> {
  const cursorClause = after ? 'AND (next_follow_up_at, id) > ($2::timestamptz, $3::uuid)' : '';
  const params = after ? [limit, after.nextFollowUpAt, after.id] : [limit];
  const result = await pool.query<
    Pick<LeadRow, 'id' | 'business_name' | 'assigned_to' | 'next_follow_up_at'>
  >(
    `SELECT id, business_name, assigned_to, next_follow_up_at
       FROM leads
      WHERE deleted_at IS NULL
        AND status = 'active'
        AND assigned_to IS NOT NULL
        AND next_follow_up_at IS NOT NULL
        AND next_follow_up_at <= NOW()
        ${cursorClause}
      ORDER BY next_follow_up_at ASC, id ASC
      LIMIT $1`,
    params,
  );
  return result.rows;
}

/**
 * Locks a non-deleted lead row for an ownership transaction (`SELECT ...
 * FOR UPDATE`). Ownership orchestration must read through this (never the
 * unlocked `findLeadById`) before guarding or writing, so concurrent
 * assignments to the same lead serialize instead of double-assigning.
 */
export async function findLeadByIdForUpdate(id: string, client: Executor): Promise<LeadRow | null> {
  return queryOneOn<LeadRow>(
    client,
    `SELECT ${COLS} FROM leads WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [id],
  );
}

/**
 * Writes `leads.assigned_to` — the authoritative current owner. This is the
 * only sanctioned writer of the column for ownership changes; all callers
 * (assignments orchestration, lead updates, bulk updates) go through the
 * leads service, which pairs this write with history + notification.
 */
export async function updateLeadAssignment(
  leadId: string,
  userId: string | null,
  executor?: Executor,
): Promise<LeadRow> {
  const db = executor ?? pool;
  const row = await queryOneOn<LeadRow>(
    db,
    `UPDATE leads SET assigned_to = $1 WHERE id = $2 AND deleted_at IS NULL RETURNING ${COLS}`,
    [userId, leadId],
  );
  if (!row) throw new Error('Lead not found or deleted');
  return row;
}

/** Find an existing non-deleted lead in the same source matching email OR phone (dedup). */
export async function findExistingForDedup(
  email: string,
  phone: string,
  sourcePlatform: string,
  googlePlaceId?: string | null,
  executor?: Executor,
): Promise<LeadRow | null> {
  // Place identity takes precedence: branches can share phone numbers.
  if (googlePlaceId && sourcePlatform === 'google_business') {
    const sql = `SELECT ${COLS} FROM leads
       WHERE source_platform = $1 AND google_place_id = $2 AND deleted_at IS NULL
       LIMIT 1`;
    const params = [sourcePlatform, googlePlaceId];
    return executor ? queryOneOn<LeadRow>(executor, sql, params) : queryOne<LeadRow>(sql, params);
  }
  const sql = `SELECT ${COLS} FROM leads
     WHERE source_platform = $1
       AND deleted_at IS NULL
       AND google_place_id IS NULL
       AND ((length(trim($2)) > 0 AND lower(email) = lower($2))
         OR (length(trim($3)) > 0 AND phone = $3))
     LIMIT 1`;
  const params = [sourcePlatform, email, phone];
  return executor ? queryOneOn<LeadRow>(executor, sql, params) : queryOne<LeadRow>(sql, params);
}

export interface ImportContactIdentity {
  row: number;
  source: string;
  emails: string[];
  phones: string[];
}

export async function findCrossSourceImportMatches(
  identities: ImportContactIdentity[],
): Promise<ImportCrossSourceMatch[]> {
  if (!identities.length) return [];

  return query<ImportCrossSourceMatch>(
    `WITH incoming AS (
       SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS contact(row integer, source text, emails text[], phones text[])
     ), emails AS (
       SELECT row, source, unnest(emails) AS value FROM incoming
     ), phones AS (
       SELECT row, source, unnest(phones) AS value FROM incoming
     ), matches AS (
       SELECT emails.row, leads.id, leads.business_name, leads.source_platform, 'email' AS channel
       FROM leads
       CROSS JOIN LATERAL unnest(ARRAY[leads.email] || leads.additional_emails) AS address(value)
       JOIN emails ON emails.value = lower(trim(address.value)) AND emails.source <> leads.source_platform
       WHERE leads.deleted_at IS NULL
       UNION ALL
       SELECT phones.row, leads.id, leads.business_name, leads.source_platform, 'phone' AS channel
       FROM leads
       CROSS JOIN LATERAL unnest(ARRAY[leads.phone] || leads.additional_phones) AS number(value)
       JOIN phones ON phones.value = trim(number.value) AND phones.source <> leads.source_platform
       WHERE leads.deleted_at IS NULL
     ), candidates AS (
       SELECT row, id, business_name, source_platform, array_agg(DISTINCT channel ORDER BY channel) AS channels
       FROM matches GROUP BY row, id, business_name, source_platform
     ), ranked AS (
       SELECT *, count(*) OVER (PARTITION BY row)::integer AS candidate_count,
         row_number() OVER (PARTITION BY row ORDER BY cardinality(channels) DESC, business_name, id) AS rank
       FROM candidates
     )
     SELECT row, id AS lead_id, business_name, source_platform, channels, candidate_count
     FROM ranked WHERE rank = 1 ORDER BY row`,
    [JSON.stringify(identities)],
  );
}

/** All non-deleted leads created by a given scraper run, newest first. */
export async function findLeadsByScraperLogId(scraperLogId: string): Promise<LeadRow[]> {
  return query<LeadRow>(
    `SELECT ${COLS} FROM leads
     WHERE scraper_log_id = $1
       AND deleted_at IS NULL
     ORDER BY created_at DESC`,
    [scraperLogId],
  );
}

/** Non-deleted leads matching the given IDs — used to look up duplicate matches. */
export async function findLeadsByIds(ids: string[]): Promise<LeadRow[]> {
  if (ids.length === 0) return [];
  return query<LeadRow>(
    `SELECT ${COLS} FROM leads
     WHERE id = ANY($1::uuid[])
       AND deleted_at IS NULL
     ORDER BY created_at DESC`,
    [ids],
  );
}

/** Return the lead ids owned by one sales representative for task scoping. */
export async function findLeadIdsByOwner(userId: string): Promise<string[]> {
  const rows = await query<{ id: string }>(
    `SELECT id FROM leads WHERE assigned_to = $1 AND deleted_at IS NULL`,
    [userId],
  );
  return rows.map((row) => row.id);
}

export async function insertLead(input: LeadInput, executor?: Executor): Promise<LeadRow> {
  const sql = `INSERT INTO leads (
     business_name, contact_name, phone, email, website, industry, location, country,
     google_rating, review_count, social_links, source_platform, lead_score, classification,
     status, assigned_to, pipeline_stage_id, custom_fields, tags, notes, deal_value, scraper_log_id, google_place_id, google_contact_provenance,
     additional_emails, additional_phones
   ) VALUES (
     $1, $2, $3, lower($4), $5, $6, $7, $8,
     $9, $10, $11::jsonb, $12, 0, NULL,
     'active', $13, $14, $15::jsonb, COALESCE($16, '{}'::text[]), $17, $18, $19, $20, $21::jsonb,
     $22::text[], $23::text[]
   )
   RETURNING ${COLS}`;
  const params = [
    input.business_name,
    input.contact_name,
    input.phone,
    input.email,
    input.website ?? null,
    input.industry,
    input.location,
    input.country ?? null,
    input.google_rating ?? null,
    input.review_count ?? null,
    jsonArray(input.social_links),
    input.source_platform,
    input.assigned_to ?? null,
    input.pipeline_stage_id ?? null,
    jsonArray(input.custom_fields) ?? '{}',
    input.tags ?? null,
    input.notes ?? null,
    input.deal_value ?? null,
    input.scraper_log_id ?? null,
    input.google_place_id ?? null,
    jsonArray(input.google_contact_provenance),
    input.additional_emails ?? [],
    input.additional_phones ?? [],
  ];
  const row = executor
    ? await queryOneOn<LeadRow>(executor, sql, params)
    : await queryOne<LeadRow>(sql, params);
  if (!row) throw new Error('Failed to insert lead');
  return row;
}

export async function updateLead(
  id: string,
  input: Partial<LeadInput>,
  executor?: Executor,
): Promise<LeadRow> {
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  // Scalar columns; email is lower-cased to match the dedup index.
  const scalars: [keyof LeadInput, string, boolean][] = [
    ['business_name', 'business_name', false],
    ['contact_name', 'contact_name', false],
    ['phone', 'phone', false],
    ['email', 'email', true], // lower-case
    ['website', 'website', false],
    ['industry', 'industry', false],
    ['location', 'location', false],
    ['country', 'country', false],
    ['google_rating', 'google_rating', false],
    ['review_count', 'review_count', false],
    ['source_platform', 'source_platform', false],
    ['assigned_to', 'assigned_to', false],
    ['pipeline_stage_id', 'pipeline_stage_id', false],
    ['notes', 'notes', false],
    ['deal_value', 'deal_value', false],
    ['next_follow_up_at', 'next_follow_up_at', false],
  ];

  for (const [key, col, lower] of scalars) {
    if (key in input && input[key] !== undefined) {
      const val = input[key] ?? null;
      sets.push(lower ? `${col} = lower($${i++})` : `${col} = $${i++}`);
      params.push(val);
    }
  }

  if (input.whatsapp_opted_in === true) {
    if (input.phone === undefined) {
      sets.push('whatsapp_opt_in_phone = phone');
    } else {
      sets.push(`whatsapp_opt_in_phone = $${i++}`);
      params.push(input.phone);
    }
  } else if (input.whatsapp_opted_in === false) {
    sets.push('whatsapp_opt_in_phone = NULL');
  } else if (input.phone !== undefined) {
    sets.push(
      `whatsapp_opt_in_phone = CASE WHEN phone = $${i++} THEN whatsapp_opt_in_phone ELSE NULL END`,
    );
    params.push(input.phone);
  }

  if (input.social_links !== undefined) {
    sets.push(`social_links = $${i++}::jsonb`);
    params.push(jsonArray(input.social_links));
  }
  if (input.custom_fields !== undefined) {
    sets.push(`custom_fields = $${i++}::jsonb`);
    params.push(jsonArray(input.custom_fields) ?? '{}');
  }
  if (input.tags !== undefined) {
    sets.push(`tags = $${i++}`);
    params.push(input.tags ?? []);
  }
  if (input.additional_emails !== undefined) {
    sets.push(`additional_emails = $${i++}::text[]`);
    params.push(input.additional_emails);
  }
  if (input.additional_phones !== undefined) {
    sets.push(`additional_phones = $${i++}::text[]`);
    params.push(input.additional_phones);
  }

  if (sets.length === 0) {
    // Nothing to update; return current row.
    const current = executor
      ? await queryOneOn<LeadRow>(
          executor,
          `SELECT ${COLS} FROM leads WHERE id = $1 AND deleted_at IS NULL`,
          [id],
        )
      : await findLeadById(id);
    if (!current) throw new Error('Lead not found or deleted');
    return current;
  }

  params.push(id);
  const row = await queryOneOn<LeadRow>(
    executor ?? pool,
    `UPDATE leads SET ${sets.join(', ')} WHERE id = $${i} AND deleted_at IS NULL RETURNING ${COLS}`,
    params,
  );
  if (!row) throw new Error('Lead not found or deleted');
  return row;
}

export async function softDeleteLead(id: string): Promise<void> {
  await pool.query(`UPDATE leads SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL`, [
    id,
  ]);
}

/**
 * Set the classification on up to 500 leads in a single UPDATE.
 * Returns the count of rows actually changed.
 */
export async function bulkClassifyLeads(
  ids: string[],
  classification: import('../../shared/types').LeadClassification,
): Promise<number> {
  if (ids.length === 0) return 0;
  // Build $1, $2, ... $N for the id list; classification is the last param.
  const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(', ');
  const classParam = `$${ids.length + 1}`;
  const result = await pool.query(
    `UPDATE leads
        SET classification = ${classParam}, updated_at = NOW()
      WHERE id IN (${placeholders})
        AND deleted_at IS NULL
        AND status NOT IN ('won', 'lost', 'opted_out')`,
    [...ids, classification],
  );
  return result.rowCount ?? 0;
}

export async function updateLeadStatus(id: string, status: 'active' | 'paused'): Promise<LeadRow> {
  const row = await queryOne<LeadRow>(
    `UPDATE leads SET status = $1 WHERE id = $2 AND deleted_at IS NULL RETURNING ${COLS}`,
    [status, id],
  );
  if (!row) throw new Error('Lead not found or deleted');
  return row;
}

/**
 * Applies the outcome of a pipeline stage move: 'won' and 'lost' stamp their
 * respective close timestamp (and clear the other); 'active' reopens the deal
 * and clears both. Used only when the destination/origin stage crosses a
 * terminal boundary — see resolveTerminalStatus() in pipeline.service.ts.
 */
export async function updateLeadOutcome(
  id: string,
  outcome: 'won' | 'lost' | 'active',
  executor?: Executor,
): Promise<LeadRow> {
  const row = await queryOneOn<LeadRow>(
    executor ?? pool,
    `UPDATE leads
     SET status = CASE WHEN status = 'opted_out' THEN status ELSE $1 END,
         won_at = CASE WHEN status = 'opted_out' THEN won_at WHEN $1 = 'won' THEN NOW() ELSE NULL END,
         lost_at = CASE WHEN status = 'opted_out' THEN lost_at WHEN $1 = 'lost' THEN NOW() ELSE NULL END
     WHERE id = $2 AND deleted_at IS NULL
     RETURNING ${COLS}`,
    [outcome, id],
  );
  if (!row) throw new Error('Lead not found or deleted');
  return row;
}

/** Transactional hook reserved for future cross-table lead operations. */
export async function runInTransaction<T>(
  fn: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(fn);
}

export interface LeadActivityEntry {
  id: string;
  kind: 'audit' | 'outreach';
  action: string | null;
  channel: string | null;
  status: string | null;
  actor_id: string | null;
  old_value: unknown;
  new_value: unknown;
  created_at: string;
}

/** Returns merged audit_logs + outreach_logs for a lead, newest first. */
export async function findActivityForLead(
  leadId: string,
  limit: number,
): Promise<LeadActivityEntry[]> {
  const rows = await query<LeadActivityEntry>(
    `SELECT id, 'audit' AS kind, action, NULL AS channel, NULL AS status,
            user_id AS actor_id, old_value, new_value, created_at
       FROM audit_logs
      WHERE entity_type = 'lead' AND entity_id = $1
     UNION ALL
     SELECT id, 'outreach' AS kind, NULL AS action, channel::text, status::text,
            NULL AS actor_id, NULL AS old_value, NULL AS new_value, created_at
       FROM outreach_logs
      WHERE lead_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [leadId, limit],
  );
  return rows;
}

export async function bulkUpdateLeads(
  ids: string[],
  input: Partial<LeadInput>,
  appendTags = false,
  executor: Executor = pool,
  removeTags = false,
): Promise<number> {
  if (ids.length === 0) return 0;

  const sets: string[] = ['updated_at = NOW()'];
  const params: unknown[] = [];
  let i = 1;

  const scalars: [keyof LeadInput, string, boolean][] = [
    ['business_name', 'business_name', false],
    ['contact_name', 'contact_name', false],
    ['phone', 'phone', false],
    ['email', 'email', true],
    ['website', 'website', false],
    ['industry', 'industry', false],
    ['location', 'location', false],
    ['country', 'country', false],
    ['google_rating', 'google_rating', false],
    ['review_count', 'review_count', false],
    ['source_platform', 'source_platform', false],
    ['assigned_to', 'assigned_to', false],
    ['pipeline_stage_id', 'pipeline_stage_id', false],
    ['notes', 'notes', false],
    ['deal_value', 'deal_value', false],
    ['next_follow_up_at', 'next_follow_up_at', false],
  ];

  for (const [key, col, lower] of scalars) {
    if (key in input && input[key] !== undefined) {
      const val = input[key] ?? null;
      sets.push(lower ? `${col} = lower($${i++})` : `${col} = $${i++}`);
      params.push(val);
    }
  }

  if (input.phone !== undefined) {
    sets.push(
      `whatsapp_opt_in_phone = CASE WHEN phone = $${i++} THEN whatsapp_opt_in_phone ELSE NULL END`,
    );
    params.push(input.phone);
  }

  if (input.social_links !== undefined) {
    sets.push(`social_links = $${i++}::jsonb`);
    params.push(jsonArray(input.social_links));
  }
  if (input.custom_fields !== undefined) {
    sets.push(`custom_fields = $${i++}::jsonb`);
    params.push(jsonArray(input.custom_fields) ?? '{}');
  }
  if (input.tags !== undefined) {
    sets.push(
      appendTags
        ? `tags = ARRAY(SELECT DISTINCT tag FROM unnest(COALESCE(tags, '{}'::text[]) || $${i++}::text[]) AS tag)`
        : removeTags
          ? `tags = ARRAY(SELECT tag FROM unnest(COALESCE(tags, '{}'::text[])) AS tag
              WHERE NOT (tag = ANY($${i++}::text[])))`
          : `tags = $${i++}`,
    );
    params.push(input.tags ?? []);
  }
  if (input.additional_emails !== undefined) {
    sets.push(`additional_emails = $${i++}::text[]`);
    params.push(input.additional_emails);
  }
  if (input.additional_phones !== undefined) {
    sets.push(`additional_phones = $${i++}::text[]`);
    params.push(input.additional_phones);
  }

  if (sets.length === 1) {
    return 0;
  }

  params.push(ids);
  const sql = `UPDATE leads SET ${sets.join(', ')} WHERE id = ANY($${i}::uuid[]) AND deleted_at IS NULL`;
  const res = await executor.query(sql, params);
  return res.rowCount ?? 0;
}

export async function bulkPauseLeads(ids: string[], status: LeadStatus): Promise<number> {
  if (ids.length === 0) return 0;
  const sourceStatusFilter = status === 'paused' ? "'active'" : "'paused'";
  const res = await pool.query(
    `UPDATE leads SET status = $1, updated_at = NOW() WHERE id = ANY($2::uuid[]) AND deleted_at IS NULL AND status = ${sourceStatusFilter}`,
    [status, ids],
  );
  return res.rowCount ?? 0;
}

/** Only labels, excluding deleted leads; no lead identities or contact data. */
export async function findLeadTimeline(filters: LeadTimelineFilters): Promise<LeadTimelineResult> {
  const params: unknown[] = [filters.leadId];
  // $1 is always the lead id, shared by both UNION branches.
  let i = 1;
  const push = (value: unknown): string => {
    i += 1;
    params.push(value);
    return `$${i}`;
  };

  const activityTypesForKind = (kind: LeadTimelineFilters['kind']): string[] | null => {
    if (kind === 'notes') return ['note'];
    if (kind === 'system') return ['status_change', 'assignment_change'];
    if (kind === 'messages') return ['call', 'whatsapp', 'email'];
    return null;
  };

  const channelSets = (
    channel: LeadTimelineFilters['channel'],
  ): { act: string[]; log: string[] } => {
    switch (channel) {
      case 'whatsapp':
        return { act: ['whatsapp'], log: ['whatsapp'] };
      case 'email':
        return { act: ['email'], log: ['email'] };
      case 'sms':
        return { act: [], log: ['sms'] };
      case 'call':
      case 'phone_call':
        return { act: ['call'], log: ['phone_call'] };
      default:
        return { act: [], log: [] };
    }
  };

  const channel = filters.channel ? channelSets(filters.channel) : null;

  // An author filter only matches activity rows (sent messages carry no
  // author), so the log branch is excluded whenever it is set.
  const includeLogs =
    (filters.kind === 'all' || filters.kind === 'messages') &&
    !filters.authorId &&
    !filters.pinnedOnly &&
    (!channel || channel.log.length > 0);
  const includeActivities =
    filters.kind === 'all' ||
    filters.kind === 'notes' ||
    filters.kind === 'system' ||
    filters.kind === 'messages';

  const branches: string[] = [];

  // Channels with no activity rows (e.g. sms) exclude this branch entirely.
  if (includeActivities && (!channel || channel.act.length > 0)) {
    const conds = ['a.lead_id = $1'];
    const kindTypes = activityTypesForKind(filters.kind);
    if (kindTypes) {
      const placeholders = kindTypes.map((t) => push(t)).join(', ');
      conds.push(`a.type IN (${placeholders})`);
    }
    if (channel) {
      const placeholders = channel.act.map((t) => push(t)).join(', ');
      conds.push(`a.type IN (${placeholders})`);
    }
    if (filters.pinnedOnly) {
      conds.push(`a.type = 'note'`);
      conds.push(`COALESCE((a.metadata->>'pinned')::boolean, false) = true`);
    }
    if (filters.authorId) conds.push(`a.user_id = ${push(filters.authorId)}`);
    if (filters.search) {
      const p = push(`%${filters.search}%`);
      conds.push(
        `(a.metadata->>'note' ILIKE ${p} OR a.metadata->>'outcome_label' ILIKE ${p} OR u.name ILIKE ${p})`,
      );
    }
    if (filters.dateFrom) conds.push(`a.created_at >= ${push(filters.dateFrom)}`);
    if (filters.dateTo) conds.push(`a.created_at <= ${push(filters.dateTo)}`);

    branches.push(
      `SELECT a.id, 'activity' AS source, a.type AS activity_type,
              NULL::text AS channel, NULL::text AS status,
              a.metadata, NULL::text AS message_body, NULL::int AS step_number,
              NULL::text AS error_message,
              a.user_id AS author_id, u.name AS author_name,
              COALESCE((a.metadata->>'pinned')::boolean, false) AS is_pinned,
              a.created_at
         FROM activities a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE ${conds.join(' AND ')}`,
    );
  }

  if (includeLogs) {
    const conds = ['l.lead_id = $1'];
    if (channel && channel.log.length > 0) {
      const placeholders = channel.log.map((t) => push(t)).join(', ');
      conds.push(`l.channel IN (${placeholders})`);
    }
    if (filters.search) {
      const p = push(`%${filters.search}%`);
      conds.push(
        `(l.message_body ILIKE ${p} OR l.error_message ILIKE ${p} OR l.status::text ILIKE ${p})`,
      );
    }
    if (filters.dateFrom) conds.push(`l.created_at >= ${push(filters.dateFrom)}`);
    if (filters.dateTo) conds.push(`l.created_at <= ${push(filters.dateTo)}`);

    branches.push(
      `SELECT l.id, 'message' AS source, NULL AS activity_type,
              l.channel::text AS channel, l.status::text AS status,
              NULL::jsonb AS metadata, l.message_body, l.step_number, l.error_message,
              NULL::uuid AS author_id, NULL::text AS author_name,
              false AS is_pinned, l.created_at
         FROM outreach_logs l
        WHERE ${conds.join(' AND ')}`,
    );
  }

  if (branches.length === 0) {
    return { items: [], meta: { limit: filters.limit, hasMore: false } };
  }

  let outerWhere = '';
  if (filters.cursorTs && filters.cursorId) {
    const ts = push(filters.cursorTs);
    const id = push(filters.cursorId);
    outerWhere = `WHERE (t.created_at, t.id) < (${ts}, ${id})`;
  }

  const fetchLimit = filters.limit + 1;
  const rows = await query<LeadTimelineEntry>(
    `SELECT * FROM (${branches.join(' UNION ALL ')}) t
     ${outerWhere}
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT $${params.length + 1}`,
    [...params, fetchLimit],
  );

  const hasMore = rows.length > filters.limit;
  const items = hasMore ? rows.slice(0, filters.limit) : rows;

  let nextCursor: string | undefined;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    nextCursor = encodeCursor({ ts: last.created_at, id: last.id });
  }

  return {
    items,
    meta: {
      limit: filters.limit,
      hasMore,
      ...(nextCursor ? { nextCursor } : {}),
    },
  };
}

export async function findLeadEnrollmentOptions(): Promise<LeadEnrollmentOptions> {
  const result = await pool.query<LeadEnrollmentOptions>(
    `SELECT
       ARRAY(SELECT DISTINCT source_platform FROM leads
         WHERE deleted_at IS NULL AND btrim(source_platform) <> ''
         ORDER BY source_platform) AS sources,
       ARRAY(SELECT DISTINCT tag FROM leads CROSS JOIN LATERAL unnest(tags) AS tag
         WHERE deleted_at IS NULL AND btrim(tag) <> ''
         ORDER BY tag) AS tags`,
  );
  return result.rows[0] ?? { sources: [], tags: [] };
}
