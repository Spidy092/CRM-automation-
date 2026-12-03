import { describe, expect, it, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, screen, waitFor } from '@/lib/test-utils';
import { QuickResponseModal } from '../QuickResponseModal';
import { useTemplates } from '@/api/templates';
import { useMetaWhatsAppTemplates, useQuickSend } from '@/api/outreach';
import { useFiles } from '@/api/files';
import type { Lead } from '@/types';

vi.mock('@/api/templates', () => ({
  useTemplates: vi.fn(),
}));

vi.mock('@/api/outreach', () => ({
  useQuickSend: vi.fn(),
  useMetaWhatsAppTemplates: vi.fn(),
}));
vi.mock('@/api/files', () => ({ useFiles: vi.fn() }));

const useTemplatesMock = vi.mocked(useTemplates);
const useQuickSendMock = vi.mocked(useQuickSend);

const lead = {
  id: 'lead-1',
  business_name: 'Acme Inc',
  contact_name: 'Alex Johnson',
  phone: '+15551234567',
  email: '',
} as Lead;

describe('QuickResponseModal error handling regression', () => {
  const mutateAsync = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useTemplatesMock.mockReturnValue({
      data: { items: [], meta: { hasMore: false } },
      isLoading: false,
    } as ReturnType<typeof useTemplates>);
    useQuickSendMock.mockReturnValue({
      mutateAsync,
      isPending: false,
    } as ReturnType<typeof useQuickSend>);
  });

  it('previews a Meta template and requires opt-in before sending its name and language', async () => {
    vi.mocked(useMetaWhatsAppTemplates).mockReturnValue({
      data: [{ name: 'hello_world', language: 'en_US', body: 'Hello from Meta' }],
    } as ReturnType<typeof useMetaWhatsAppTemplates>);
    mutateAsync.mockResolvedValueOnce({});
    const user = userEvent.setup();
    renderWithProviders(<QuickResponseModal lead={lead} onClose={vi.fn()} />);

    await user.click(screen.getByRole('tab', { name: 'Meta templates' }));
    await user.selectOptions(screen.getByLabelText('Approved Meta template'), 'hello_world:en_US');
    expect(screen.getByText('Hello from Meta')).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send Meta template' });
    expect(send).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /recipient opted in/ }));
    await user.click(send);

    expect(mutateAsync).toHaveBeenCalledWith({
      leadId: 'lead-1',
      channel: 'whatsapp',
      metaTemplate: { name: 'hello_world', language: 'en_US', recipientHasOptedIn: true },
    });
  });

  it('shows the backend error body for a failed custom WhatsApp send', async () => {
    const user = userEvent.setup();
    const providerMessage = 'Quick send failed via whatsapp: Invalid OAuth access token';
    mutateAsync.mockRejectedValueOnce({ response: { data: { error: providerMessage } } });

    renderWithProviders(<QuickResponseModal lead={lead} onClose={vi.fn()} />);

    await user.click(screen.getByRole('tab', { name: 'Custom message' }));
    await user.type(screen.getByPlaceholderText('Write a message to this lead...'), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send custom message' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(providerMessage);
    });
  });

  it('requires an image selection and opt-in for the approved greetings template', async () => {
    vi.mocked(useMetaWhatsAppTemplates).mockReturnValue({
      data: [{ name: 'greetings', language: 'en_US',
        body: 'Hello {{first_name}}, is {{contact_name}} at {{business_name}} in {{location}} still using {{email}}?',
        requiresHeaderImage: true, bodyVariables: ['first_name', 'contact_name', 'business_name', 'location', 'email'] }],
    } as ReturnType<typeof useMetaWhatsAppTemplates>);
    vi.mocked(useFiles).mockReturnValue({
      data: [{ id: 'logo-id', filename: 'swaragh-logo.png', mime_type: 'image/png', size_bytes: 900, url: 'https://example.com/logo.png' }],
    } as ReturnType<typeof useFiles>);
    mutateAsync.mockResolvedValueOnce({});
    const user = userEvent.setup();
    renderWithProviders(<QuickResponseModal lead={{ ...lead, email: 'office@example.com', location: 'Bangalore' }} onClose={vi.fn()} />);
    await user.click(screen.getByRole('tab', { name: 'Meta templates' }));
    await user.selectOptions(screen.getByLabelText('Approved Meta template'), 'greetings:en_US');
    expect(screen.getByText('Hello Alex, is Alex Johnson at Acme Inc in Bangalore still using office@example.com?')).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send Meta template' });
    await user.click(screen.getByRole('checkbox', { name: /recipient opted in/ }));
    expect(send).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Header image from Files'), 'logo-id');
    await user.click(send);
    expect(mutateAsync).toHaveBeenCalledWith({
      leadId: 'lead-1',
      channel: 'whatsapp',
      metaTemplate: { name: 'greetings', language: 'en_US', recipientHasOptedIn: true, headerImageFileId: 'logo-id' },
    });
  });
});
