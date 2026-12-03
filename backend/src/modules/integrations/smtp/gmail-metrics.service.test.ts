import { recordCampaignEmailMailboxEvent } from '../../outreach/outreach.service';
import { recordGmailMessageMetrics } from './gmail-metrics.service';

jest.mock('../../outreach/outreach.service');

const record = jest.mocked(recordCampaignEmailMailboxEvent);
const mailbox = 'crm@example.test';
const timestamp = '1790000000000';
const message = (labels: string[], headers: Record<string, string>) => ({
  internalDate: timestamp,
  labelIds: labels,
  payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
});

beforeEach(() => record.mockReset());

it('uses the original Message-ID only when Gmail has the message in the inbox', async () => {
  const headers = { 'Message-ID': '<original@example.test>', From: mailbox };
  await recordGmailMessageMetrics(message(['SENT'], headers), mailbox);
  expect(record).not.toHaveBeenCalled();
  await recordGmailMessageMetrics(message(['SENT', 'INBOX'], headers), mailbox);
  expect(record).toHaveBeenCalledWith('original@example.test', mailbox, new Date(Number(timestamp)), 'delivery');
});

it('matches a human reply by its original Message-ID and sender address', async () => {
  record.mockResolvedValueOnce(true);
  await recordGmailMessageMetrics(message(['INBOX'], {
    'In-Reply-To': '<original@example.test>',
    References: '<earlier@example.test>',
    From: 'Test Lead <lead@example.test>',
  }), mailbox);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith('original@example.test', 'lead@example.test', new Date(Number(timestamp)), 'reply');
});

it('ignores an automatic reply rather than counting it as human engagement', async () => {
  await recordGmailMessageMetrics(message(['INBOX'], {
    'In-Reply-To': '<original@example.test>',
    'Auto-Submitted': 'auto-replied',
    From: 'lead@example.test',
  }), mailbox);
  expect(record).not.toHaveBeenCalled();
});
