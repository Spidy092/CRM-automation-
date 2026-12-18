jest.mock('../../shared/events/leadStageEvent', () => ({ persistLeadStageEvent: jest.fn() }));
import { createHash } from 'crypto';
import { LeadRow } from './leads.types';
import { bulkUpdateSchema, createLeadSchema } from './leads.schema';

jest.mock('../../workers/queue');
jest.mock('../../shared/utils/db', () => ({
  withTransaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb({})),
}));
jest.mock('./leads.repository', () => ({
  optOutLeadByEmail: jest.fn(),
  findLeads: jest.fn(),
  countLeads: jest.fn(),
  findLeadById: jest.fn(),
  findLeadByIdForUpdate: jest.fn(),
  findDueFollowUpLeads: jest.fn(),
  findLeadTimeline: jest.fn(),
  findExistingForDedup: jest.fn(),
  findLeadsByScraperLogId: jest.fn(),
  findLeadsByIds: jest.fn(),
  insertLead: jest.fn(),
  updateLead: jest.fn(),
  updateLeadAssignment: jest.fn(),
  updateLeadOutcome: jest.fn(),
  softDeleteLead: jest.fn(),
  updateLeadStatus: jest.fn(),
  runInTransaction: jest.fn(),
  findActivityForLead: jest.fn(),
  bulkClassifyLeads: jest.fn(),
  bulkUpdateLeads: jest.fn(),
  bulkPauseLeads: jest.fn(),
}));
jest.mock('../pipeline/pipeline.repository', () => ({
  findStageById: jest.fn(),
}));
jest.mock('../activities/activities.repository', () => ({
  createOutboundActivityAndUpdateLead: jest.fn(),
  insertActivity: jest.fn(),
}));
jest.mock('../custom-fields/customFields.repository', () => ({
  findActiveDefinitions: jest.fn(),
}));
jest.mock('../custom-fields/customFields.service', () => ({
  validateCustomFieldValues: jest.fn(),
}));
jest.mock('../../shared/utils/audit', () => ({ writeAuditLog: jest.fn() }));
jest.mock('../notifications/notifications.service', () => ({
  createNotification: jest.fn().mockResolvedValue({ ok: true, value: { created: true } }),
}));

import {
  enqueueLeadEvent,
  enqueueScoringCalculate,
  cancelPendingOutreachJobs,
} from '../../workers/queue';
import {
  bulkClassifyLeads,
  bulkPauseLeads,
  bulkUpdateLeads,
  createLead,
  getLeadById,
  getLeadTimeline,
  getLeadsByScraperLogId,
  getLeadsByIds,
  listLeads,
  logOutboundActivity,
  setLeadPaused,
  softDeleteLeadById,
  updateLeadFields,
  optOutLeadByEmail,
  registerOwnershipApplier,
  notifyDueFollowUps,
} from './leads.service';
import {
  createOutboundActivityAndUpdateLead,
  insertActivity,
} from '../activities/activities.repository';
import {
  optOutLeadByEmail as optOutRepo,
  countLeads,
  findExistingForDedup,
  findLeadById,
  findLeadTimeline as repoFindLeadTimeline,
  findLeadByIdForUpdate,
  findDueFollowUpLeads,
  findLeads,
  findLeadsByScraperLogId,
  findLeadsByIds,
  insertLead,
  softDeleteLead,
  updateLead,
  updateLeadOutcome,
  updateLeadStatus,
  bulkClassifyLeads as repoBulkClassify,
  bulkUpdateLeads as repoBulkUpdate,
  bulkPauseLeads as repoBulkPause,
} from './leads.repository';
import { findStageById } from '../pipeline/pipeline.repository';
import { persistLeadStageEvent } from '../../shared/events/leadStageEvent';
import { validateCustomFieldValues } from '../custom-fields/customFields.service';
import { writeAuditLog } from '../../shared/utils/audit';
import { createNotification } from '../notifications/notifications.service';
import type { OwnershipChangeInput } from './leads.service';

const baseRow: LeadRow = {
  id: 'lead-1',
  business_name: 'Acme',
  contact_name: 'John',
  phone: '+1234567890',
  email: 'john@acme.com',
  website: null,
  industry: 'Tech',
  location: 'NYC',
  country: 'US',
  google_rating: '4.5',
  review_count: 10,
  social_links: null,
  source_platform: 'manual_upload',
  lead_score: 0,
  classification: null,
  status: 'active',
  assigned_to: 'rep-1',
  pipeline_stage_id: null,
  custom_fields: {},
  tags: [],
  notes: null,
  deal_value: null,
  won_at: null,
  lost_at: null,
  next_follow_up_at: null,
  created_at: '2026-06-19T00:00:00.000Z',
  updated_at: '2026-06-19T00:00:00.000Z',
  deleted_at: null,
  scraper_log_id: null,
};

const validInput = {
  business_name: 'Acme',
  contact_name: 'John',
  phone: '+1 234 567 8901',
  email: 'John@Acme.com',
  industry: 'Tech',
  location: 'NYC',
  source_platform: 'manual_upload',
};

describe('additional lead contacts validation', () => {
  it('allows empty lists and rejects invalid additional contacts', () => {
    expect(
      createLeadSchema.safeParse({ ...validInput, additional_emails: [], additional_phones: [] })
        .success,
    ).toBe(true);
    expect(
      createLeadSchema.safeParse({ ...validInput, additional_emails: ['bad-address'] }).success,
    ).toBe(false);
    expect(createLeadSchema.safeParse({ ...validInput, additional_phones: [''] }).success).toBe(
      false,
    );
  });
});

const mockActivity = {
  id: 'act-1',
  lead_id: 'lead-1',
  user_id: 'user-1',
  type: 'call',
  metadata: {},
  created_at: '2026-06-19T00:00:00.000Z',
};

const mockOwnershipApplier = jest.fn(async (input: OwnershipChangeInput) => {
  const lastUpdate = (updateLead as jest.Mock).mock.results.at(-1)?.value;
  const fieldUpdated = lastUpdate ? await Promise.resolve(lastUpdate) : baseRow;
  return {
    assignmentId: 'assignment-1',
    previousOwnerId: baseRow.assigned_to,
    lead: { ...fieldUpdated, assigned_to: input.newOwnerId },
    postCommit: [],
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  (findLeadById as jest.Mock).mockResolvedValue(baseRow);
  (findLeadByIdForUpdate as jest.Mock).mockImplementation((id: string) => findLeadById(id));
  mockOwnershipApplier.mockClear();
  registerOwnershipApplier(mockOwnershipApplier);
  (validateCustomFieldValues as jest.Mock).mockReturnValue({
    valid: true,
    sanitized: {},
    errors: [],
  });
});

describe('logOutboundActivity', () => {
  it('delegates to createOutboundActivityAndUpdateLead', async () => {
    (createOutboundActivityAndUpdateLead as jest.Mock).mockResolvedValue(mockActivity);
    const res = await logOutboundActivity('lead-1', 'user-1', 'email', { subject: 'Hi' });
    expect(res).toEqual(mockActivity);
    expect(createOutboundActivityAndUpdateLead).toHaveBeenCalledWith({
      lead_id: 'lead-1',
      user_id: 'user-1',
      type: 'email',
      metadata: { subject: 'Hi' },
    });
  });

  it('supports call and whatsapp types', async () => {
    (createOutboundActivityAndUpdateLead as jest.Mock).mockResolvedValue({
      ...mockActivity,
      type: 'whatsapp',
    });
    const res = await logOutboundActivity('lead-2', 'user-2', 'whatsapp');
    expect(res.type).toBe('whatsapp');
    expect(createOutboundActivityAndUpdateLead).toHaveBeenCalledWith({
      lead_id: 'lead-2',
      user_id: 'user-2',
      type: 'whatsapp',
      metadata: undefined,
    });
  });
});

describe('createLead', () => {
  it('finds an existing Google business even when its contact details changed', async () => {
    (findExistingForDedup as jest.Mock).mockResolvedValue(baseRow);
    await expect(
      createLead(
        {
          ...validInput,
          source_platform: 'google_business',
          google_place_id: 'place-one',
          email: 'changed@business.test',
          phone: '+15550009999',
        },
        { id: 'admin-1', role: 'admin' },
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(findExistingForDedup).toHaveBeenCalledWith(
      'changed@business.test',
      '+15550009999',
      'google_business',
      'place-one',
    );
    expect(insertLead).not.toHaveBeenCalled();
  });

  it('maps concurrent place-ID uniqueness violations to duplicates', async () => {
    (findExistingForDedup as jest.Mock).mockResolvedValue(null);
    (insertLead as jest.Mock).mockRejectedValue({
      code: '23505',
      constraint: 'idx_leads_google_place_id',
    });
    await expect(
      createLead(
        { ...validInput, source_platform: 'google_business', google_place_id: 'place-one' },
        { id: 'admin-1', role: 'admin' },
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('throws 409 on duplicate', async () => {
    (findExistingForDedup as jest.Mock).mockResolvedValue(baseRow);
    await expect(createLead(validInput, { id: 'admin-1', role: 'admin' })).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(insertLead).not.toHaveBeenCalled();
  });

  it('throws 422 on invalid custom fields', async () => {
    (findExistingForDedup as jest.Mock).mockResolvedValue(null);
    (validateCustomFieldValues as jest.Mock).mockReturnValue({
      valid: false,
      sanitized: {},
      errors: ['bad'],
    });
    await expect(createLead(validInput, { id: 'admin-1', role: 'admin' })).rejects.toMatchObject({
      statusCode: 422,
    });
  });

  it('records a stage-entry event in the same transaction when created in a pipeline stage', async () => {
    jest.mocked(findExistingForDedup).mockResolvedValue(null);
    jest.mocked(findStageById).mockResolvedValue({
      id: 'new-lead-stage',
      pipeline_id: 'school-pipeline',
    } as Awaited<ReturnType<typeof findStageById>>);
    jest.mocked(insertLead).mockResolvedValue({
      ...baseRow,
      pipeline_stage_id: 'new-lead-stage',
    });

    await createLead({ ...validInput, pipeline_stage_id: 'new-lead-stage' }, {
      id: 'admin-1',
      role: 'admin',
    });

    const transaction = jest.mocked(insertLead).mock.calls[0][1];
    expect(transaction).toBeDefined();
    expect(persistLeadStageEvent).toHaveBeenCalledWith('lead-1', {
      fromStageId: null,
      toStageId: 'new-lead-stage',
      pipelineId: 'school-pipeline',
    }, transaction);
  });

  it('creates, normalizes identifiers, and audits on success', async () => {
    (findExistingForDedup as jest.Mock).mockResolvedValue(null);
    (insertLead as jest.Mock).mockResolvedValue(baseRow);
    const res = await createLead(validInput, { id: 'admin-1', role: 'admin' });
    expect(res.id).toBe('lead-1');
    expect(res.google_rating).toBe(4.5);
    // insertLead should have been called with normalized email/phone
    const passed = (insertLead as jest.Mock).mock.calls[0][0];
    expect(passed.email).toBe('john@acme.com');
    expect(passed.phone).toBe('+12345678901');
    expect(writeAuditLog).toHaveBeenCalled();
  });
});

describe('getLeadById', () => {
  it('throws 404 when not found', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(null);
    await expect(getLeadById('x', { id: 'admin-1', role: 'admin' })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('allows a sales rep to read their own lead', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    const res = await getLeadById('lead-1', { id: 'rep-1', role: 'sales' });
    expect(res.id).toBe('lead-1');
  });

  it('forbids a sales rep from reading another rep lead', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    await expect(getLeadById('lead-1', { id: 'rep-2', role: 'sales' })).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it('allows a manager to read any lead', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    const res = await getLeadById('lead-1', { id: 'mgr-1', role: 'manager' });
    expect(res.id).toBe('lead-1');
  });
});

describe('getLeadsByScraperLogId', () => {
  it('maps leads created by the given scraper run', async () => {
    (findLeadsByScraperLogId as jest.Mock).mockResolvedValue([baseRow]);
    const result = await getLeadsByScraperLogId('log-1');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('lead-1');
    expect(findLeadsByScraperLogId).toHaveBeenCalledWith('log-1');
  });

  it('returns an empty array when the run created no leads', async () => {
    (findLeadsByScraperLogId as jest.Mock).mockResolvedValue([]);
    expect(await getLeadsByScraperLogId('log-2')).toEqual([]);
  });
});

describe('getLeadsByIds', () => {
  it('maps leads matching the given IDs', async () => {
    (findLeadsByIds as jest.Mock).mockResolvedValue([baseRow]);
    const result = await getLeadsByIds(['lead-1']);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('lead-1');
    expect(findLeadsByIds).toHaveBeenCalledWith(['lead-1']);
  });

  it('returns an empty array when given no IDs', async () => {
    (findLeadsByIds as jest.Mock).mockResolvedValue([]);
    expect(await getLeadsByIds([])).toEqual([]);
  });
});

describe('listLeads', () => {
  it('scopes sales reps to their own leads', async () => {
    (findLeads as jest.Mock).mockResolvedValue({ rows: [], hasMore: false });
    await listLeads({ limit: 25 }, { id: 'rep-1', role: 'sales' });
    const filters = (findLeads as jest.Mock).mock.calls[0][0];
    expect(filters.assigned_to).toBe('rep-1');
  });

  it('does not scope managers', async () => {
    (findLeads as jest.Mock).mockResolvedValue({ rows: [], hasMore: false });
    await listLeads({ limit: 25 }, { id: 'mgr-1', role: 'manager' });
    const filters = (findLeads as jest.Mock).mock.calls[0][0];
    expect(filters.assigned_to).toBeUndefined();
  });

  it('returns a nextCursor when there are more rows', async () => {
    (findLeads as jest.Mock).mockResolvedValue({ rows: [baseRow], hasMore: true });
    const result = await listLeads({ limit: 25 }, { id: 'mgr-1', role: 'manager' });
    expect(result.meta.hasMore).toBe(true);
    expect(result.meta.nextCursor).toBeDefined();
  });

  it('includes the total row count only when asked', async () => {
    (findLeads as jest.Mock).mockResolvedValue({ rows: [baseRow], hasMore: true });
    (countLeads as jest.Mock).mockResolvedValue(212);

    const withCount = await listLeads(
      { limit: 25, countTotal: true },
      { id: 'mgr-1', role: 'manager' },
    );
    expect(withCount.meta.total).toBe(212);

    const withoutCount = await listLeads({ limit: 25 }, { id: 'mgr-1', role: 'manager' });
    expect(withoutCount.meta.total).toBeUndefined();
    expect(countLeads as jest.Mock).toHaveBeenCalledTimes(1);
  });

  it('echoes the offset and omits the cursor when offset paging', async () => {
    (findLeads as jest.Mock).mockResolvedValue({ rows: [baseRow], hasMore: true });
    const result = await listLeads({ limit: 25, offset: 25 }, { id: 'mgr-1', role: 'manager' });
    expect(result.meta.offset).toBe(25);
    expect(result.meta.nextCursor).toBeUndefined();
  });

  it('omits the cursor when a non-default sort is applied', async () => {
    (findLeads as jest.Mock).mockResolvedValue({ rows: [baseRow], hasMore: true });
    const result = await listLeads(
      { limit: 25, sortBy: 'lead_score', sortDir: 'asc' },
      { id: 'mgr-1', role: 'manager' },
    );
    expect(result.meta.nextCursor).toBeUndefined();
  });
});

describe('updateLeadFields', () => {
  it('returns 422 before persisting a source change on an identified Google business', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({
      ...baseRow,
      source_platform: 'google_business',
      google_place_id: 'place-one',
    });
    await expect(
      updateLeadFields('lead-1', { source_platform: 'manual' }, { id: 'admin-1', role: 'admin' }),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(updateLead).not.toHaveBeenCalled();
  });

  it('throws 404 when not found', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(null);
    await expect(
      updateLeadFields('x', { notes: 'hi' }, { id: 'admin-1', role: 'admin' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('forbids a sales rep from updating a lead they do not own', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    await expect(
      updateLeadFields('lead-1', { notes: 'hi' }, { id: 'rep-2', role: 'sales' }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('updates and audits on success', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, notes: 'hi' });
    const res = await updateLeadFields('lead-1', { notes: 'hi' }, { id: 'rep-1', role: 'sales' });
    expect(res.notes).toBe('hi');
    expect(writeAuditLog).toHaveBeenCalled();
  });

  it('logs status_change activity when pipeline_stage_id changes', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: 'stage-1' });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: 'stage-2' });
    await updateLeadFields(
      'lead-1',
      { pipeline_stage_id: 'stage-2' },
      { id: 'admin-1', role: 'admin' },
    );
    expect(insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        lead_id: 'lead-1',
        user_id: 'admin-1',
        type: 'status_change',
        metadata: expect.objectContaining({
          field: 'pipeline_stage_id',
          from: 'stage-1',
          to: 'stage-2',
        }),
      }),
      expect.anything(),
    );
  });

  it('allows sales to resend the current owner while updating other fields', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, assigned_to: 'rep-1' });
    (findLeadByIdForUpdate as jest.Mock).mockResolvedValue({ ...baseRow, assigned_to: 'rep-1' });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, notes: 'updated' });

    const result = await updateLeadFields(
      'lead-1',
      { assigned_to: 'rep-1', notes: 'updated' },
      { id: 'rep-1', role: 'sales' },
    );

    expect(result.notes).toBe('updated');
    expect(mockOwnershipApplier).not.toHaveBeenCalled();
    expect(updateLead).toHaveBeenCalledWith(
      'lead-1',
      expect.not.objectContaining({ assigned_to: 'rep-1' }),
      expect.anything(),
    );
  });

  it('still forbids sales from changing lead ownership', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, assigned_to: 'rep-1' });
    (findLeadByIdForUpdate as jest.Mock).mockResolvedValue({ ...baseRow, assigned_to: 'rep-1' });

    await expect(
      updateLeadFields(
        'lead-1',
        { assigned_to: 'rep-2' },
        { id: 'rep-1', role: 'sales' },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(updateLead).not.toHaveBeenCalled();
    expect(mockOwnershipApplier).not.toHaveBeenCalled();
  });

  it('routes assigned_to changes through the ownership applier', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, assigned_to: 'rep-1' });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, assigned_to: 'rep-2' });
    await updateLeadFields('lead-1', { assigned_to: 'rep-2' }, { id: 'admin-1', role: 'admin' });
    expect(mockOwnershipApplier).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: 'lead-1', newOwnerId: 'rep-2', type: 'override' }),
      expect.objectContaining({ id: 'admin-1' }),
      expect.anything(),
    );
  });

  it('does not log activity when pipeline_stage_id or assigned_to are unchanged', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: 'stage-1' });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: 'stage-1' });
    await updateLeadFields(
      'lead-1',
      { pipeline_stage_id: 'stage-1' },
      { id: 'admin-1', role: 'admin' },
    );

    expect(insertActivity).not.toHaveBeenCalled();
  });

  it('emits workflow events for updated fields, assignment, and added tags', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    (updateLead as jest.Mock).mockResolvedValue({
      ...baseRow,
      notes: 'hi',
      assigned_to: 'rep-2',
      tags: ['priority'],
    });

    await updateLeadFields(
      'lead-1',
      { notes: 'hi', assigned_to: 'rep-2', tags: ['priority'] },
      { id: 'admin-1', role: 'admin' },
    );
    expect(mockOwnershipApplier).toHaveBeenCalled();

    expect(enqueueLeadEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'lead.updated', leadId: 'lead-1' }),
    );
    expect(enqueueLeadEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'lead.assigned',
        leadId: 'lead-1',
        payload: { assignedTo: 'rep-2' },
      }),
    );
    expect(enqueueLeadEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'lead.tag_added',
        leadId: 'lead-1',
        payload: { tag: 'priority' },
      }),
    );
  });

  it('auto-marks the lead won when moved into a terminal-won stage', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({
      ...baseRow,
      pipeline_stage_id: 'stage-1',
      status: 'active',
    });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: 'stage-2' });
    (findStageById as jest.Mock).mockResolvedValue({
      is_terminal_won: true,
      is_terminal_lost: false,
    });
    (updateLeadOutcome as jest.Mock).mockResolvedValue({
      ...baseRow,
      pipeline_stage_id: 'stage-2',
      status: 'won',
      won_at: '2026-07-20T00:00:00.000Z',
    });

    const res = await updateLeadFields(
      'lead-1',
      { pipeline_stage_id: 'stage-2' },
      { id: 'admin-1', role: 'admin' },
    );

    expect(updateLeadOutcome).toHaveBeenCalledWith('lead-1', 'won', expect.anything());
    expect(res.status).toBe('won');
    expect(res.won_at).toBe('2026-07-20T00:00:00.000Z');
    expect(insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'status_change',
        metadata: expect.objectContaining({ field: 'status', from: 'active', to: 'won' }),
      }),
      expect.anything(),
    );
  });

  it('reopens a won lead moved to a non-terminal stage', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({
      ...baseRow,
      pipeline_stage_id: 'stage-2',
      status: 'won',
    });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: 'stage-1' });
    (findStageById as jest.Mock).mockResolvedValue({
      id: 'stage-1',
      pipeline_id: 'school-pipeline',
      is_terminal_won: false,
      is_terminal_lost: false,
    });
    (updateLeadOutcome as jest.Mock).mockResolvedValue({
      ...baseRow,
      pipeline_stage_id: 'stage-1',
      status: 'active',
    });

    const res = await updateLeadFields(
      'lead-1',
      { pipeline_stage_id: 'stage-1' },
      { id: 'admin-1', role: 'admin' },
    );

    expect(updateLeadOutcome).toHaveBeenCalledWith('lead-1', 'active', expect.anything());
    expect(res.status).toBe('active');
    expect(persistLeadStageEvent).toHaveBeenCalledWith(
      'lead-1',
      { fromStageId: 'stage-2', toStageId: 'stage-1', pipelineId: 'school-pipeline' },
      expect.anything(),
    );
  });

  it('does not call findStageById or updateLeadOutcome when stage is unset (null)', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({
      ...baseRow,
      pipeline_stage_id: 'stage-1',
      status: 'active',
    });
    (updateLead as jest.Mock).mockResolvedValue({ ...baseRow, pipeline_stage_id: null });

    await updateLeadFields('lead-1', { pipeline_stage_id: null }, { id: 'admin-1', role: 'admin' });

    expect(findStageById).not.toHaveBeenCalled();
    expect(updateLeadOutcome).not.toHaveBeenCalled();
  });
});

describe('softDeleteLeadById', () => {
  it('throws 404 when not found', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(null);
    await expect(softDeleteLeadById('x', { id: 'admin-1', role: 'admin' })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('soft-deletes and audits', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    (softDeleteLead as jest.Mock).mockResolvedValue(undefined);
    await softDeleteLeadById('lead-1', { id: 'admin-1', role: 'admin' });
    expect(softDeleteLead).toHaveBeenCalledWith('lead-1');
    expect(writeAuditLog).toHaveBeenCalled();
  });
});

describe('setLeadPaused', () => {
  it('is idempotent when already in the target status', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow); // status active
    const res = await setLeadPaused('lead-1', false, { id: 'rep-1', role: 'sales' });
    expect(res.status).toBe('active');
    expect(updateLeadStatus).not.toHaveBeenCalled();
  });

  it('pauses, records status_change activity, and audits with reason (E4)', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    (updateLeadStatus as jest.Mock).mockResolvedValue({ ...baseRow, status: 'paused' });
    const res = await setLeadPaused(
      'lead-1',
      true,
      { id: 'rep-1', role: 'sales' },
      'Vacation pause',
    );
    expect(res.status).toBe('paused');
    expect(updateLeadStatus).toHaveBeenCalledWith('lead-1', 'paused');
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'lead.paused',
        newValue: expect.objectContaining({ status: 'paused', reason: 'Vacation pause' }),
      }),
    );
    expect(enqueueLeadEvent).toHaveBeenCalledWith({
      event: 'lead.status_changed',
      leadId: 'lead-1',
      payload: { status: 'paused' },
    });
  });

  it('rejects pausing a won, lost, or opted_out lead (E1 & E3)', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, status: 'won' });
    await expect(setLeadPaused('lead-1', true, { id: 'admin-1', role: 'admin' })).rejects.toThrow(
      'Cannot pause lead with status "won"',
    );

    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, status: 'opted_out' });
    await expect(setLeadPaused('lead-1', true, { id: 'admin-1', role: 'admin' })).rejects.toThrow(
      'Cannot pause lead with status "opted_out"',
    );
  });

  it('rejects resuming a non-paused lead (E2)', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, status: 'won' });
    await expect(setLeadPaused('lead-1', false, { id: 'admin-1', role: 'admin' })).rejects.toThrow(
      'Cannot resume lead with status "won"',
    );
  });
});

describe('bulkClassifyLeads', () => {
  it('bulk-classifies leads, audits, and enqueues score recalculation (G3)', async () => {
    (repoBulkClassify as jest.Mock).mockResolvedValue(2);
    const actor = { id: 'admin-1', role: 'admin' as const };
    const updated = await bulkClassifyLeads(['lead-1', 'lead-2'], 'hot', actor);
    expect(updated).toBe(2);
    expect(repoBulkClassify).toHaveBeenCalledWith(['lead-1', 'lead-2'], 'hot');
    expect(enqueueScoringCalculate).toHaveBeenCalledWith('lead-1');
    expect(enqueueScoringCalculate).toHaveBeenCalledWith('lead-2');
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'lead.bulk_classified', entityId: 'bulk' }),
    );
  });
});

describe('bulkUpdateLeads', () => {
  it('rejects source changes for identified Google businesses before a bulk write', async () => {
    (findLeadsByIds as jest.Mock).mockResolvedValue([
      { ...baseRow, source_platform: 'google_business', google_place_id: 'place-one' },
    ]);
    await expect(
      bulkUpdateLeads(['lead-1'], { source_platform: 'manual' }, { id: 'admin-1', role: 'admin' }),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(repoBulkUpdate).not.toHaveBeenCalled();
  });

  it('appends trimmed tags without replacing old tags and emits events only for new tags', async () => {
    (findLeadsByIds as jest.Mock).mockResolvedValue([
      { ...baseRow, id: 'lead-1', tags: ['vip'] },
      { ...baseRow, id: 'lead-2', tags: ['school'] },
    ]);
    (repoBulkUpdate as jest.Mock).mockResolvedValue(2);
    const result = await bulkUpdateLeads(
      ['lead-1', 'lead-2'],
      { tags: [' school ', 'school'] },
      { id: 'admin-1', role: 'admin' },
      'append',
    );
    expect(result).toBe(2);
    expect(repoBulkUpdate).toHaveBeenCalledWith(['lead-1', 'lead-2'], { tags: ['school'] }, true);
    expect(enqueueLeadEvent).toHaveBeenCalledWith({
      event: 'lead.tag_added',
      leadId: 'lead-1',
      payload: { tag: 'school' },
    });
    expect(enqueueLeadEvent).not.toHaveBeenCalledWith({
      event: 'lead.tag_added',
      leadId: 'lead-2',
      payload: { tag: 'school' },
    });
  });

  it('rejects the whole tag operation if sales selects a lead owned by another rep', async () => {
    (findLeadsByIds as jest.Mock).mockResolvedValue([
      { ...baseRow, id: 'lead-1', assigned_to: 'sales-1' },
      { ...baseRow, id: 'lead-2', assigned_to: 'sales-2' },
    ]);
    await expect(
      bulkUpdateLeads(
        ['lead-1', 'lead-2'],
        { tags: ['school'] },
        { id: 'sales-1', role: 'sales' },
        'append',
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(repoBulkUpdate).not.toHaveBeenCalled();
  });

  it('validates append-only tag requests at the API boundary', () => {
    const ids = ['11111111-1111-4111-8111-111111111111'];
    expect(
      bulkUpdateSchema.safeParse({ ids, patch: { tags: ['school'] }, tag_mode: 'append' }).success,
    ).toBe(true);
    for (const patch of [
      { tags: [' '] },
      { tags: ['school, vip'] },
      { tags: ['school'], notes: 'unexpected' },
    ]) {
      expect(bulkUpdateSchema.safeParse({ ids, patch, tag_mode: 'append' }).success).toBe(false);
    }
  });

  it.each([
    { whatsapp_opted_in: false },
    { whatsapp_opted_in: false, notes: 'Contact requested an opt-out' },
    { whatsapp_opted_in: true },
  ])('rejects WhatsApp consent in bulk patches %j', (patch) => {
    const ids = ['11111111-1111-4111-8111-111111111111'];
    expect(() => bulkUpdateSchema.parse({ ids, patch })).toThrow(
      'Update WhatsApp opt-in on the individual lead.',
    );
  });

  it('updates leads in bulk and audits', async () => {
    (repoBulkUpdate as jest.Mock).mockResolvedValue(3);
    const actor = { id: 'admin-1', role: 'admin' as const };
    const count = await bulkUpdateLeads(
      ['lead-1', 'lead-2', 'lead-3'],
      { notes: 'bulk updated' },
      actor,
    );
    expect(count).toBe(3);
    expect(repoBulkUpdate).toHaveBeenCalledWith(['lead-1', 'lead-2', 'lead-3'], {
      notes: 'bulk updated',
    });
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'lead.bulk_updated', entityId: 'bulk' }),
    );
  });

  it('rejects bulk ownership changes with a machine-readable assignment pointer', async () => {
    const ids = ['lead-1', 'lead-2'];
    await expect(
      bulkUpdateLeads(ids, { assigned_to: 'rep-2' }, { id: 'admin-1', role: 'admin' }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'ownership_via_assignment_endpoints',
      leadIds: ids,
    });
    expect(repoBulkUpdate).not.toHaveBeenCalled();
  });

  it('resolves stage outcome during bulk pipeline stage update (H2)', async () => {
    (findStageById as jest.Mock).mockResolvedValue({
      id: 'stage-won',
      pipeline_id: 'p1',
      is_terminal_won: true,
      is_terminal_lost: false,
    });
    (findLeadByIdForUpdate as jest.Mock).mockResolvedValue({
      id: 'lead-1',
      status: 'active',
      pipeline_stage_id: 'stage-old',
    });
    (findStageById as jest.Mock).mockImplementation(async (id: string) => {
      if (id === 'stage-old') return { id: 'stage-old', pipeline_id: 'p1' };
      if (id === 'stage-won')
        return {
          id: 'stage-won',
          pipeline_id: 'p1',
          is_terminal_won: true,
          is_terminal_lost: false,
        };
      return null;
    });
    (repoBulkUpdate as jest.Mock).mockResolvedValue(1);

    const actor = { id: 'admin-1', role: 'admin' as const };
    const count = await bulkUpdateLeads(['lead-1'], { pipeline_stage_id: 'stage-won' }, actor);
    expect(count).toBe(1);
    expect(updateLeadOutcome).toHaveBeenCalledWith('lead-1', 'won', expect.anything());
  });

  it('rejects bulk move when lead belongs to a different pipeline (H3)', async () => {
    (findLeadByIdForUpdate as jest.Mock).mockResolvedValue({
      id: 'lead-1',
      status: 'active',
      pipeline_stage_id: 'stage-p1',
    });
    (findStageById as jest.Mock).mockImplementation(async (id: string) => {
      if (id === 'stage-p1') return { id: 'stage-p1', pipeline_id: 'p1' };
      if (id === 'stage-p2') return { id: 'stage-p2', pipeline_id: 'p2' };
      return null;
    });

    const actor = { id: 'admin-1', role: 'admin' as const };
    await expect(
      bulkUpdateLeads(['lead-1'], { pipeline_stage_id: 'stage-p2' }, actor),
    ).rejects.toThrow('Target stage belongs to a different pipeline');
  });
});

describe('bulkPauseLeads', () => {
  it('pauses leads in bulk and audits', async () => {
    (repoBulkPause as jest.Mock).mockResolvedValue(2);
    const actor = { id: 'admin-1', role: 'admin' as const };
    const res = await bulkPauseLeads(['lead-1', 'lead-2'], true, actor);
    expect(res).toEqual({ updated: 2, cancelledJobs: 0 });
    expect(repoBulkPause).toHaveBeenCalledWith(['lead-1', 'lead-2'], 'paused');
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'lead.bulk_paused', entityId: 'bulk' }),
    );
  });
});

describe('recipient email opt-out', () => {
  beforeEach(() => jest.clearAllMocks());
  const hash = createHash('sha256').update('john@acme.com').digest('hex');
  it('marks a matching recipient opted out and cancels queued outreach', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    (optOutRepo as jest.Mock).mockResolvedValue({ ...baseRow, status: 'opted_out' });
    await optOutLeadByEmail('lead-1', hash);
    expect(optOutRepo).toHaveBeenCalledWith('lead-1', 'john@acme.com');
    expect(cancelPendingOutreachJobs).toHaveBeenCalledWith({ leadId: 'lead-1' });
  });
  it('rejects a token after the recipient address changes', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({
      ...baseRow,
      email: 'someone-else@example.com',
    });
    await expect(optOutLeadByEmail('lead-1', hash)).rejects.toMatchObject({ statusCode: 404 });
    expect(optOutRepo).not.toHaveBeenCalled();
  });
  it('retries cancellation safely for an already opted-out recipient', async () => {
    (findLeadById as jest.Mock).mockResolvedValue({ ...baseRow, status: 'opted_out' });
    (optOutRepo as jest.Mock).mockResolvedValue({ ...baseRow, status: 'opted_out' });
    await optOutLeadByEmail('lead-1', hash);
    expect(cancelPendingOutreachJobs).toHaveBeenCalledWith({ leadId: 'lead-1' });
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});

describe('notifyDueFollowUps', () => {
  it('continues across stable cursor pages so later due leads are notified', async () => {
    const firstPage = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        business_name: 'First lead',
        assigned_to: 'rep-1',
        next_follow_up_at: '2026-10-01T09:00:00.000Z',
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        business_name: 'Second lead',
        assigned_to: 'rep-1',
        next_follow_up_at: '2026-10-01T09:00:00.000Z',
      },
    ];
    const secondPage = [
      {
        id: '00000000-0000-4000-8000-000000000003',
        business_name: 'Later lead',
        assigned_to: 'rep-2',
        next_follow_up_at: '2026-10-02T09:00:00.000Z',
      },
    ];
    (findDueFollowUpLeads as jest.Mock)
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);

    const notified = await notifyDueFollowUps(2);

    expect(notified).toBe(3);
    expect(findDueFollowUpLeads).toHaveBeenNthCalledWith(1, 2, undefined);
    expect(findDueFollowUpLeads).toHaveBeenNthCalledWith(2, 2, {
      nextFollowUpAt: firstPage[1].next_follow_up_at,
      id: firstPage[1].id,
    });
    expect(createNotification).toHaveBeenCalledTimes(3);
  });
});

describe('getLeadTimeline', () => {
  beforeEach(() => jest.clearAllMocks());

  it('throws 404 when the lead is missing', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(null);
    await expect(
      getLeadTimeline('missing', { id: 'admin-1', role: 'admin' }, { limit: 25, kind: 'all' }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(repoFindLeadTimeline).not.toHaveBeenCalled();
  });

  it('delegates to the repository with the lead scope and clamped limit', async () => {
    (findLeadById as jest.Mock).mockResolvedValue(baseRow);
    (repoFindLeadTimeline as jest.Mock).mockResolvedValue({
      items: [],
      meta: { limit: 25, hasMore: false },
    });
    const res = await getLeadTimeline(
      'lead-1',
      { id: 'rep-1', role: 'sales' },
      { limit: 25, kind: 'messages', search: 'pricing', channel: 'email' },
    );
    expect(res.meta.hasMore).toBe(false);
    expect(repoFindLeadTimeline).toHaveBeenCalledWith({
      leadId: 'lead-1',
      limit: 25,
      cursorTs: undefined,
      cursorId: undefined,
      kind: 'messages',
      search: 'pricing',
      channel: 'email',
      authorId: undefined,
      dateFrom: undefined,
      dateTo: undefined,
      pinnedOnly: undefined,
    });
  });
});
