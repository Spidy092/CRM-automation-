import { createHash } from 'node:crypto';
import { AppError } from '../../shared/middleware/errorHandler';
import {
  getWhatsAppTemplateCredentials,
  isFixedTextMetaTemplate,
  readMetaWhatsAppCatalog,
  submitMetaWhatsAppTemplate,
} from '../integrations/whatsapp/whatsapp.connector';
import {
  metaTemplateReviewSchema,
  metaTemplateWebhookChangeSchema,
  metaTemplateWebhookEntrySchema,
  metaTemplateWebhookSchema,
  type MetaTemplateContent,
  type NewMetaTemplate,
} from './metaWhatsApp.schema';
import {
  findMetaTemplateReviews,
  storeMetaTemplateReviews,
  type MetaTemplateReview,
} from './metaWhatsApp.repository';

function componentsFor({ header, body, footer }: MetaTemplateContent) {
  return [
    ...(header ? [{ type: 'HEADER', format: 'TEXT', text: header }] : []),
    { type: 'BODY', text: body },
    ...(footer ? [{ type: 'FOOTER', text: footer }] : []),
  ];
}

export async function listManagedMetaTemplates(): Promise<
  {
    id: string;
    name: string;
    language: string;
    category: string | null;
    status: string;
    editable: boolean;
    header: string;
    body: string;
    footer: string;
    rejectedReason: string | null;
    review: MetaTemplateReview | null;
  }[]
> {
  const creds = await getWhatsAppTemplateCredentials();
  const [templates, reviews] = await Promise.all([
    readMetaWhatsAppCatalog(creds),
    findMetaTemplateReviews(creds.businessAccountId),
  ]);
  const byId = new Map(reviews.map((review) => [review.templateId, review]));

  return templates.flatMap((template) => {
    if (!template.id) return [];
    const text = (type: string) =>
      template.components.find((component) => component.type === type)?.text ?? '';
    return [
      {
        id: template.id,
        name: template.name,
        language: template.language,
        category: template.category ?? null,
        status: template.status,
        editable: isFixedTextMetaTemplate(template) && template.category !== 'AUTHENTICATION',
        header: text('HEADER'),
        body: text('BODY'),
        footer: text('FOOTER'),
        rejectedReason:
          template.status === 'REJECTED' && template.rejected_reason !== 'NONE'
            ? (template.rejected_reason ?? null)
            : null,
        review: byId.get(template.id) ?? null,
      },
    ];
  });
}

export async function createManagedMetaTemplate({
  name,
  language,
  category,
  ...content
}: NewMetaTemplate): Promise<{ id?: string; status?: string }> {
  const creds = await getWhatsAppTemplateCredentials();
  return submitMetaWhatsAppTemplate(creds, {
    name,
    language,
    category,
    components: componentsFor(content),
  });
}

export async function updateManagedMetaTemplate(
  id: string,
  content: MetaTemplateContent,
): Promise<{ id?: string; status?: string }> {
  const creds = await getWhatsAppTemplateCredentials();
  const catalog = await readMetaWhatsAppCatalog(creds);
  const template = catalog.find((entry) => entry.id === id);
  if (!template) throw new AppError('Template not found in the configured Meta account.', 404);
  if (template.category === 'AUTHENTICATION' || !isFixedTextMetaTemplate(template)) {
    throw new AppError('Only fixed text templates can be edited in the CRM.', 422);
  }
  return submitMetaWhatsAppTemplate(creds, { components: componentsFor(content) }, id);
}

export async function recordMetaTemplateReviews(body: unknown): Promise<void> {
  const payload = metaTemplateWebhookSchema.safeParse(body);
  if (!payload.success) return;
  const records = payload.data.entry.flatMap((rawEntry) => {
    const entry = metaTemplateWebhookEntrySchema.safeParse(rawEntry);
    if (!entry.success) return [];
    const { id: accountId, time, changes } = entry.data;
    return changes.flatMap((rawChange) => {
      const change = metaTemplateWebhookChangeSchema.safeParse(rawChange);
      if (!change.success) return [];
      const parsed = metaTemplateReviewSchema.safeParse(change.data.value);
      if (!parsed.success) return [];
      const value = parsed.data;
      const review = {
        templateId: value.message_template_id,
        time,
        status: value.event,
        reason:
          [value.rejection_info?.reason ?? value.reason, value.rejection_info?.recommendation]
            .filter((part) => part && part !== 'NONE')
            .join(' ') || null,
      };
      const digest = createHash('sha256').update(JSON.stringify(review)).digest('hex');
      return [{ accountId, key: `${accountId}:${digest}`, review }];
    });
  });
  if (records.length) await storeMetaTemplateReviews(records);
}
