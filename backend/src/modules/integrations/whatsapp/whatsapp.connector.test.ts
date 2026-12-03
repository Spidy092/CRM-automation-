/**
 * Unit tests for the WhatsApp Cloud API connector.
 * Covers loadCredentials() error/success branches and sendMessage() text +
 * template + failure paths. Network is stubbed via loggedFetch.
 */

jest.mock('../integrations.repository', () => ({
  findByName: jest.fn(),
  findCredentialsById: jest.fn(),
}));
jest.mock('../../../shared/utils/encryption', () => ({
  decryptJson: jest.fn(),
}));
jest.mock('../connector.base', () => ({
  ...jest.requireActual('../connector.base'),
  loggedFetch: jest.fn(),
}));

import {
  listApprovedWhatsAppTemplates,
  loadCredentials,
  sendMessage,
  submitMetaWhatsAppTemplate,
  testConnection,
  uploadMetaWhatsAppHeaderSample,
} from './whatsapp.connector';
import { findByName, findCredentialsById } from '../integrations.repository';
import { decryptJson } from '../../../shared/utils/encryption';
import { loggedFetch } from '../connector.base';
import { AppError } from '../../../shared/middleware/errorHandler';

const mockFindByName = findByName as jest.Mock;
const mockFindCreds = findCredentialsById as jest.Mock;
const mockDecrypt = decryptJson as jest.Mock;
const mockLoggedFetch = loggedFetch as jest.Mock;

const VALID = { phoneNumberId: '12345678901234', apiToken: 'EAAtoken', apiVersion: 'v20.0' };

function primeValidCreds() {
  mockFindByName.mockResolvedValue({ id: 'int-1' });
  mockFindCreds.mockResolvedValue('encrypted-blob');
  mockDecrypt.mockReturnValue(VALID);
}

beforeEach(() => jest.clearAllMocks());

describe('submit Meta templates', () => {
  const credentials = { ...VALID, businessAccountId: '12345' };
  const components = [{ type: 'BODY', text: 'Test template' }];

  it('submits a new template to the configured Meta business account', async () => {
    mockLoggedFetch.mockResolvedValueOnce({ ok: true, data: { id: '23456', status: 'PENDING' } });
    const payload = { name: 'test_template', language: 'en_US', category: 'UTILITY', components };
    await expect(submitMetaWhatsAppTemplate(credentials, payload)).resolves.toEqual({
      id: '23456',
      status: 'PENDING',
    });
    expect(mockLoggedFetch).toHaveBeenCalledWith(
      'https://graph.facebook.com/v20.0/12345/message_templates',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(payload) }),
      { channel: 'whatsapp' },
    );
  });

  it('edits a template using its Meta template ID', async () => {
    mockLoggedFetch.mockResolvedValueOnce({ ok: true, data: { success: true } });
    await expect(submitMetaWhatsAppTemplate(credentials, { components }, '23456')).resolves.toEqual({
      id: '23456',
    });
    expect(mockLoggedFetch).toHaveBeenCalledWith(
      'https://graph.facebook.com/v20.0/23456',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ components }) }),
      { channel: 'whatsapp' },
    );
  });

  it('uploads a header sample to the app session and returns the media handle', async () => {
    mockLoggedFetch
      .mockResolvedValueOnce({ ok: true, data: { id: 'upload:example?sig=abc' } })
      .mockResolvedValueOnce({ ok: true, data: { h: '4::media-handle' } });
    const bytes = Buffer.from('%PDF-example');
    await expect(uploadMetaWhatsAppHeaderSample({ ...credentials, appId: '34567' }, {
      bytes, mime: 'application/pdf', name: 'header-sample.pdf',
    })).resolves.toBe('4::media-handle');

    const url = new URL(mockLoggedFetch.mock.calls[0][0]);
    expect(url.pathname).toBe('/v20.0/34567/uploads');
    expect(url.searchParams.get('file_length')).toBe(String(bytes.length));
    expect(url.searchParams.get('file_type')).toBe('application/pdf');
    expect(mockLoggedFetch.mock.calls[1][0]).toBe('https://graph.facebook.com/v20.0/upload:example?sig=abc');
    expect(mockLoggedFetch.mock.calls[1][1]).toEqual(expect.objectContaining({
      headers: expect.objectContaining({ file_offset: '0' }),
      body: new Uint8Array(bytes),
    }));
  });
});

describe('whatsapp loadCredentials', () => {
  it('throws 404 when integration row is missing', async () => {
    mockFindByName.mockResolvedValue(null);
    await expect(loadCredentials()).rejects.toMatchObject({ statusCode: 404 });
  });

  it('throws 422 when credentials are not set', async () => {
    mockFindByName.mockResolvedValue({ id: 'int-1' });
    mockFindCreds.mockResolvedValue(null);
    await expect(loadCredentials()).rejects.toMatchObject({ statusCode: 422 });
  });

  it('throws 422 when decryption fails', async () => {
    mockFindByName.mockResolvedValue({ id: 'int-1' });
    mockFindCreds.mockResolvedValue('bad');
    mockDecrypt.mockImplementation(() => {
      throw new Error('bad key');
    });
    await expect(loadCredentials()).rejects.toBeInstanceOf(AppError);
  });

  it('throws 422 when stored credentials fail schema validation', async () => {
    mockFindByName.mockResolvedValue({ id: 'int-1' });
    mockFindCreds.mockResolvedValue('blob');
    mockDecrypt.mockReturnValue({ phoneNumberId: '' });
    await expect(loadCredentials()).rejects.toMatchObject({ statusCode: 422 });
  });

  it('returns parsed credentials on success', async () => {
    primeValidCreds();
    await expect(loadCredentials()).resolves.toMatchObject({ phoneNumberId: '12345678901234' });
  });

  it('parses draft credentials directly without querying database', async () => {
    const draft = {
      phoneNumberId: '98765432109876',
      apiToken: 'EAA_draft_token',
      apiVersion: 'v20.0',
      appSecret: 'secret123',
    };
    const creds = await loadCredentials(draft);
    expect(creds.phoneNumberId).toBe('98765432109876');
    expect(creds.apiToken).toBe('EAA_draft_token');
    expect(creds.apiVersion).toBe('v20.0');
    expect(creds.appSecret).toBe('secret123');
    expect(mockFindByName).not.toHaveBeenCalled();
    expect(mockFindCreds).not.toHaveBeenCalled();
  });

  it('throws 422 when draft credentials fail schema validation', async () => {
    const invalidDraft = { phoneNumberId: '123' };
    await expect(loadCredentials(invalidDraft)).rejects.toMatchObject({ statusCode: 422 });
    await expect(loadCredentials(invalidDraft)).rejects.toThrow('WhatsApp credentials invalid');
    expect(mockFindByName).not.toHaveBeenCalled();
    expect(mockFindCreds).not.toHaveBeenCalled();
  });
});

describe('whatsapp sendMessage', () => {
  it('sends a text message and returns the external id on success', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: true, status: 200, externalId: 'wamid.1', latencyMs: 12 });

    const res = await sendMessage({ leadId: 'l1', to: '+12025550000', body: 'hi' });

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.externalId).toBe('wamid.1');
    const [, init] = mockLoggedFetch.mock.calls[0];
    expect(JSON.parse(init.body as string).type).toBe('text');
  });

  it('builds a template payload when templateName is provided', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: true, status: 200, externalId: 'wamid.2', latencyMs: 8 });

    await sendMessage({
      leadId: 'l1',
      to: '+12025550000',
      body: 'ignored',
      templateName: 'welcome',
      templateVariables: ['Alice'],
    });

    const [, init] = mockLoggedFetch.mock.calls[0];
    const payload = JSON.parse(init.body as string);
    expect(payload.type).toBe('template');
    expect(payload.template.name).toBe('welcome');
  });

  it('propagates a failure result', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: false, status: 500, error: 'HTTP 500', latencyMs: 5, retryable: true });

    const res = await sendMessage({ leadId: 'l1', to: '+12025550000', body: 'hi' });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe('HTTP 500');
  });

  it('builds an image media message with the body as caption when media is an image', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: true, status: 200, externalId: 'wamid.3', latencyMs: 9 });

    await sendMessage({
      leadId: 'l1',
      to: '+12025550000',
      body: 'Check this out',
      media: { url: 'http://x/flyer.png', mimeType: 'image/png', filename: 'flyer.png' },
    });

    const [, init] = mockLoggedFetch.mock.calls[0];
    const payload = JSON.parse(init.body as string);
    expect(payload.type).toBe('image');
    expect(payload.image).toEqual({ link: 'http://x/flyer.png', caption: 'Check this out' });
  });

  it('builds a document media message with a filename when media is not an image', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: true, status: 200, externalId: 'wamid.4', latencyMs: 9 });

    await sendMessage({
      leadId: 'l1',
      to: '+12025550000',
      body: 'Your invoice',
      media: { url: 'http://x/invoice.pdf', mimeType: 'application/pdf', filename: 'invoice.pdf' },
    });

    const [, init] = mockLoggedFetch.mock.calls[0];
    const payload = JSON.parse(init.body as string);
    expect(payload.type).toBe('document');
    expect(payload.document).toEqual({
      link: 'http://x/invoice.pdf',
      filename: 'invoice.pdf',
      caption: 'Your invoice',
    });
  });

  it('prefers media over a template when both are set', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: true, status: 200, externalId: 'wamid.5', latencyMs: 9 });

    await sendMessage({
      leadId: 'l1',
      to: '+12025550000',
      body: 'hi',
      templateName: 'welcome',
      media: { url: 'http://x/flyer.png', mimeType: 'image/png', filename: 'flyer.png' },
    });

    const [, init] = mockLoggedFetch.mock.calls[0];
    expect(JSON.parse(init.body as string).type).toBe('image');
  });

  it('sends the image header and the named business name parameter together', async () => {
    primeValidCreds();
    mockLoggedFetch.mockResolvedValue({ ok: true, status: 200 });
    const link = 'https://crm.example.com/uploads/files/logo.png';
    await sendMessage({ leadId: 'l1', to: '+12025550000', body: 'Hello', templateName: 'greetings',
      templateLanguage: 'en_US', templateHeaderImageUrl: link, templateLeadParameters: [
        { name: 'business_name', text: 'Green Valley School' },
        { name: 'first_name', text: 'Alex' },
        { name: 'contact_name', text: 'Alex Rao' },
        { name: 'email', text: 'office@example.com' },
        { name: 'location', text: 'Bangalore' },
      ] });
    const [, init] = mockLoggedFetch.mock.calls[0];
    expect(JSON.parse(init.body as string)).toMatchObject({
      type: 'template',
      template: {
        name: 'greetings',
        language: { code: 'en_US' },
        components: [
          { type: 'header', parameters: [{ type: 'image', image: { link } }] },
          { type: 'body', parameters: [
            { type: 'text', parameter_name: 'business_name', text: 'Green Valley School' },
            { type: 'text', parameter_name: 'first_name', text: 'Alex' },
            { type: 'text', parameter_name: 'contact_name', text: 'Alex Rao' },
            { type: 'text', parameter_name: 'email', text: 'office@example.com' },
            { type: 'text', parameter_name: 'location', text: 'Bangalore' },
          ] },
        ],
      },
    });
  });
});

describe('approved Meta templates', () => {
  it('returns approved fixed-text templates across pages without following an external next URL', async () => {
    primeValidCreds();
    mockFindByName.mockResolvedValue({ id: 'int-1', is_enabled: true });
    mockDecrypt.mockReturnValue({ ...VALID, businessAccountId: '98765' });
    const template = {
      name: 'hello_world',
      language: 'en_US',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello from Meta' }],
    };
    mockLoggedFetch
      .mockResolvedValueOnce({ ok: true, data: {
        data: [
          { ...template, status: 'PENDING' },
          { ...template, components: [{ type: 'BODY', text: 'Hello {{1}}' }] },
        ],
        paging: { next: 'https://example.test/', cursors: { after: 'page-two' } },
      } })
      .mockResolvedValueOnce({ ok: true, data: { data: [
        template,
        { ...template, name: 'greetings', components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'BODY', text: 'We are reaching out to {{business_name}} today.' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'website', url: 'https://example.com/' }] },
        ] },
        { ...template, name: 'brochure', components: [{ type: 'HEADER', format: 'DOCUMENT' }, ...template.components] },
      ] } });

    await expect(listApprovedWhatsAppTemplates()).resolves.toEqual([
      { name: 'hello_world', language: 'en_US', body: 'Hello from Meta' },
      { name: 'greetings', language: 'en_US', body: 'We are reaching out to {{business_name}} today.', requiresHeaderImage: true, bodyVariables: ['business_name'] },
    ]);
    expect(String(mockLoggedFetch.mock.calls[1][0])).toMatch(/^https:\/\/graph\.facebook\.com\/v20\.0\/98765\/message_templates\?/);
    expect(String(mockLoggedFetch.mock.calls[1][0])).toContain('after=page-two');
  });

  it('keeps the catalog unavailable on an existing integration until the account is configured', async () => {
    primeValidCreds();
    mockFindByName.mockResolvedValue({ id: 'int-1', is_enabled: true });
    await expect(listApprovedWhatsAppTemplates()).rejects.toThrow('Set the Meta business account ID');
  });
});

describe('whatsapp testConnection', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns ok: true with latency on 200 response from Meta Graph API', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
    } as Response);

    const res = await testConnection(VALID);
    expect(res.ok).toBe(true);
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    expect(global.fetch).toHaveBeenCalledWith(
      `https://graph.facebook.com/${VALID.apiVersion}/${VALID.phoneNumberId}`,
      expect.objectContaining({
        headers: { authorization: `Bearer ${VALID.apiToken}` },
      }),
    );
  });

  it('returns ok: false with Meta error message on failure', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: jest.fn().mockResolvedValue({
        error: { message: 'Invalid OAuth access token' },
      }),
    } as unknown as Response);

    const res = await testConnection(VALID);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Invalid OAuth access token');
  });

  it('returns ok: false when network error occurs', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Connection timed out'));

    const res = await testConnection(VALID);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Connection timed out');
  });
});
