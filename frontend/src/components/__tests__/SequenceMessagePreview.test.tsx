import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/lib/test-utils';
import { apiClient } from '@/api/client';
import { SequenceStepEditor } from '../SequenceStepEditor';
import { SequenceMessagePreview } from '../SequenceMessagePreview';
import type { Sequence } from '@/api/outreach';
import type { Template } from '@/types';

const mockSequence: Sequence = {
  id: 'seq-cold',
  name: 'Cold Email',
  description: 'Three touches',
  steps: [
    {
      stepNumber: 1,
      channel: 'email',
      delayHours: 0,
      templateId: 'tpl-1',
    },
    {
      stepNumber: 2,
      channel: 'email',
      delayHours: 72,
      templateId: 'tpl-2',
    },
  ],
  is_active: true,
  created_by: 'user-1',
  deleted_at: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

const mockTemplates: Template[] = [
  {
    id: 'tpl-1',
    name: 'Cold Email · Step 1 — Intro',
    channel: 'email',
    subject: 'Quick question about {{company}}',
    body: 'Hi {{first_name}},\n\nSaw your company {{company}} and wanted to reach out.',
    variables: ['company', 'first_name'],
    attachments: [],
    approval_status: 'approved',
    approved_by: 'user-1',
    approved_at: new Date().toISOString(),
    rejection_reason: null,
    created_by: 'user-1',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: 'tpl-2',
    name: 'Cold Email · Step 2 — Proof',
    channel: 'email',
    subject: 'Case study for {{company}}',
    body: 'Hi {{first_name}},\n\nHere is how we helped a client like {{company}}.',
    variables: ['company', 'first_name'],
    attachments: [],
    approval_status: 'approved',
    approved_by: 'user-1',
    approved_at: new Date().toISOString(),
    rejection_reason: null,
    created_by: 'user-1',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
];

const templateById = new Map(mockTemplates.map((t) => [t.id, t]));

describe('SequenceMessagePreview', () => {
  it('renders all steps with subject, body, and variable highlights', () => {
    renderWithProviders(
      <SequenceMessagePreview
        sequence={mockSequence}
        templateById={templateById}
        initiallyOpen={true}
      />,
    );

    expect(screen.getByText(/Message Content Preview/i)).toBeInTheDocument();
    expect(screen.getByText('2 touches')).toBeInTheDocument();

    // Step 1
    expect(screen.getByText('Step 1')).toBeInTheDocument();
    expect(screen.getByText('Cold Email · Step 1 — Intro')).toBeInTheDocument();
    expect(screen.getByText(/Quick question about/i)).toBeInTheDocument();

    // Step 2
    expect(screen.getByText('Step 2')).toBeInTheDocument();
    expect(screen.getByText('Cold Email · Step 2 — Proof')).toBeInTheDocument();
    expect(screen.getByText(/Case study for/i)).toBeInTheDocument();

    // Variables rendered in styled badges
    const companyTags = screen.getAllByText('{{company}}');
    expect(companyTags.length).toBeGreaterThanOrEqual(2);
    const firstNameTags = screen.getAllByText('{{first_name}}');
    expect(firstNameTags.length).toBeGreaterThanOrEqual(2);
  });

  it('shows the greetings image and an example institution in campaign preview', () => {
    const greetings: Template = {
      ...mockTemplates[0],
      name: 'Meta · greetings (en_US)',
      channel: 'whatsapp',
      body: "We're reaching out to connect with {{business_name}} and explore opportunities to strengthen its digital presence.",
      subject: null,
      meta_whatsapp: { name: 'greetings', language: 'en_US', headerImageFileId: 'logo' },
      attachments: [{
        id: 'attachment',
        libraryFileId: 'logo',
        filename: 'swaragh-logo.png',
        url: 'https://example.com/swaragh-logo.png',
        sizeBytes: 144742,
        mimeType: 'image/png',
      }],
    };
    renderWithProviders(
      <SequenceMessagePreview
        sequence={{ ...mockSequence, steps: [{ ...mockSequence.steps[0], channel: 'whatsapp' }] }}
        templateById={new Map([[greetings.id, greetings]])}
      />,
    );
    expect(screen.getByText('Meta · greetings (en_US)')).toBeInTheDocument();
    expect(screen.getByText(/connect with Green Valley School/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'WhatsApp header preview' })).toHaveAttribute(
      'src', 'https://example.com/swaragh-logo.png',
    );
  });

  it('renders legacy HTML email bodies in an isolated preview', () => {
    const html = '<table><tr><td>Hello {{first_name}}</td></tr></table><script>alert(1)</script>';
    const templates = new Map(templateById);
    templates.set('tpl-1', { ...mockTemplates[0], body: html });
    renderWithProviders(<SequenceMessagePreview sequence={mockSequence} templateById={templates} />);
    const frame = screen.getByTitle(`Email preview: ${mockTemplates[0].name}`);
    expect(frame).toHaveAttribute('srcdoc', html);
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(screen.queryByText(html)).not.toBeInTheDocument();
  });

  it('keeps plain text angle-bracket placeholders visible', () => {
    const templates = new Map(templateById);
    templates.set('tpl-1', { ...mockTemplates[0], body: 'Hello <name>, contact <email> if interested.' });
    renderWithProviders(<SequenceMessagePreview sequence={mockSequence} templateById={templates} />);
    expect(screen.getByText('Hello <name>, contact <email> if interested.')).toBeInTheDocument();
    expect(screen.queryByTitle(`Email preview: ${mockTemplates[0].name}`)).not.toBeInTheDocument();
  });

  it('previews the saved HTML for visual and HTML editor templates', () => {
    const templates = new Map(templateById);
    templates.set('tpl-1', { ...mockTemplates[0], editor_mode: 'visual', body: 'Text fallback', html_body: '<h1>Designed email</h1>' });
    templates.set('tpl-2', { ...mockTemplates[1], editor_mode: 'html', body: 'Text fallback', html_body: '<p>Custom email</p>' });
    renderWithProviders(<SequenceMessagePreview sequence={mockSequence} templateById={templates} />);
    expect(screen.getByTitle(`Email preview: ${mockTemplates[0].name}`)).toHaveAttribute('srcdoc', '<h1>Designed email</h1>');
    expect(screen.getByTitle(`Email preview: ${mockTemplates[1].name}`)).toHaveAttribute('srcdoc', '<p>Custom email</p>');
  });

  it('keeps HTML-looking non-email messages as text', () => {
    const sequence = { ...mockSequence, steps: [{ ...mockSequence.steps[0], channel: 'sms' as const }] };
    const templates = new Map(templateById);
    templates.set('tpl-1', { ...mockTemplates[0], channel: 'sms', body: '<strong>Hello</strong>' });
    renderWithProviders(<SequenceMessagePreview sequence={sequence} templateById={templates} />);
    expect(screen.getByText('<strong>Hello</strong>')).toBeInTheDocument();
    expect(screen.queryByTitle(`Email preview: ${mockTemplates[0].name}`)).not.toBeInTheDocument();
  });

  it('shows the portfolio filename and an edit link for the selected email', () => {
    const templates = new Map(templateById);
    templates.set('tpl-1', {
      ...mockTemplates[0],
      attachments: [{
        id: 'attachment-1', filename: 'school-portfolio.pdf', mimeType: 'application/pdf',
        sizeBytes: 2048, url: '/uploads/school-portfolio.pdf',
      }],
    });
    renderWithProviders(<SequenceMessagePreview sequence={mockSequence} templateById={templates} />);
    expect(screen.getByText('school-portfolio.pdf')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /add portfolio or images/i })[0]).toHaveAttribute(
      'href', '/templates/tpl-1/edit',
    );
    expect(screen.getByText('No files attached.')).toBeInTheDocument();
  });

  it('previews the portfolio as a safe clickable button without showing its HTML', () => {
    const templates = new Map(templateById);
    templates.set('tpl-1', { ...mockTemplates[0], body: 'Hello school\n<a data-crm-portfolio="true" href="https://files.example.com/p.pdf">View portfolio</a>' });
    renderWithProviders(<SequenceMessagePreview sequence={mockSequence} templateById={templates} />);
    expect(screen.getByRole('link', { name: 'View portfolio' })).toHaveAttribute('href', 'https://files.example.com/p.pdf');
    expect(screen.getByText('Hello school')).toBeInTheDocument();
    expect(screen.queryByText(/data-crm-portfolio/)).not.toBeInTheDocument();
  });

  it('does not make an unsafe portfolio URL clickable', () => {
    const templates = new Map(templateById);
    templates.set('tpl-1', { ...mockTemplates[0], body: '<a data-crm-portfolio="true" href="javascript:alert(1)">View portfolio</a>' });
    renderWithProviders(<SequenceMessagePreview sequence={mockSequence} templateById={templates} />);
    expect(screen.queryByRole('link', { name: 'View portfolio' })).not.toBeInTheDocument();
  });

  it('can toggle hide/view message content', () => {
    renderWithProviders(
      <SequenceMessagePreview
        sequence={mockSequence}
        templateById={templateById}
        initiallyOpen={true}
      />,
    );

    expect(screen.getByText('Cold Email · Step 1 — Intro')).toBeInTheDocument();

    // Click Hide
    const toggleBtn = screen.getByRole('button', { name: /Hide message content/i });
    fireEvent.click(toggleBtn);

    expect(screen.queryByText('Cold Email · Step 1 — Intro')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /View message content/i })).toBeInTheDocument();

    // Click View again
    fireEvent.click(screen.getByRole('button', { name: /View message content/i }));
    expect(screen.getByText('Cold Email · Step 1 — Intro')).toBeInTheDocument();
  });

  it('shows missing template alert when templateId does not exist', () => {
    const emptyMap = new Map<string, Template>();
    renderWithProviders(
      <SequenceMessagePreview
        sequence={mockSequence}
        templateById={emptyMap}
        initiallyOpen={true}
      />,
    );

    const alerts = screen.getAllByText(/No template attached or template was not found/i);
    expect(alerts.length).toBe(2);
  });

  it('renders nothing when sequence has no steps', () => {
    const emptySequence: Sequence = {
      ...mockSequence,
      steps: [],
    };
    renderWithProviders(
      <SequenceMessagePreview
        sequence={emptySequence}
        templateById={templateById}
      />,
    );
    expect(screen.queryByText(/Message Content Preview/i)).not.toBeInTheDocument();
  });
});

it('links greetings to the WhatsApp sequence step with the image selected in the picker', async () => {
  const fileId = 'aabaed19-195f-4542-aeb5-98f962c7f3a2';
  const get = vi.spyOn(apiClient, 'get').mockImplementation(async (url) => ({
    data: {
      data: url === '/outreach/whatsapp/templates' ? [{
        name: 'greetings',
        language: 'en_US',
        body: "We're reaching out to connect with {{business_name}} and explore opportunities to strengthen its digital presence.",
        bodyVariables: ['business_name'],
        requiresHeaderImage: true,
      }] : url === '/files' ? [{
        id: fileId,
        filename: 'swaragh-logo.png',
        url: 'https://example.com/swaragh-logo.png',
        size_bytes: 144742,
        mime_type: 'image/png',
      }] : [],
    },
  }));
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { data: { id: 'linked-greetings' } } });
  try {
    const onChange = vi.fn();
    renderWithProviders(
      <SequenceStepEditor
        steps={[{ stepNumber: 1, delayHours: 0, channel: 'whatsapp', templateId: null }]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose approved Meta template' }));
    fireEvent.change(await screen.findByLabelText('Approved Meta template'), {
      target: { value: 'greetings:en_US' },
    });
    const useTemplate = screen.getByRole('button', { name: 'Use Meta template' });
    expect(useTemplate).toBeDisabled();
    expect(screen.getByText(/connect with Green Valley School/)).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Header image from Files'), { target: { value: fileId } });
    expect(screen.getByRole('img', { name: 'WhatsApp header preview' })).toBeInTheDocument();
    fireEvent.click(useTemplate);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([
      { stepNumber: 1, delayHours: 0, channel: 'whatsapp', templateId: 'linked-greetings' },
    ]));
    expect(post).toHaveBeenCalledWith('/templates/meta-whatsapp/link', {
      name: 'greetings', language: 'en_US', headerImageFileId: fileId,
    });
  } finally {
    get.mockRestore();
    post.mockRestore();
  }
});


it('locks step edits and Meta selection while the local message is saving', async () => {
  const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { data: [] } });
  let finishSave!: () => void;
  const post = vi.spyOn(apiClient, 'post').mockImplementation(() => new Promise((resolve) => {
    finishSave = () => resolve({ data: { data: { id: 'saved-local' } } });
  }));
  const steps = [
    { stepNumber: 1, delayHours: 0, channel: 'whatsapp' as const, templateId: null },
    { stepNumber: 2, delayHours: 24, channel: 'email' as const, templateId: 'follow-up' },
  ];

  try {
    const onChange = vi.fn();
    renderWithProviders(<SequenceStepEditor steps={steps} onChange={onChange} />);
    const newMessageButtons = screen.getAllByRole('button', { name: 'Write a new message' });
    expect(newMessageButtons).toHaveLength(1);
    fireEvent.click(newMessageButtons[0]);
    fireEvent.change(screen.getByPlaceholderText('Email — step message'), {
      target: { value: 'Local message' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Hi \{\{first_name\}\}/), {
      target: { value: 'Hello' },
    });
    fireEvent.change(screen.getByPlaceholderText('Quick question about {{company}}'), {
      target: { value: 'Hello from the team' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save & use' }));

    await screen.findByRole('button', { name: 'Saving…' });
    expect(screen.getByRole('button', { name: 'Choose approved Meta template' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add Step' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Remove step' })[1]).toBeDisabled();
    finishSave();

    await waitFor(() => expect(onChange).toHaveBeenCalledWith([
      steps[0],
      { ...steps[1], templateId: 'saved-local' },
    ]));
  } finally {
    get.mockRestore();
    post.mockRestore();
  }
});
