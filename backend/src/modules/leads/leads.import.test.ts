import * as XLSX from 'xlsx';

jest.mock('../../workers/queue');
jest.mock('../../shared/events/leadStageEvent');
jest.mock('../pipeline/pipeline.repository');
jest.mock('../../shared/utils/db', () => ({
  withTransaction: async (callback: (client: object) => Promise<unknown>) => callback({}),
}));
jest.mock('./leads.repository', () => ({
  findExistingForDedup: jest.fn(),
  findCrossSourceImportMatches: jest.fn(),
  insertLead: jest.fn(),
  updateLead: jest.fn(),
  findLeadById: jest.fn(),
  findLeads: jest.fn(),
  softDeleteLead: jest.fn(),
  updateLeadStatus: jest.fn(),
}));
jest.mock('../custom-fields/customFields.repository', () => ({
  findActiveDefinitions: jest.fn(),
}));
jest.mock('../custom-fields/customFields.service', () => ({
  validateCustomFieldValues: jest.fn(),
}));
jest.mock('../../shared/utils/audit', () => ({ writeAuditLog: jest.fn() }));

import { importLeads, isSupportedFile, parseFile } from './leads.import';
import {
  findCrossSourceImportMatches,
  findExistingForDedup,
  insertLead,
  updateLead,
} from './leads.repository';
import { validateCustomFieldValues } from '../custom-fields/customFields.service';
import { findActiveDefinitions } from '../custom-fields/customFields.repository';
import { enqueueScoringCalculate } from '../../workers/queue';
import { persistLeadStageEvent } from '../../shared/events/leadStageEvent';
import { findStageById } from '../pipeline/pipeline.repository';

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(findCrossSourceImportMatches).mockResolvedValue([]);
  (findActiveDefinitions as jest.Mock).mockResolvedValue([]);
  (validateCustomFieldValues as jest.Mock).mockReturnValue({
    valid: true,
    sanitized: {},
    errors: [],
  });
});

describe('isSupportedFile', () => {
  it('accepts csv, xlsx, xls (case-insensitive)', () => {
    expect(isSupportedFile('leads.csv')).toBe(true);
    expect(isSupportedFile('leads.XLSX')).toBe(true);
    expect(isSupportedFile('leads.XLS')).toBe(true);
  });

  it('rejects unsupported extensions', () => {
    expect(isSupportedFile('leads.txt')).toBe(false);
    expect(isSupportedFile('leads')).toBe(false);
    expect(isSupportedFile('leads.pdf')).toBe(false);
  });
});

describe('parseFile', () => {
  it('parses a CSV buffer into row objects', () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location,source_platform\n' +
      'Acme,John,+1234567890,john@acme.com,Tech,NYC,manual_upload\n';
    const rows = parseFile(Buffer.from(csv), 'leads.csv');
    expect(rows).toHaveLength(1);
    expect(rows[0].business_name).toBe('Acme');
  });

  it('parses a multi-sheet XLSX buffer into row objects across all sheets (F3)', () => {
    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.aoa_to_sheet([
      [
        'business_name',
        'contact_name',
        'phone',
        'email',
        'industry',
        'location',
        'source_platform',
      ],
      ['Beta', 'Jane', '+1987654321', 'jane@beta.com', 'Tech', 'LA', 'manual_upload'],
    ]);
    const ws2 = XLSX.utils.aoa_to_sheet([
      [
        'business_name',
        'contact_name',
        'phone',
        'email',
        'industry',
        'location',
        'source_platform',
      ],
      ['Gamma', 'Guy', '+1555555555', 'guy@gamma.com', 'Finance', 'CHI', 'manual_upload'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws1, 'Sheet1');
    XLSX.utils.book_append_sheet(wb, ws2, 'Sheet2');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const rows = parseFile(buf, 'leads.xlsx');
    expect(rows).toHaveLength(2);
    expect(rows[0].business_name).toBe('Beta');
    expect(rows[1].business_name).toBe('Gamma');
  });

  it('throws on unsupported file type', () => {
    expect(() => parseFile(Buffer.from('x'), 'leads.txt')).toThrow('Unsupported file type');
  });
});

describe('importLeads', () => {
  it('forgets replaced phone identities in an update preview', async () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location\n' +
      'Acme,,+15551234567,a@example.com,Tech,NYC\n' +
      'Acme,,+15551234568,a@example.com,Tech,NYC\n' +
      'Beta,,+15551234567,b@example.com,Tech,LA\n';
    jest.mocked(findExistingForDedup).mockResolvedValue(null);
    const result = await importLeads(
      Buffer.from(csv),
      'leads.csv',
      'manual',
      { id: 'admin' },
      {
        preview: 'true',
        duplicate_mode: 'update',
      },
    );
    expect(result).toMatchObject({ created: 2, updated: 1, failed: 0 });
  });

  it('persists stage entry by default and honors the explicit import opt-out', async () => {
    const csv = Buffer.from(
      'business_name,contact_name,phone,email,industry,location\nAcme,,,,Tech,NYC\n',
    );
    (findStageById as jest.Mock).mockResolvedValue({ id: 'stage', pipeline_id: 'pipeline' });
    jest.mocked(findExistingForDedup).mockResolvedValue(null);
    (insertLead as jest.Mock).mockResolvedValue({ id: 'lead' });
    const options = { pipeline_stage_id: 'stage' };

    await importLeads(csv, 'leads.csv', 'manual', { id: 'admin' }, { ...options, preview: 'true' });
    await importLeads(csv, 'leads.csv', 'manual', { id: 'admin' }, {
      ...options,
      trigger_stage_automation: 'false',
    });
    await importLeads(csv, 'leads.csv', 'manual', { id: 'admin' });
    expect(persistLeadStageEvent).not.toHaveBeenCalled();

    const result = await importLeads(
      csv,
      'leads.csv',
      'manual',
      { id: 'admin' },
      options,
    );
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect(persistLeadStageEvent).toHaveBeenCalledTimes(1);
    expect(persistLeadStageEvent).toHaveBeenCalledWith(
      'lead',
      {
        fromStageId: null,
        toStageId: 'stage',
        pipelineId: 'pipeline',
      },
      (insertLead as jest.Mock).mock.calls.at(-1)?.[1],
    );
  });

  it('previews lead rows with missing contacts and skips repeated identities without writing', async () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location\n' +
      'Acme,,,owner@acme.com,Tech,NYC\n' +
      'Acme,,,owner@acme.com,Tech,NYC\n' +
      'Beta,,,,Tech,LA\n';
    (findExistingForDedup as jest.Mock).mockResolvedValue(null);

    const preview = await importLeads(
      Buffer.from(csv),
      'leads.csv',
      'manual',
      { id: 'admin-1' },
      {
        preview: 'true',
        duplicate_mode: 'skip',
      },
    );

    expect(preview).toMatchObject({ total: 3, created: 2, skipped: 1, failed: 0 });
    expect(insertLead).not.toHaveBeenCalled();
    expect(updateLead).not.toHaveBeenCalled();
  });

  it('reports cross-source matches from real primary and additional contacts without writing', async () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location,additional_emails,additional_phones\n' +
      'Acme,,+01234567891,placeholder@google-scraped.local,Tech,NYC,Owner@acme.com,+15551234567\n';
    jest.mocked(findExistingForDedup).mockResolvedValue(null);
    const match = {
      row: 2,
      lead_id: 'lead-1',
      business_name: 'Acme',
      source_platform: 'website',
      channels: ['email', 'phone'] as Array<'email' | 'phone'>,
      candidate_count: 1,
    };
    jest.mocked(findCrossSourceImportMatches).mockResolvedValue([match]);

    const result = await importLeads(
      Buffer.from(csv),
      'leads.csv',
      'manual',
      { id: 'admin-1' },
      {
        preview: 'true',
      },
    );

    expect(findCrossSourceImportMatches).toHaveBeenCalledWith([
      {
        row: 2,
        source: 'manual',
        emails: ['owner@acme.com'],
        phones: ['+15551234567'],
      },
    ]);
    expect(result).toMatchObject({ created: 1, updated: 0, cross_source_matches: [match] });
    expect(insertLead).not.toHaveBeenCalled();
    expect(updateLead).not.toHaveBeenCalled();
  });

  it('creates new leads, updates existing ones, and collects failures', async () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location,source_platform\n' +
      'Acme,John,+1234567890,john@acme.com,Tech,NYC,manual_upload\n' +
      'Beta,Jane,+1987654321,jane@beta.com,Tech,LA,manual_upload\n' +
      'Bad,Bob,123,bad-email,Tech,SF,manual_upload\n';

    (findExistingForDedup as jest.Mock)
      .mockResolvedValueOnce(null) // row 1 -> new
      .mockResolvedValueOnce({ id: 'existing-1', custom_fields: {}, tags: ['existing'] }); // row 2 -> existing
    (insertLead as jest.Mock).mockResolvedValue({ id: 'new-1' });
    (updateLead as jest.Mock).mockResolvedValue({ id: 'existing-1' });

    const summary = await importLeads(Buffer.from(csv), 'leads.csv', 'manual_upload', {
      id: 'admin-1',
    });

    expect(summary.total).toBe(3);
    expect(summary.created).toBe(1);
    expect(summary.updated).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.errors).toHaveLength(1);
    expect(insertLead).toHaveBeenCalledTimes(1);
    expect(updateLead).toHaveBeenCalledTimes(1);
    expect(enqueueScoringCalculate).toHaveBeenCalledWith('new-1');
    expect(enqueueScoringCalculate).toHaveBeenCalledWith('existing-1');
  });

  it('handles header typo buisness_name cleanly via alias mapping (F4)', async () => {
    const csv =
      'buisness_name,contact_name,phone,email,industry,location,source_platform\n' +
      'Acme Typo,John,+1234567890,john@acme.com,Tech,NYC,manual_upload\n';

    (findExistingForDedup as jest.Mock).mockResolvedValue(null);
    (insertLead as jest.Mock).mockResolvedValue({ id: 'new-typo' });

    const summary = await importLeads(Buffer.from(csv), 'leads.csv', 'manual_upload', {
      id: 'admin-1',
    });

    expect(summary.created).toBe(1);
    expect(insertLead).toHaveBeenCalledWith(
      expect.objectContaining({ business_name: 'Acme Typo' }),
    );
  });

  it('merges custom fields and tags non-destructively on duplicate update (F1)', async () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location,source_platform,tags\n' +
      'Acme,John,+1234567890,john@acme.com,Tech,NYC,manual_upload,new_tag\n';

    (findExistingForDedup as jest.Mock).mockResolvedValue({
      id: 'existing-1',
      tags: ['old_tag'],
      custom_fields: { vip: true },
    });
    (updateLead as jest.Mock).mockResolvedValue({ id: 'existing-1' });

    await importLeads(Buffer.from(csv), 'leads.csv', 'manual_upload', { id: 'admin-1' });

    expect(updateLead).toHaveBeenCalledWith(
      'existing-1',
      expect.objectContaining({
        tags: expect.arrayContaining(['old_tag', 'new_tag']),
        custom_fields: { vip: true },
      }),
    );
  });

  it('fails a row whose custom fields are invalid', async () => {
    const csv =
      'business_name,contact_name,phone,email,industry,location,source_platform\n' +
      'Acme,John,+1234567890,john@acme.com,Tech,NYC,manual_upload\n';
    (validateCustomFieldValues as jest.Mock).mockReturnValue({
      valid: false,
      sanitized: {},
      errors: ['bad field'],
    });

    const summary = await importLeads(Buffer.from(csv), 'leads.csv', 'manual_upload', {
      id: 'admin-1',
    });

    expect(summary.failed).toBe(1);
    expect(summary.created).toBe(0);
    expect(summary.errors[0].message).toContain('bad field');
  });
});
