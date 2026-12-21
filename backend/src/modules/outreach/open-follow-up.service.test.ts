import { findLeadById } from '../leads/leads.repository';
import { sendQuickMessage } from './outreach.service';
import * as repository from './open-follow-up.repository';
import { dispatchOpenFollowUps } from './open-follow-up.service';

jest.mock('../campaigns/campaigns.repository');
jest.mock('../leads/leads.repository');
jest.mock('../templates/templates.repository');
jest.mock('./outreach.service');
jest.mock('./open-follow-up.repository');

const delivery = { campaign_id: 'campaign', lead_id: 'lead' };

beforeEach(() => {
  jest.resetAllMocks();
  jest
    .mocked(repository.claimOpenFollowUp)
    .mockResolvedValueOnce(delivery)
    .mockResolvedValue(undefined);
  jest.mocked(repository.getOpenFollowUp).mockResolvedValue({
    channel: 'sms',
    template_id: 'template',
    created_by: 'owner',
  });
  jest.mocked(repository.hasCampaignReply).mockResolvedValue(false);
});

it('skips SMS if consent is missing', async () => {
  jest.mocked(findLeadById).mockResolvedValue({
    id: 'lead',
    status: 'active',
    phone: '+15550101010',
    custom_fields: {},
  } as unknown as NonNullable<Awaited<ReturnType<typeof findLeadById>>>);

  await dispatchOpenFollowUps();

  expect(sendQuickMessage).not.toHaveBeenCalled();
  expect(repository.finishOpenFollowUp).toHaveBeenCalledWith(delivery, 'skipped');
});

it('marks an ambiguous send for review without retrying the provider', async () => {
  jest.mocked(findLeadById).mockResolvedValue({
    id: 'lead',
    status: 'active',
    phone: '+15550101010',
    custom_fields: { sms_consent: true },
  } as unknown as NonNullable<Awaited<ReturnType<typeof findLeadById>>>);
  jest.mocked(sendQuickMessage).mockRejectedValue(new Error('Provider timeout'));

  await dispatchOpenFollowUps();

  expect(sendQuickMessage).toHaveBeenCalledTimes(1);
  expect(repository.finishOpenFollowUp).toHaveBeenCalledWith(delivery, 'needs_review');
});
