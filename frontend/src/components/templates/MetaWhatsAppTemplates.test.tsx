import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

it('submits a media sample and the selected call-to-action and quick-reply buttons', async () => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockResolvedValue({ data: { data: [] } });
  vi.mocked(apiClient.post).mockResolvedValue({});
  renderWithProviders(<MetaWhatsAppTemplates />);

  await screen.findByText('No templates in this Meta account.');
  fireEvent.click(screen.getByRole('button', { name: 'New Meta template' }));
  fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'school_video' } });
  fireEvent.change(screen.getByLabelText('Header format'), { target: { value: 'VIDEO' } });
  const sample = new File(['video'], 'sample.mp4', { type: 'video/mp4' });
  await userEvent.upload(screen.getByLabelText(/Sample video for Meta review/), sample);
  fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Watch our video.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add button' }));
  fireEvent.change(screen.getByLabelText('Button label'), { target: { value: 'View website' } });
  fireEvent.change(screen.getByLabelText('Website URL'), { target: { value: 'https://example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add button' }));
  fireEvent.change(screen.getAllByLabelText('Button type')[1], { target: { value: 'QUICK_REPLY' } });
  fireEvent.change(screen.getAllByLabelText('Button label')[1], { target: { value: 'More info' } });
  const formElement = screen.getByRole('button', { name: 'Submit to Meta' }).closest('form')!;
  fireEvent.submit(formElement);

  await waitFor(() => {
    expect(screen.queryAllByRole('alert').map((alert) => alert.textContent)).toEqual([]);
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });
  const [url, form] = vi.mocked(apiClient.post).mock.calls[0];
  expect(url).toBe('/templates/meta-whatsapp');
  expect((form as FormData).get('file')).toEqual(sample);
  expect(JSON.parse(String((form as FormData).get('template')))).toMatchObject({
    headerFormat: 'VIDEO',
    buttons: [
      { type: 'URL', text: 'View website', url: 'https://example.com' },
      { type: 'QUICK_REPLY', text: 'More info' },
    ],
  });
});

it('inserts lead variables and requires a Meta sample for each before resubmitting', async () => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockResolvedValue({ data: { data: [{
    id: '12345',
    name: 'greetings',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    editable: true,
    body: 'We are reaching out to [your institution] with some ideas.',
    header: '',
    footer: '',
  }] } });
  vi.mocked(apiClient.put).mockResolvedValue({});
  renderWithProviders(<MetaWhatsAppTemplates />);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit greetings' }));
  await userEvent.click(screen.getByRole('button', { name: /use lead’s business name/i }));
  expect(screen.getByLabelText('Message body')).toHaveValue('We are reaching out to {{business_name}} with some ideas.');
  const body = screen.getByLabelText('Message body') as HTMLTextAreaElement;
  const draft = 'Hello {{first_name}}, is {{contact_name}} at {{business_name}} in  still using {{email}}?';
  fireEvent.change(body, { target: { value: draft } });
  const locationOffset = draft.indexOf(' still');
  body.setSelectionRange(locationOffset, locationOffset);
  await userEvent.click(screen.getByRole('button', { name: 'Insert Location' }));
  const expectedBody = 'Hello {{first_name}}, is {{contact_name}} at {{business_name}} in {{location}} still using {{email}}?';
  expect(body).toHaveValue(expectedBody);
  await userEvent.click(screen.getByRole('button', { name: 'Submit to Meta' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Enter a sample value for each variable for Meta review.');
  expect(apiClient.put).not.toHaveBeenCalled();
  for (const [label, value] of Object.entries({
    'First Name': 'Alex', 'Contact Name': 'Alex Rao', 'Business Name': 'Green Valley School',
    Location: 'Bangalore', Email: 'office@example.com',
  })) fireEvent.change(screen.getByLabelText(`Sample ${label}`), { target: { value } });
  expect(screen.getByLabelText('Sample message preview')).toHaveTextContent('Hello Alex, is Alex Rao at Green Valley School in Bangalore still using office@example.com?');
  await userEvent.click(screen.getByRole('button', { name: 'Submit to Meta' }));
  await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/templates/meta-whatsapp/12345', {
    body: expectedBody,
    variableExamples: {
      first_name: 'Alex', contact_name: 'Alex Rao', business_name: 'Green Valley School',
      location: 'Bangalore', email: 'office@example.com',
    },
    header: '',
    footer: '',
  }));
});
