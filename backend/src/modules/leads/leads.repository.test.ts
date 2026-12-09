jest.mock('../../shared/utils/db', () => ({
  pool: { query: jest.fn() },
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

import { pool, query, queryOne, withTransaction } from '../../shared/utils/db';
import {
  bulkUpdateLeads,
  findLeadEnrollmentOptions,
  findLeads,
  countLeads,
  findLeadById,
  findDueFollowUpLeads,
  findExistingForDedup,
  findLeadsByScraperLogId,
  findLeadsByIds,
  insertLead,
  updateLead,
  softDeleteLead,
  updateLeadStatus,
  updateLeadOutcome,
  runInTransaction,
  findActivityForLead,
  findLeadTimeline,
} from './leads.repository';
import { LeadInput, LeadListFilters, LeadRow } from './leads.types';

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockPoolQuery = pool.query as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

const sampleRow: LeadRow = {
  id: 'lead-1',
  business_name: 'Acme',
  contact_name: 'Jane',
  phone: '+15551234567',
  email: 'jane@acme.test',
  website: null,
  industry: 'tech',
  location: 'NYC',
  country: null,
  google_rating: null,
  review_count: null,
  social_links: null,
  source_platform: 'manual',
  lead_score: 0,
  classification: null,
  status: 'active',
  assigned_to: null,
  pipeline_stage_id: null,
  custom_fields: {},
  tags: [],
  notes: null,
  deal_value: null,
  won_at: null,
  lost_at: null,
  next_follow_up_at: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
  scraper_log_id: null,
};

beforeEach(() => jest.clearAllMocks());

describe('findLeads', () => {
  it('preserves literal comma tags and intersects them with contact status for rows and totals', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    mockQueryOne.mockResolvedValue({ count: '1' });
    const filters: LeadListFilters = {
      limit: 25,
      exact_tag: ' Schools, Bengaluru ',
      tags: ['contacted'],
    };
    await findLeads(filters);
    await countLeads(filters);
    for (const [sql, params] of [mockQuery.mock.calls[0], mockQueryOne.mock.calls[0]]) {
      expect(sql).toContain('tags @> $1::text[]');
      expect(sql).toContain('tags && $2');
      expect(params.slice(0, 2)).toEqual([[' Schools, Bengaluru '], ['contacted']]);
    }
  });

  it('returns rows with no filters and hasMore false', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    const filters: LeadListFilters = { limit: 20 };
    const result = await findLeads(filters);

    expect(result.rows).toEqual([sampleRow]);
    expect(result.hasMore).toBe(false);

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('deleted_at IS NULL');
    expect(sql).toContain('ORDER BY created_at DESC');
    // only the fetchLimit param (limit + 1)
    expect(params).toEqual([21]);
  });

  it('applies every scalar filter and trims when hasMore', async () => {
    // limit 2, return 3 rows -> hasMore true and trimmed to 2
    const rows = [sampleRow, { ...sampleRow, id: 'lead-2' }, { ...sampleRow, id: 'lead-3' }];
    mockQuery.mockResolvedValue(rows);

    const filters: LeadListFilters = {
      limit: 2,
      status: 'active',
      classification: 'hot',
      source_platform: 'manual',
      industry: 'tech',
      country: 'US',
      assigned_to: 'user-1',
      search: 'acme',
      tags: ['vip', 'new'],
      cursorTs: '2026-01-01T00:00:00Z',
      cursorId: 'lead-0',
    };
    const result = await findLeads(filters);

    expect(result.hasMore).toBe(true);
    expect(result.rows).toHaveLength(2);

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('status = $1');
    expect(sql).toContain('classification = $2');
    expect(sql).toContain('source_platform = $3');
    expect(sql).toContain('industry = $4');
    expect(sql).toContain('country = $5');
    expect(sql).toContain('assigned_to = $6');
    expect(sql).toContain('ILIKE $7');
    expect(sql).toContain('tags && $8');
    expect(sql).toContain('(created_at, id) < ($9, $10)');
    expect(params).toEqual([
      'active',
      'hot',
      'manual',
      'tech',
      'US',
      'user-1',
      '%acme%',
      ['vip', 'new'],
      '2026-01-01T00:00:00Z',
      'lead-0',
      3, // fetchLimit
    ]);
  });

  it('ignores empty tags array and partial cursor', async () => {
    mockQuery.mockResolvedValue([]);
    const filters: LeadListFilters = {
      limit: 10,
      tags: [],
      cursorTs: '2026-01-01T00:00:00Z',
      // cursorId missing -> cursor branch skipped
    };
    const result = await findLeads(filters);
    expect(result.rows).toEqual([]);
    expect(result.hasMore).toBe(false);

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).not.toContain('tags &&');
    expect(sql).not.toContain('(created_at, id) <');
    expect(params).toEqual([11]);
  });

  it('applies exclude_tags condition when provided', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    const filters: LeadListFilters = {
      limit: 10,
      exclude_tags: ['contacted'],
    };
    const result = await findLeads(filters);
    expect(result.rows).toEqual([sampleRow]);

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain("NOT (COALESCE(tags, '{}'::text[]) && $1)");
    expect(params).toEqual([['contacted'], 11]);
  });
});

describe('findLeadById', () => {
  it('returns row when found', async () => {
    mockQueryOne.mockResolvedValue(sampleRow);
    const result = await findLeadById('lead-1');
    expect(result).toEqual(sampleRow);
    expect(mockQueryOne).toHaveBeenCalledWith(
      expect.stringContaining('WHERE id = $1 AND deleted_at IS NULL'),
      ['lead-1'],
    );
  });

  it('returns null when not found', async () => {
    mockQueryOne.mockResolvedValue(null);
    expect(await findLeadById('missing')).toBeNull();
  });
});

describe('findDueFollowUpLeads', () => {
  it('uses a stable timestamp and id cursor for later pages', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });
    const cursor = {
      nextFollowUpAt: '2026-10-01T09:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000001',
    };

    await findDueFollowUpLeads(25, cursor);

    const [sql, params] = mockPoolQuery.mock.calls[0];
    expect(sql).toContain('(next_follow_up_at, id) > ($2::timestamptz, $3::uuid)');
    expect(sql).toContain('ORDER BY next_follow_up_at ASC, id ASC');
    expect(params).toEqual([25, cursor.nextFollowUpAt, cursor.id]);
  });
});

describe('findExistingForDedup', () => {
  it('uses Google place identity rather than a shared contact', async () => {
    mockQueryOne.mockResolvedValue(null);
    await findExistingForDedup(
      'no-reply@chain.test',
      '+15551234567',
      'google_business',
      'branch-a',
    );
    expect(mockQueryOne).toHaveBeenCalledWith(expect.stringContaining('google_place_id = $2'), [
      'google_business',
      'branch-a',
    ]);
    expect(mockQueryOne.mock.calls[0][0]).not.toContain('lower(email) =');
  });

  it('keeps contact deduplication for leads without provider identity', async () => {
    mockQueryOne.mockResolvedValue(null);
    await findExistingForDedup('a@chain.test', '+15551234567', 'google_business');
    expect(mockQueryOne.mock.calls[0][0]).toContain('google_place_id IS NULL');
  });

  it('queries with source, email and phone', async () => {
    mockQueryOne.mockResolvedValue(sampleRow);
    const result = await findExistingForDedup('jane@acme.test', '+15551234567', 'manual');
    expect(result).toEqual(sampleRow);
    expect(mockQueryOne).toHaveBeenCalledWith(expect.stringContaining('source_platform = $1'), [
      'manual',
      'jane@acme.test',
      '+15551234567',
    ]);
  });

  it('returns null when no duplicate', async () => {
    mockQueryOne.mockResolvedValue(null);
    expect(await findExistingForDedup('a@b.c', '1', 'manual')).toBeNull();
  });
});

describe('findLeads sorting and offset paging', () => {
  it('orders by a whitelisted column with the requested direction', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    await findLeads({ limit: 10, sortBy: 'business_name', sortDir: 'asc' });

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain('ORDER BY business_name ASC NULLS LAST, id DESC');
  });

  it('appends OFFSET and ignores the cursor when offset paging', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    await findLeads({
      limit: 25,
      offset: 50,
      cursorTs: '2026-01-01T00:00:00Z',
      cursorId: 'lead-0',
    });

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('OFFSET $2');
    expect(sql).not.toContain('(created_at, id) <');
    expect(params).toEqual([26, 50]);
  });

  it('keeps keyset cursor paging for the default ordering', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    await findLeads({ limit: 25, cursorTs: '2026-01-01T00:00:00Z', cursorId: 'lead-0' });

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain('(created_at, id) <');
    expect(sql).not.toContain('OFFSET');
  });
});

describe('countLeads', () => {
  it('counts rows for the same filters, ignoring the cursor', async () => {
    mockQueryOne.mockResolvedValue({ count: '137' });
    const total = await countLeads({
      limit: 25,
      status: 'active',
      cursorTs: '2026-01-01T00:00:00Z',
      cursorId: 'lead-0',
    });

    expect(total).toBe(137);
    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(sql).toContain('SELECT COUNT(*)::text AS count');
    expect(sql).toContain('status = $1');
    expect(sql).not.toContain('(created_at, id) <');
    expect(params).toEqual(['active']);
  });

  it('returns 0 when the count query yields no row', async () => {
    mockQueryOne.mockResolvedValue(null);
    expect(await countLeads({ limit: 25 })).toBe(0);
  });
});

describe('findLeadsByScraperLogId', () => {
  it('returns leads created by the given run, newest first', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    const result = await findLeadsByScraperLogId('log-1');
    expect(result).toEqual([sampleRow]);
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('scraper_log_id = $1'), [
      'log-1',
    ]);
  });

  it('returns an empty array when the run created no leads', async () => {
    mockQuery.mockResolvedValue([]);
    expect(await findLeadsByScraperLogId('log-2')).toEqual([]);
  });
});

describe('findLeadsByIds', () => {
  it('returns leads matching the given IDs', async () => {
    mockQuery.mockResolvedValue([sampleRow]);
    const result = await findLeadsByIds(['lead-1']);
    expect(result).toEqual([sampleRow]);
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('id = ANY($1::uuid[])'), [
      ['lead-1'],
    ]);
  });

  it('returns an empty array without querying when given no IDs', async () => {
    const result = await findLeadsByIds([]);
    expect(result).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('insertLead', () => {
  it('inserts with optional fields defaulted to null and serialized json', async () => {
    mockQueryOne.mockResolvedValue(sampleRow);
    const input: LeadInput = {
      business_name: 'Acme',
      contact_name: 'Jane',
      phone: '+15551234567',
      email: 'jane@acme.test',
      industry: 'tech',
      location: 'NYC',
      source_platform: 'manual',
    };
    const result = await insertLead(input);
    expect(result).toEqual(sampleRow);

    const [, params] = mockQueryOne.mock.calls[0];
    // website ?? null, country ?? null etc.
    expect(params[4]).toBeNull(); // website
    expect(params[7]).toBeNull(); // country
    expect(params[10]).toBeNull(); // social_links jsonArray(undefined) -> null
    expect(params[14]).toBe('{}'); // custom_fields default
    expect(params[15]).toBeNull(); // tags ?? null
    expect(params[21]).toEqual([]); // additional emails
    expect(params[22]).toEqual([]); // additional phones
  });

  it('serializes provided json fields', async () => {
    mockQueryOne.mockResolvedValue(sampleRow);
    const input: LeadInput = {
      business_name: 'Acme',
      contact_name: 'Jane',
      phone: '1',
      email: 'jane@acme.test',
      industry: 'tech',
      location: 'NYC',
      source_platform: 'manual',
      website: 'https://acme.test',
      country: 'US',
      google_rating: 4.5,
      review_count: 12,
      social_links: { fb: 'x' },
      custom_fields: { tier: 'gold' },
      tags: ['vip'],
      additional_emails: ['other@acme.test'],
      additional_phones: ['+15557654321'],
      notes: 'hello',
      assigned_to: 'user-1',
      pipeline_stage_id: 'stage-1',
    };
    await insertLead(input);
    const [, params] = mockQueryOne.mock.calls[0];
    expect(params[10]).toBe(JSON.stringify({ fb: 'x' }));
    expect(params[14]).toBe(JSON.stringify({ tier: 'gold' }));
    expect(params[15]).toEqual(['vip']);
    expect(params[21]).toEqual(['other@acme.test']);
    expect(params[22]).toEqual(['+15557654321']);
  });

  it('throws when insert returns null', async () => {
    mockQueryOne.mockResolvedValue(null);
    const input: LeadInput = {
      business_name: 'Acme',
      contact_name: 'Jane',
      phone: '1',
      email: 'jane@acme.test',
      industry: 'tech',
      location: 'NYC',
      source_platform: 'manual',
    };
    await expect(insertLead(input)).rejects.toThrow('Failed to insert lead');
  });
});

describe('updateLead', () => {
  it('replaces optional contact lists when supplied', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [sampleRow] });
    await updateLead('lead-1', {
      additional_emails: ['other@acme.test'],
      additional_phones: ['+15557654321'],
    });
    const [sql, params] = mockPoolQuery.mock.calls[0];
    expect(sql).toContain('additional_emails = $1::text[]');
    expect(sql).toContain('additional_phones = $2::text[]');
    expect(params).toEqual([['other@acme.test'], ['+15557654321'], 'lead-1']);
  });

  it('updates scalar + json + tags fields with correct SQL', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [sampleRow] });
    const result = await updateLead('lead-1', {
      business_name: 'New Name',
      email: 'NEW@ACME.TEST',
      social_links: { fb: 'y' },
      custom_fields: { tier: 'silver' },
      tags: ['a'],
    });
    expect(result).toEqual(sampleRow);

    const [sql, params] = mockPoolQuery.mock.calls[0];
    expect(sql).toContain('business_name = $1');
    expect(sql).toContain('email = lower($2)'); // lower-cased branch
    expect(sql).toContain('social_links = $3::jsonb');
    expect(sql).toContain('custom_fields = $4::jsonb');
    expect(sql).toContain('tags = $5');
    expect(sql).toContain('WHERE id = $6');
    // last param is id
    expect(params[params.length - 1]).toBe('lead-1');
  });

  it('handles null scalar value and empty tags / null json', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [sampleRow] });
    await updateLead('lead-1', {
      website: null, // val ?? null branch
      social_links: null, // jsonArray(null) -> null
      custom_fields: null, // jsonArray(null) ?? '{}' -> '{}'
      tags: undefined as unknown as string[], // not present; skip — use explicit below
    });
    const [, params] = mockPoolQuery.mock.calls[0];
    // website null, social_links null, custom_fields '{}'
    expect(params).toContain(null);
    expect(params).toContain('{}');
  });

  it('passes empty array when tags set to null-ish', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [sampleRow] });
    await updateLead('lead-1', { tags: null as unknown as string[] });
    const [sql, params] = mockPoolQuery.mock.calls[0];
    expect(sql).toContain('tags = $1');
    expect(params[0]).toEqual([]); // input.tags ?? []
  });

  it('updates next_follow_up_at, including clearing it with null', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [sampleRow] });
    await updateLead('lead-1', { next_follow_up_at: '2026-08-01T09:00:00Z' });
    const [sql, params] = mockPoolQuery.mock.calls[0];
    expect(sql).toContain('next_follow_up_at = $1');
    expect(params[0]).toBe('2026-08-01T09:00:00Z');

    mockPoolQuery.mockClear();
    mockPoolQuery.mockResolvedValue({ rows: [sampleRow] });
    await updateLead('lead-1', { next_follow_up_at: null });
    const [, clearParams] = mockPoolQuery.mock.calls[0];
    expect(clearParams[0]).toBeNull();
  });

  it('returns current row when nothing to update', async () => {
    // findLeadById path
    mockQueryOne.mockResolvedValueOnce(sampleRow); // for findLeadById
    const result = await updateLead('lead-1', {});
    expect(result).toEqual(sampleRow);
    // only findLeadById called, no UPDATE
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    const [sql] = mockQueryOne.mock.calls[0];
    expect(sql).toContain('SELECT');
  });

  it('throws when nothing to update and lead not found', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    await expect(updateLead('lead-1', {})).rejects.toThrow('Lead not found or deleted');
  });

  it('throws when update returns null', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });
    await expect(updateLead('lead-1', { business_name: 'X' })).rejects.toThrow(
      'Lead not found or deleted',
    );
  });
});

describe('softDeleteLead', () => {
  it('issues update setting deleted_at', async () => {
    mockPoolQuery.mockResolvedValue({ rowCount: 1 });
    await softDeleteLead('lead-1');
    expect(mockPoolQuery).toHaveBeenCalledWith(expect.stringContaining('SET deleted_at = NOW()'), [
      'lead-1',
    ]);
  });
});

describe('updateLeadStatus', () => {
  it('updates status and returns row', async () => {
    mockQueryOne.mockResolvedValue({ ...sampleRow, status: 'paused' });
    const result = await updateLeadStatus('lead-1', 'paused');
    expect(result.status).toBe('paused');
    expect(mockQueryOne).toHaveBeenCalledWith(expect.stringContaining('SET status = $1'), [
      'paused',
      'lead-1',
    ]);
  });

  it('throws when not found', async () => {
    mockQueryOne.mockResolvedValue(null);
    await expect(updateLeadStatus('x', 'active')).rejects.toThrow('Lead not found or deleted');
  });
});

describe('updateLeadOutcome', () => {
  it('stamps won_at and clears lost_at when outcome is won', async () => {
    mockPoolQuery.mockResolvedValue({
      rows: [{ ...sampleRow, status: 'won', won_at: '2026-07-20T00:00:00Z' }],
    });
    const result = await updateLeadOutcome('lead-1', 'won');
    expect(result.status).toBe('won');
    expect(mockPoolQuery).toHaveBeenCalledWith(
      expect.stringContaining(
        "SET status = CASE WHEN status = 'opted_out' THEN status ELSE $1 END",
      ),
      ['won', 'lead-1'],
    );
  });

  it('reopens the deal (clears both timestamps) when outcome is active', async () => {
    mockPoolQuery.mockResolvedValue({
      rows: [{ ...sampleRow, status: 'active', won_at: null, lost_at: null }],
    });
    const result = await updateLeadOutcome('lead-1', 'active');
    expect(result.status).toBe('active');
  });

  it('throws when not found', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });
    await expect(updateLeadOutcome('x', 'lost')).rejects.toThrow('Lead not found or deleted');
  });
});

describe('runInTransaction', () => {
  it('delegates to withTransaction', async () => {
    const fn = jest.fn();
    mockWithTransaction.mockResolvedValue('result');
    const result = await runInTransaction(fn);
    expect(result).toBe('result');
    expect(mockWithTransaction).toHaveBeenCalledWith(fn);
  });
});

describe('findActivityForLead', () => {
  it('returns merged activity rows', async () => {
    const entries = [{ id: 'a1', kind: 'audit' }];
    mockQuery.mockResolvedValue(entries);
    const result = await findActivityForLead('lead-1', 50);
    expect(result).toEqual(entries);
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('UNION ALL'), ['lead-1', 50]);
  });
});

describe('findLeadTimeline', () => {
  it('merges activities and logs newest-first with a single cursor', async () => {
    mockQuery.mockResolvedValue([
      { id: 'act-1', source: 'activity', created_at: '2026-06-19T02:00:00.000Z' },
      { id: 'log-1', source: 'message', created_at: '2026-06-19T01:00:00.000Z' },
    ]);
    const result = await findLeadTimeline({ leadId: 'lead-1', limit: 25, kind: 'all' });
    expect(result.items).toHaveLength(2);
    expect(result.meta.hasMore).toBe(false);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('UNION ALL');
    expect(sql).toContain('ORDER BY t.created_at DESC, t.id DESC');
    expect((params as unknown[])[0]).toBe('lead-1');
    expect((params as unknown[]).at(-1)).toBe(26);
  });

  it('restricts branches for the notes kind and supports pinned_only', async () => {
    mockQuery.mockResolvedValue([]);
    const result = await findLeadTimeline({
      leadId: 'lead-1',
      limit: 10,
      kind: 'notes',
      pinnedOnly: true,
    });
    expect(result.items).toEqual([]);
    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain(`a.type IN ($2)`);
    expect(sql).toContain(`COALESCE((a.metadata->>'pinned')::boolean, false) = true`);
    expect(sql).not.toContain('outreach_logs');
  });

  it('maps call and phone_call to the same channel across sources', async () => {
    mockQuery.mockResolvedValue([]);
    await findLeadTimeline({ leadId: 'lead-1', limit: 25, kind: 'messages', channel: 'call' });
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('outreach_logs');
    expect(params).toContain('call');
    expect(params).toContain('phone_call');
  });

  it('excludes message rows when filtering by author', async () => {
    mockQuery.mockResolvedValue([]);
    await findLeadTimeline({ leadId: 'lead-1', limit: 25, kind: 'all', authorId: 'user-1' });
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).not.toContain('outreach_logs');
    expect(params).toContain('user-1');
  });

  it('returns nextCursor when more pages exist', async () => {
    mockQuery.mockResolvedValue([
      { id: 'act-1', source: 'activity', created_at: '2026-06-19T02:00:00.000Z' },
      { id: 'act-2', source: 'activity', created_at: '2026-06-19T01:00:00.000Z' },
    ]);
    const result = await findLeadTimeline({
      leadId: 'lead-1',
      limit: 1,
      kind: 'all',
      cursorTs: '2026-06-20T00:00:00.000Z',
      cursorId: 'act-9',
    });
    expect(result.items).toHaveLength(1);
    expect(result.meta.hasMore).toBe(true);
    expect(result.meta.nextCursor).toBeDefined();
    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain('(t.created_at, t.id) < (');
  });
});

describe('findLeadEnrollmentOptions', () => {
  it('returns sources and tags without exposing lead records', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [{ sources: ['custom_source'], tags: ['vip'] }] });
    expect(await findLeadEnrollmentOptions()).toEqual({
      sources: ['custom_source'],
      tags: ['vip'],
    });
    expect(mockPoolQuery.mock.calls.at(-1)[0]).toContain('deleted_at IS NULL');
  });
});

describe('bulk tag append', () => {
  it('merges tags atomically in the database and deduplicates without overwriting existing tags', async () => {
    mockPoolQuery.mockResolvedValue({ rowCount: 2 });
    expect(await bulkUpdateLeads(['lead-1', 'lead-2'], { tags: ['school'] }, true)).toBe(2);
    expect(mockPoolQuery).toHaveBeenCalledWith(
      expect.stringContaining("COALESCE(tags, '{}'::text[]) || $1::text[]"),
      [['school'], ['lead-1', 'lead-2']],
    );
    expect(mockPoolQuery.mock.calls.at(-1)[0]).toContain('SELECT DISTINCT tag');
    expect(mockPoolQuery.mock.calls.at(-1)[0]).toContain('deleted_at IS NULL');
  });
});

it('clears WhatsApp opt-in for changed phone numbers in a bulk update', async () => {
  mockPoolQuery.mockResolvedValue({ rowCount: 2 });
  const ids = ['lead-1', 'lead-2'];
  const phone = '+15550102031';

  await expect(bulkUpdateLeads(ids, { phone })).resolves.toBe(2);

  expect(mockPoolQuery).toHaveBeenCalledWith(
    expect.stringContaining(
      'phone = $1, whatsapp_opt_in_phone = CASE WHEN phone = $2 THEN whatsapp_opt_in_phone ELSE NULL END',
    ),
    [phone, phone, ids],
  );
});
