import { z } from 'zod';
import { AppError } from '../../shared/middleware/errorHandler';
import { getFile } from '../files/files.service';
import {
  getWhatsAppTemplateCredentials,
  listApprovedWhatsAppTemplates,
  type ApprovedWhatsAppTemplate,
} from '../integrations/whatsapp/whatsapp.connector';
import type { MetaLeadParameter } from '../integrations/whatsapp/whatsapp-template-variables';
import { leadToVariableValues } from '../templates/templateDesign';

export interface MetaWhatsAppTemplateSelection {
  name: string;
  language: string;
  headerImageFileId?: string;
}

export async function resolveMetaWhatsAppTemplate(
  selection: MetaWhatsAppTemplateSelection & { businessAccountId?: string },
): Promise<{ template: ApprovedWhatsAppTemplate; headerImageUrl?: string }> {
  const { name, language, headerImageFileId } = selection;
  const credentials = selection.businessAccountId
    ? await getWhatsAppTemplateCredentials()
    : undefined;
  if (credentials && credentials.businessAccountId !== selection.businessAccountId) {
    throw new AppError(
      'This template belongs to a different WhatsApp account. Link it again.',
      422,
    );
  }
  const templates = credentials
    ? await listApprovedWhatsAppTemplates(name, credentials)
    : await listApprovedWhatsAppTemplates(name);
  const template = templates.find(
    (candidate) => candidate.name === name && candidate.language === language,
  );
  if (!template) {
    throw new AppError('This Meta template is no longer approved or supported for sending.', 422);
  }

  if (!template.requiresHeaderImage) {
    if (headerImageFileId)
      throw new AppError('This Meta template does not have an image header.', 422);
    return { template };
  }

  if (!headerImageFileId) {
    throw new AppError('Choose a header image from Files before sending this template.', 422);
  }
  const file = await getFile(headerImageFileId);
  const url = z.string().url().safeParse(file.url);
  if (
    !['image/jpeg', 'image/png'].includes(file.mime_type) ||
    file.size_bytes > 5 * 1024 * 1024 ||
    !url.success ||
    new URL(url.data).protocol !== 'https:'
  ) {
    throw new AppError('Choose a JPEG or PNG up to 5 MB with a public HTTPS URL.', 422);
  }
  return { template, headerImageUrl: file.url };
}

export function personalizeMetaWhatsAppTemplate(
  template: ApprovedWhatsAppTemplate,
  lead: Parameters<typeof leadToVariableValues>[0] & { email: string },
): { message: string; leadParameters?: MetaLeadParameter[] } {
  if (!template.bodyVariables?.length) return { message: template.body };

  const values = { ...leadToVariableValues(lead), email: lead.email } as Record<string, string>;
  const leadParameters = template.bodyVariables.map((name) => {
    const text = values[name]?.replace(/\s+/g, ' ').trim();
    if (!text) {
      throw new AppError(`Add the missing lead value for {{${name}}} before sending.`, 422);
    }
    return { name, text };
  });
  const replacements = new Map(leadParameters.map(({ name, text }) => [`{{${name}}}`, text]));
  const message = template.body.replace(
    /\{\{[a-z_]+\}\}/g,
    (token) => replacements.get(token) ?? token,
  );
  return { message, leadParameters };
}
