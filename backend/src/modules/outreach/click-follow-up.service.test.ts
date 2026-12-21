import { createClickFollowUp, dispatchClickFollowUps } from './click-follow-up.service';
import * as repository from './click-follow-up.repository';
import { sendEligibleFollowUp, validateFollowUp } from './open-follow-up.service';

jest.mock('./click-follow-up.repository');
jest.mock('./open-follow-up.service');

const delivery = {
  rule_id: 'rule',
  campaign_id: 'campaign',
  lead_id: 'lead',
  template_id: 'template',
  created_by: 'actor',
  channel: 'email' as const,
};

beforeEach(() => jest.resetAllMocks());

it('rejects a link that does not belong to the selected campaign', async () => {
  jest.mocked(repository.findCampaignFollowUpLink).mockResolvedValue(null);

  await expect(
    createClickFollowUp(
      'campaign',
      'other-link',
      {
        channel: 'email',
        templateId: 'template',
        includePast: true,
        delayHours: 2,
      },
      'actor',
    ),
  ).rejects.toThrow('Tracked campaign link not found');

  expect(validateFollowUp).toHaveBeenCalled();
  expect(repository.saveClickFollowUp).not.toHaveBeenCalled();
  expect(sendEligibleFollowUp).not.toHaveBeenCalled();
});

it('dispatches only claimed recipients and records the outcome', async () => {
  jest
    .mocked(repository.claimClickFollowUp)
    .mockResolvedValueOnce(delivery)
    .mockResolvedValue(undefined);
  jest.mocked(sendEligibleFollowUp).mockResolvedValue(true);

  await dispatchClickFollowUps();

  expect(sendEligibleFollowUp).toHaveBeenCalledTimes(1);
  expect(repository.finishClickFollowUp).toHaveBeenCalledWith(delivery, 'sent');
});
