import { parse as parseCsv } from 'csv-parse/sync';
import { read as readXlsx, utils } from 'xlsx';
import { enqueueLeadEvent, enqueueScoringCalculate } from '../../workers/queue';
import { writeAuditLog } from '../../shared/utils/audit';
import {
  isE164,
  isPlaceholderEmail,
  isPlaceholderPhone,
  normalizePhone,
} from '../../shared/utils/phone';
import { findActiveDefinitions } from '../custom-fields/customFields.repository';
import { validateCustomFieldValues } from '../custom-fields/customFields.service';
import {
  findCrossSourceImportMatches,
  findExistingForDedup,
  insertLead,
  updateLead,
  type ImportContactIdentity,
} from './leads.repository';
import { createLeadSchema, type importLeadOptionsSchema } from './leads.schema';
import { findStageById } from '../pipeline/pipeline.repository';
import { AppError } from '../../shared/middleware/errorHandler';
import { withTransaction } from '../../shared/utils/db';
import { persistLeadStageEvent } from '../../shared/events/leadStageEvent';
import type { z } from 'zod';
import { ImportSummary, LeadInput } from './leads.types';

const ALLOWED_EXTENSIONS = ['.csv', '.xlsx', '.xls'];

const HEADER_ALIASES: Record<string, string> = {
  buisness_name: 'business_name',
  business: 'business_name',
  company: 'business_name',
  company_name: 'business_name',
  organization: 'business_name',
  contact: 'contact_name',
  name: 'contact_name',
  full_name: 'contact_name',
  client_name: 'contact_name',
  phone_number: 'phone',
  mobile: 'phone',
  cell: 'phone',
  telephone: 'phone',
  email_address: 'email',
  e_mail: 'email',
  site: 'website',
  url: 'website',
  web: 'website',
  sector: 'industry',
  category: 'industry',
  address: 'location',
  city: 'location',
  city_state: 'location',
  nation: 'country',
  rating: 'google_rating',
  stars: 'google_rating',
  reviews: 'review_count',
  reviews_count: 'review_count',
  source: 'source_platform',
  platform: 'source_platform',
  tag: 'tags',
  labels: 'tags',
  note: 'notes',
  comments: 'notes',
  description: 'notes',
};

export function isSupportedFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Parse an uploaded file buffer into an array of row objects (header-keyed across all sheets). */
export function parseFile(buffer: Buffer, filename: string): Record<string, unknown>[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) {
    return parseCsv(buffer, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
    }) as Record<string, unknown>[];
  }
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const wb = readXlsx(buffer, { type: 'buffer' });
    const allRows: Record<string, unknown>[] = [];
    for (const name of wb.SheetNames) {
      const sheet = wb.Sheets[name];
      if (sheet) {
        const sheetRows = utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
        allRows.push(...sheetRows);
      }
    }
    return allRows;
  }
  throw new Error('Unsupported file type');
}

function normalizeHeader(key: string): string {
  const norm = key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return HEADER_ALIASES[norm] ?? norm;
}

function toStr(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function toNumOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function mapRow(raw: Record<string, unknown>, defaultSource: string): LeadInput {
  const norm: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    norm[normalizeHeader(k)] = v;
  }

  const rowSource = toStr(norm.source_platform);
  const tagsRaw = toStr(norm.tags);

  const standardKeys = new Set([
    'business_name',
    'contact_name',
    'phone',
    'email',
    'website',
    'industry',
    'location',
    'country',
    'google_rating',
    'review_count',
    'source_platform',
    'tags',
    'additional_emails',
    'additional_phones',
    'notes',
  ]);

  const custom_fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(norm)) {
    if (!standardKeys.has(k) && v !== '') {
      custom_fields[k] = v;
    }
  }

  return {
    business_name: toStr(norm.business_name),
    contact_name: toStr(norm.contact_name),
    phone: toStr(norm.phone),
    email: toStr(norm.email),
    additional_emails: toStr(norm.additional_emails)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    additional_phones: toStr(norm.additional_phones)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    website: toStr(norm.website) || null,
    industry: toStr(norm.industry),
    location: toStr(norm.location),
    country: toStr(norm.country) || null,
    google_rating: toNumOrNull(norm.google_rating),
    review_count: toNumOrNull(norm.review_count),
    source_platform: rowSource || defaultSource,
    tags: tagsRaw
      ? tagsRaw
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [],
    notes: toStr(norm.notes) || null,
    custom_fields,
  };
}

interface ImportActor {
  id: string;
  ipAddress?: string | null;
}

/**
 * Import leads from a parsed file buffer. Each row is validated and upserted
 * independently so one bad row does not abort the whole batch. Dedup is on
 * (email OR phone) + source_platform (TRD §8.3).
 */
export async function importLeads(
  buffer: Buffer,
  filename: string,
  defaultSource: string,
  actor: ImportActor,
  options: z.infer<typeof importLeadOptionsSchema> = {},
): Promise<ImportSummary> {
  const stageId = options.pipeline_stage_id;
  const stage = stageId ? await findStageById(stageId) : null;
  if (stageId) {
    if (!stage) throw new AppError('Import destination stage was not found', 404);
    if (stage.is_terminal_won || stage.is_terminal_lost) {
      throw new AppError('Choose an in-progress stage for new leads', 422);
    }
  }
  const preview = options.preview === 'true';
  const previewOwners = new Map<string, string>();
  const previewContacts = new Map<string, { email: string; phone: string }>();
  const contactKey = (source: string, channel: string, value: string): string =>
    JSON.stringify([source, channel, value]);
  const contactIdentities: ImportContactIdentity[] = [];
  const rows = parseFile(buffer, filename);
  const summary: ImportSummary = {
    total: rows.length,
    created: 0,
    updated: 0,
    failed: 0,
    errors: [],
  };

  const defs = await findActiveDefinitions();

  for (let idx = 0; idx < rows.length; idx++) {
    const rowNumber = idx + 2; // +1 for 0-index, +1 for header row
    try {
      const mapped = mapRow(rows[idx], defaultSource);
      const parsed = createLeadSchema.safeParse(mapped);
      if (!parsed.success) {
        summary.failed++;
        summary.errors.push({
          row: rowNumber,
          message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        });
        continue;
      }

      const input: LeadInput = {
        ...parsed.data,
        email: parsed.data.email.trim().toLowerCase(),
        phone: normalizePhone(parsed.data.phone),
        additional_emails: parsed.data.additional_emails?.map((email) => email.toLowerCase()),
        additional_phones: parsed.data.additional_phones?.map(normalizePhone),
      };

      const cfResult = validateCustomFieldValues(defs, input.custom_fields ?? null);
      if (!cfResult.valid) {
        summary.failed++;
        summary.errors.push({ row: rowNumber, message: cfResult.errors.join('; ') });
        continue;
      }
      input.custom_fields = cfResult.sanitized;

      const existing = await findExistingForDedup(input.email, input.phone, input.source_platform);
      if (preview) {
        const emails = [input.email, ...(input.additional_emails ?? [])].filter(
          (email) => email && !isPlaceholderEmail(email),
        );
        const phones = [input.phone, ...(input.additional_phones ?? [])].filter(
          (phone) => isE164(phone) && !isPlaceholderPhone(phone),
        );
        if (emails.length || phones.length) {
          contactIdentities.push({ row: rowNumber, source: input.source_platform, emails, phones });
        }
        const keys = {
          email: contactKey(input.source_platform, 'email', input.email),
          phone: contactKey(input.source_platform, 'phone', input.phone),
        };
        const matchedDbContact = existing && previewContacts.get(existing.id);
        const stillMatchesDb =
          existing &&
          (!matchedDbContact ||
            (input.email && input.email === matchedDbContact.email) ||
            (input.phone && input.phone === matchedDbContact.phone));
        const owner =
          (input.email && previewOwners.get(keys.email)) ||
          (input.phone && previewOwners.get(keys.phone)) ||
          (stillMatchesDb ? existing.id : undefined);
        if (owner && options.duplicate_mode === 'skip') {
          summary.skipped = (summary.skipped ?? 0) + 1;
        } else {
          const id = owner || `import-row-${rowNumber}`;
          const previous =
            previewContacts.get(id) ?? (existing?.id === id ? existing : { email: '', phone: '' });
          const current = {
            email: input.email || previous.email,
            phone: input.phone || previous.phone,
          };
          for (const channel of ['email', 'phone'] as const) {
            const oldKey = contactKey(input.source_platform, channel, previous[channel]);
            if (previewOwners.get(oldKey) === id) previewOwners.delete(oldKey);
            if (current[channel])
              previewOwners.set(contactKey(input.source_platform, channel, current[channel]), id);
          }
          previewContacts.set(id, current);
          if (owner) summary.updated++;
          else summary.created++;
        }
        continue;
      }
      if (existing && options.duplicate_mode === 'skip') {
        summary.skipped = (summary.skipped ?? 0) + 1;
        continue;
      }
      if (existing) {
        const mergePatch: Partial<LeadInput> = {};
        if (input.business_name) mergePatch.business_name = input.business_name;
        if (input.contact_name) mergePatch.contact_name = input.contact_name;
        if (input.phone) mergePatch.phone = input.phone;
        if (input.email) mergePatch.email = input.email;
        if (input.additional_emails?.length) {
          mergePatch.additional_emails = [
            ...new Set([...(existing.additional_emails ?? []), ...input.additional_emails]),
          ];
        }
        if (input.additional_phones?.length) {
          mergePatch.additional_phones = [
            ...new Set([...(existing.additional_phones ?? []), ...input.additional_phones]),
          ];
        }
        if (input.website) mergePatch.website = input.website;
        if (input.industry) mergePatch.industry = input.industry;
        if (input.location) mergePatch.location = input.location;
        if (input.country) mergePatch.country = input.country;
        if (input.google_rating !== null) mergePatch.google_rating = input.google_rating;
        if (input.review_count !== null) mergePatch.review_count = input.review_count;
        if (input.notes) mergePatch.notes = input.notes;

        const existingCustomFields =
          typeof existing.custom_fields === 'object' && existing.custom_fields !== null
            ? existing.custom_fields
            : {};
        mergePatch.custom_fields = { ...existingCustomFields, ...(input.custom_fields ?? {}) };

        const existingTags = Array.isArray(existing.tags) ? existing.tags : [];
        mergePatch.tags = Array.from(new Set([...existingTags, ...(input.tags ?? [])]));

        const updated = await updateLead(existing.id, mergePatch);
        summary.updated++;
        await writeAuditLog({
          userId: actor.id,
          action: 'lead.updated',
          entityType: 'lead',
          entityId: updated.id,
          newValue: { source: 'import' },
          ipAddress: actor.ipAddress ?? null,
        });
        void enqueueScoringCalculate(updated.id);
      } else {
        const destination = stage ? { ...input, pipeline_stage_id: stage.id } : input;
        const created =
          stage && options.trigger_stage_automation !== 'false'
            ? await withTransaction(async (client) => {
                const lead = await insertLead(destination, client);
                await persistLeadStageEvent(
                  lead.id,
                  {
                    fromStageId: null,
                    toStageId: stage.id,
                    pipelineId: stage.pipeline_id,
                  },
                  client,
                );
                return lead;
              })
            : await insertLead(destination);
        summary.created++;
        await writeAuditLog({
          userId: actor.id,
          action: 'lead.created',
          entityType: 'lead',
          entityId: created.id,
          newValue: { source: 'import' },
          ipAddress: actor.ipAddress ?? null,
        });
        void enqueueLeadEvent({ event: 'lead.created', leadId: created.id, payload: {} });
        void enqueueScoringCalculate(created.id);
      }
    } catch (err) {
      summary.failed++;
      summary.errors.push({
        row: rowNumber,
        message: err instanceof Error ? err.message : 'unknown error',
      });
    }
  }

  if (contactIdentities.length) {
    const matches = await findCrossSourceImportMatches(contactIdentities);
    if (matches.length) summary.cross_source_matches = matches;
  }
  return summary;
}
