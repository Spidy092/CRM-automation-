import { createHash } from 'node:crypto';
import { AppError } from '../../shared/middleware/errorHandler';
import { whatsAppTemplateButtons } from '../integrations/whatsapp/whatsapp-template-buttons';
import {
  META_BUSINESS_NAME,
  META_BUSINESS_NAME_TOKEN,
} from '../integrations/whatsapp/whatsapp-template-variables';
import {
  getWhatsAppTemplateCredentials,
  isSupportedMetaTemplate,
  readMetaWhatsAppCatalog,
  submitMetaWhatsAppTemplate,
  uploadMetaWhatsAppHeaderSample,
} from '../integrations/whatsapp/whatsapp.connector';
import {
  metaTemplateReviewSchema,
  metaTemplateWebhookChangeSchema,
  metaTemplateWebhookEntrySchema,
  metaTemplateWebhookSchema,
  type MetaTemplateContent,
  type MetaMediaFormat,
  type NewMetaTemplate,
  metaMediaFormat,
} from './metaWhatsApp.schema';
import {
  findMetaTemplateReviews,
  storeMetaTemplateReviews,
  type MetaTemplateReview,
} from './metaWhatsApp.repository';

const headerFiles = {
  'image/jpeg': {
    format: 'IMAGE',
    extension: 'jpg',
    matches: (bytes: Buffer) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  },
  'image/png': {
    format: 'IMAGE',
    extension: 'png',
    matches: (bytes: Buffer) => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  },
  'application/pdf': {
    format: 'DOCUMENT',
    extension: 'pdf',
    matches: (bytes: Buffer) => bytes.subarray(0, 5).toString('ascii') === '%PDF-',
  },
  'video/mp4': {
    format: 'VIDEO',
    extension: 'mp4',
    matches: (bytes: Buffer) => bytes.subarray(4, 8).toString('ascii') === 'ftyp',
  },
} as const;

async function componentsFor(
  creds: Awaited<ReturnType<typeof getWhatsAppTemplateCredentials>>,
  { header, headerFormat, body, businessNameExample, footer, buttons }: MetaTemplateContent,
  file?: Express.Multer.File,
) {
  let mediaHeader: object[] = [];
  if (headerFormat) {
    if (header) throw new AppError('Choose either a text header or a media header.', 422);
    const mime = file?.mimetype;
    const details =
      mime && Object.hasOwn(headerFiles, mime)
        ? headerFiles[mime as keyof typeof headerFiles]
        : undefined;
    if (!file || !mime || details?.format !== headerFormat || !details.matches(file.buffer)) {
      throw new AppError('Choose a valid sample file that matches the header format.', 422);
    }
    if (headerFormat === 'IMAGE' && file.size > 5 * 1024 * 1024) {
      throw new AppError('Image samples must be 5 MB or smaller.', 422);
    }
    const handle = await uploadMetaWhatsAppHeaderSample(creds, {
      bytes: file.buffer,
      mime,
      name: `header-sample.${details.extension}`,
    });
    mediaHeader = [{ type: 'HEADER', format: headerFormat, example: { header_handle: [handle] } }];
  } else if (file) {
    throw new AppError('Select a media header format to attach a sample.', 422);
  }
  return [
    ...mediaHeader,
    ...(header ? [{ type: 'HEADER', format: 'TEXT', text: header }] : []),
    {
      type: 'BODY',
      text: body,
      ...(body.includes(META_BUSINESS_NAME_TOKEN) && {
        example: {
          body_text_named_params: [
            { param_name: META_BUSINESS_NAME, example: businessNameExample },
          ],
        },
      }),
    },
    ...(footer ? [{ type: 'FOOTER', text: footer }] : []),
    ...(buttons?.length ? [{ type: 'BUTTONS', buttons }] : []),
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
    headerFormat: MetaMediaFormat | null;
    body: string;
    footer: string;
    buttons: NonNullable<MetaTemplateContent['buttons']>;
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
    const buttons = whatsAppTemplateButtons.safeParse(
      template.components.find(({ type }) => type === 'BUTTONS')?.buttons ?? [],
    );
    const headerFormat = metaMediaFormat.safeParse(
      template.components.find(({ type }) => type === 'HEADER')?.format,
    );
    return [
      {
        id: template.id,
        name: template.name,
        language: template.language,
        category: template.category ?? null,
        status: template.status,
        editable: isSupportedMetaTemplate(template, true) && template.category !== 'AUTHENTICATION',
        header: text('HEADER'),
        headerFormat: headerFormat.success ? headerFormat.data : null,
        body: text('BODY'),
        footer: text('FOOTER'),
        buttons: buttons.success ? buttons.data : [],
        rejectedReason:
          template.status === 'REJECTED' && template.rejected_reason !== 'NONE'
            ? (template.rejected_reason ?? null)
            : null,
        review: byId.get(template.id) ?? null,
      },
    ];
  });
}

export async function createManagedMetaTemplate(
  { name, language, category, ...content }: NewMetaTemplate,
  file?: Express.Multer.File,
): Promise<{ id?: string; status?: string }> {
  const creds = await getWhatsAppTemplateCredentials();
  return submitMetaWhatsAppTemplate(creds, {
    name,
    language,
    category,
    ...(content.body.includes(META_BUSINESS_NAME_TOKEN) && { parameter_format: 'NAMED' }),
    components: await componentsFor(creds, content, file),
  });
}

export async function updateManagedMetaTemplate(
  id: string,
  content: MetaTemplateContent,
  file?: Express.Multer.File,
): Promise<{ id?: string; status?: string }> {
  const creds = await getWhatsAppTemplateCredentials();
  const catalog = await readMetaWhatsAppCatalog(creds);
  const template = catalog.find((entry) => entry.id === id);
  if (!template) throw new AppError('Template not found in the configured Meta account.', 404);
  if (template.category === 'AUTHENTICATION' || !isSupportedMetaTemplate(template, true)) {
    throw new AppError('This template has components that the CRM editor does not support.', 422);
  }
  const components = await componentsFor(creds, content, file);
  return submitMetaWhatsAppTemplate(
    creds,
    {
      components,
      ...(content.body.includes(META_BUSINESS_NAME_TOKEN) && { parameter_format: 'NAMED' }),
    },
    id,
  );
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
