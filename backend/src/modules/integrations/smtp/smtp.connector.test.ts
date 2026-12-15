/**
 * Unit tests for the SMTP (Nodemailer) email connector.
 * Covers loadCredentials() error/success branches and sendEmail() success +
 * failure + credential-load-failure paths. Nodemailer is fully mocked.
 */

const mockSendMail = jest.fn();
const mockVerify = jest.fn();

jest.mock('../integrations.repository', () => ({
  findByName: jest.fn(),
  findCredentialsById: jest.fn(),
}));
jest.mock('../../../shared/utils/encryption', () => ({
  decryptJson: jest.fn(),
}));
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: jest.fn(() => ({ sendMail: mockSendMail, verify: mockVerify })) },
  createTransport: jest.fn(() => ({ sendMail: mockSendMail, verify: mockVerify })),
}));
jest.mock('../../../shared/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { loadCredentials, sendEmail, testConnection } from './smtp.connector';
import { findByName, findCredentialsById } from '../integrations.repository';
import { decryptJson } from '../../../shared/utils/encryption';
import { AppError } from '../../../shared/middleware/errorHandler';

const mockFindByName = findByName as jest.Mock;
const mockFindCreds = findCredentialsById as jest.Mock;
const mockDecrypt = decryptJson as jest.Mock;

const VALID = {
  host: 'smtp.x.com',
  port: 587,
  secure: false,
  user: 'u',
  pass: 'p',
  fromEmail: 'a@b.com',
  fromName: 'X',
};

function primeValidCreds() {
  mockFindByName.mockResolvedValue({ id: 'int-1' });
  mockFindCreds.mockResolvedValue('encrypted-blob');
  mockDecrypt.mockReturnValue(VALID);
}

beforeEach(() => jest.clearAllMocks());

describe('smtp loadCredentials', () => {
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
    await expect(loadCredentials()).rejects.toMatchObject({ statusCode: 422 });
  });

  it('throws 422 when stored credentials fail schema validation', async () => {
    mockFindByName.mockResolvedValue({ id: 'int-1' });
    mockFindCreds.mockResolvedValue('blob');
    mockDecrypt.mockReturnValue({ host: '' });
    await expect(loadCredentials()).rejects.toMatchObject({ statusCode: 422 });
  });

  it('returns parsed credentials on success', async () => {
    primeValidCreds();
    await expect(loadCredentials()).resolves.toMatchObject({ host: 'smtp.x.com', port: 587 });
  });

  it('parses draft credentials directly without querying database', async () => {
    const draft = {
      host: 'smtp.gmail.com',
      port: '587',
      secure: false,
      user: 'user@example.com',
      pass: 'secret',
      fromEmail: 'user@example.com',
    };
    const creds = await loadCredentials(draft);
    expect(creds.host).toBe('smtp.gmail.com');
    expect(creds.port).toBe(587);
    expect(creds.user).toBe('user@example.com');
    expect(mockFindByName).not.toHaveBeenCalled();
    expect(mockFindCreds).not.toHaveBeenCalled();
  });

  it('throws 422 when draft credentials fail schema validation', async () => {
    const invalidDraft = { host: 'smtp.gmail.com' };
    await expect(loadCredentials(invalidDraft)).rejects.toMatchObject({ statusCode: 422 });
    await expect(loadCredentials(invalidDraft)).rejects.toThrow('SMTP credentials invalid');
    expect(mockFindByName).not.toHaveBeenCalled();
    expect(mockFindCreds).not.toHaveBeenCalled();
  });
});

describe('smtp sendEmail', () => {
  it('sends an email and returns the cleaned external id on success', async () => {
    primeValidCreds();
    mockSendMail.mockResolvedValue({ messageId: '<id@host>' });

    const res = await sendEmail({
      leadId: 'l1',
      to: 'dest@x.com',
      subject: 'Hi',
      htmlBody: '<p>Hello</p>',
    });

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.externalId).toBe('id@host');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(mockSendMail.mock.calls[0][0]).not.toHaveProperty('replyTo');
  });

  it.each([
    { campaignId: 'c1', useConfiguredReplyTo: undefined },
    { campaignId: null, useConfiguredReplyTo: true },
  ])('uses the configured Reply-To for outreach %j', async (outreach) => {
    primeValidCreds();
    mockDecrypt.mockReturnValue({ ...VALID, replyToEmail: 'sales@example.org' });
    mockSendMail.mockResolvedValue({ messageId: 'id@host' });

    await sendEmail({
      leadId: 'l1',
      ...outreach,
      to: 'dest@example.com',
      subject: 'Hi',
      htmlBody: '<p>Hi</p>',
    });

    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: '"X" <a@b.com>', replyTo: 'sales@example.org' }),
    );
  });

  it('sends the portfolio button in HTML and its URL in plain text', async () => {
    primeValidCreds();
    mockSendMail.mockResolvedValue({ messageId: 'id@host' });
    const html = 'Hello <a data-crm-portfolio="true" href="https://files.example.com/p.pdf?a=1&amp;b=2">View portfolio</a>';
    await sendEmail({ leadId: 'l1', to: 'dest@example.com', subject: 'Portfolio', htmlBody: html });
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({ html, text: 'Hello View portfolio (https://files.example.com/p.pdf?a=1&b=2)' }));
  });

  it('returns a retryable failure when sendMail rejects', async () => {
    primeValidCreds();
    mockSendMail.mockRejectedValue(new Error('smtp down'));

    const res = await sendEmail({
      leadId: 'l1',
      to: 'dest@x.com',
      subject: 'Hi',
      htmlBody: '<p>Hello</p>',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('smtp down');
      expect(res.retryable).toBe(true);
    }
  });

  it('returns a non-retryable failure when loadCredentials fails', async () => {
    mockFindByName.mockResolvedValue(null);

    const res = await sendEmail({
      leadId: 'l1',
      to: 'dest@x.com',
      subject: 'Hi',
      htmlBody: '<p>Hello</p>',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.retryable).toBe(false);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('passes attachments through to nodemailer using the local storage path', async () => {
    primeValidCreds();
    mockSendMail.mockResolvedValue({ messageId: '<id@host>' });

    await sendEmail({
      leadId: 'l1',
      to: 'dest@x.com',
      subject: 'Hi',
      htmlBody: '<p>Hello</p>',
      attachments: [{ filename: 'flyer.png', mimeType: 'image/png', storagePath: '/x/flyer.png' }],
    });

    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [{ filename: 'flyer.png', path: '/x/flyer.png', contentType: 'image/png' }],
      }),
    );
  });
});

describe('smtp testConnection', () => {
  it('returns ok: true when transporter.verify succeeds', async () => {
    mockVerify.mockResolvedValue(true);
    const res = await testConnection(VALID);
    expect(res.ok).toBe(true);
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    expect(mockVerify).toHaveBeenCalledTimes(1);
  });

  it('returns ok: false when transporter.verify rejects', async () => {
    mockVerify.mockRejectedValue(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'));
    const res = await testConnection(VALID);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Invalid login: 535-5.7.8 Username and Password not accepted');
  });
});
