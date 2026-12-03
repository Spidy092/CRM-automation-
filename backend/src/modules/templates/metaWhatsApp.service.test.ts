import {
  getWhatsAppTemplateCredentials,
  submitMetaWhatsAppTemplate,
  uploadMetaWhatsAppHeaderSample,
} from '../integrations/whatsapp/whatsapp.connector';
import { createMetaTemplateSchema } from './metaWhatsApp.schema';
import { createManagedMetaTemplate } from './metaWhatsApp.service';

jest.mock('../integrations/whatsapp/whatsapp.connector');

const credentials = {
  appId: '12345',
  businessAccountId: '23456',
  phoneNumberId: '34567',
  apiVersion: 'v20.0',
  apiToken: 'test-token',
};
const data = {
  name: 'school_information',
  category: 'MARKETING',
  language: 'en_US',
  headerFormat: 'DOCUMENT',
  body: 'See our guide to school websites.',
  buttons: [
    { type: 'URL', text: 'Visit website', url: 'https://example.com' },
    { type: 'QUICK_REPLY', text: 'Send details' },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getWhatsAppTemplateCredentials).mockResolvedValue(credentials);
  jest.mocked(uploadMetaWhatsAppHeaderSample).mockResolvedValue('sample-handle');
});

it('requires a sample for every lead variable and submits the named examples to Meta', async () => {
  const { headerFormat: _headerFormat, ...base } = data;
  const input = { ...base, body: 'Hello {{first_name}}, are you at {{business_name}} in {{location}}? We have {{contact_name}} and {{email}} on file.' };
  expect(createMetaTemplateSchema.safeParse(input).success).toBe(false);
  expect(createMetaTemplateSchema.safeParse({ ...input, body: 'Hello {{unknown_name}} team.' }).success).toBe(false);
  expect(createMetaTemplateSchema.safeParse({ ...input, body: 'Hello {{first_name}}, {{first_name}} team.' }).success).toBe(false);
  await createManagedMetaTemplate(createMetaTemplateSchema.parse({
    ...input, variableExamples: {
      first_name: 'Alex', business_name: 'Green Valley School', location: 'Bangalore',
      contact_name: 'Alex Rao', email: 'office@example.com',
    },
  }));
  expect(submitMetaWhatsAppTemplate).toHaveBeenCalledWith(credentials, expect.objectContaining({
    parameter_format: 'NAMED',
    components: expect.arrayContaining([{
      type: 'BODY',
      text: input.body,
      example: { body_text_named_params: [
        { param_name: 'first_name', example: 'Alex' },
        { param_name: 'business_name', example: 'Green Valley School' },
        { param_name: 'location', example: 'Bangalore' },
        { param_name: 'contact_name', example: 'Alex Rao' },
        { param_name: 'email', example: 'office@example.com' },
      ] },
    }]),
  }));
});

it('uploads the PDF sample and submits the header and buttons for review', async () => {
  const buffer = Buffer.from('%PDF-example');
  await createManagedMetaTemplate(createMetaTemplateSchema.parse(data), {
    mimetype: 'application/pdf', buffer, size: buffer.length,
  } as Express.Multer.File);

  expect(uploadMetaWhatsAppHeaderSample).toHaveBeenCalledWith(credentials, {
    bytes: buffer, mime: 'application/pdf', name: 'header-sample.pdf',
  });
  expect(submitMetaWhatsAppTemplate).toHaveBeenCalledWith(credentials, {
    name: data.name,
    category: data.category,
    language: data.language,
    components: [
      { type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['sample-handle'] } },
      { type: 'BODY', text: data.body },
      { type: 'BUTTONS', buttons: data.buttons },
    ],
  });
});

it('rejects a spoofed file before making any request to Meta', async () => {
  const buffer = Buffer.from('plaintext');
  await expect(createManagedMetaTemplate(createMetaTemplateSchema.parse(data), {
    mimetype: 'application/pdf', buffer, size: buffer.length,
  } as Express.Multer.File)).rejects.toThrow('Choose a valid sample file');
  expect(uploadMetaWhatsAppHeaderSample).not.toHaveBeenCalled();
  expect(submitMetaWhatsAppTemplate).not.toHaveBeenCalled();
});

it('rejects interleaved quick replies and call-to-action buttons', () => {
  expect(createMetaTemplateSchema.safeParse({
    ...data,
    buttons: [...data.buttons, { type: 'PHONE_NUMBER', text: 'Call', phone_number: '+12025550123' }],
  }).success).toBe(false);
});
