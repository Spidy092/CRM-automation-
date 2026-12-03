import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiClient } from '@/api/client';
import { renderWithProviders } from '@/lib/test-utils';
import { MetaWhatsAppTemplates } from './MetaWhatsAppTemplates';

vi.mock('@/api/client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

it('creates a template and resubmits an edited rejected template', async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: { data: [{
    id: '12345',
    name: 'follow_up',
    language: 'en_US',
    category: 'UTILITY',
    status: 'REJECTED',
    editable: true,
    body: 'Previous message',
    header: '',
    footer: '',
    review: { status: 'REJECTED', time: 1_798_666_123, reason: 'Change the wording.' },
  }] } });
  vi.mocked(apiClient.post).mockResolvedValue({});
  vi.mocked(apiClient.put).mockResolvedValue({});
  renderWithProviders(<MetaWhatsAppTemplates />);

  expect(await screen.findByText('Change the wording.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'New Meta template' }));
  fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'welcome' } });
  fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Welcome to our service.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit to Meta' }));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/templates/meta-whatsapp', {
    name: 'welcome', language: 'en_US', category: 'MARKETING',
    body: 'Welcome to our service.', header: '', footer: '',
  }));
  await screen.findByText(/Submitted to Meta/);

  fireEvent.click(screen.getByRole('button', { name: 'Edit follow_up' }));
  expect(screen.getByLabelText('Message body')).toHaveValue('Previous message');
  fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Your order is ready.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit to Meta' }));
  await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/templates/meta-whatsapp/12345', {
    body: 'Your order is ready.', header: '', footer: '',
  }));
});
