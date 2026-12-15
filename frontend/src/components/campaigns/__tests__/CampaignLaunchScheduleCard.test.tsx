import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiClient } from '@/api/client';
import { renderWithProviders } from '@/lib/test-utils';
import { CampaignLaunchScheduleCard } from '../CampaignLaunchScheduleCard';

vi.mock('@/api/client', () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));

it('converts the entered local time and shows the saved launch after reading it back', async () => {
  const entered = '2099-12-16T09:30';
  const launchAt = new Date(entered).toISOString();
  vi.mocked(apiClient.get)
    .mockResolvedValueOnce({ data: { data: null } })
    .mockResolvedValue({ data: { data: { launchAt, status: 'scheduled' } } });
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });

  renderWithProviders(<CampaignLaunchScheduleCard campaignId="campaign" canSchedule />);
  fireEvent.click(await screen.findByRole('button', { name: 'Schedule launch' }));
  fireEvent.change(screen.getByLabelText(/Launch date and time/), { target: { value: entered } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));

  expect(await screen.findByText('Scheduled')).toBeVisible();
  expect(apiClient.post).toHaveBeenCalledWith('/campaigns/campaign/launch-schedule', { launchAt });
  expect(await screen.findByRole('button', { name: 'Cancel scheduled launch' })).toBeVisible();
});
