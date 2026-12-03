import React, { useEffect, useMemo, useState } from 'react';
import { Button } from './button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { useTemplates } from '@/api/templates';
import { useFiles } from '@/api/files';
import { useMetaWhatsAppTemplates, useQuickSend } from '@/api/outreach';
import type { MetaWhatsAppTemplate, QuickSendInput } from '@/api/outreach';
import { getApiErrorMessage } from '@/lib/apiError';
import { metaLeadVariables, previewMetaBody } from '@/lib/metaTemplateVariables';
import type { Lead, MessageChannel, Template } from '@/types';
import { Mail, MessageSquare, Smartphone, Search, X, ArrowLeft } from 'lucide-react';

interface Props {
  lead: Lead;
  onClose: () => void;
}

const channelOptions: Array<{
  channel: MessageChannel;
  label: string;
  icon: React.ReactNode;
  destination: (lead: Lead) => string;
}> = [
  { channel: 'whatsapp', label: 'WhatsApp', icon: <MessageSquare className="h-4 w-4" />, destination: (l) => (l.phone ?? '').trim() },
  { channel: 'sms', label: 'SMS', icon: <Smartphone className="h-4 w-4" />, destination: (l) => (l.phone ?? '').trim() },
  { channel: 'email', label: 'Email', icon: <Mail className="h-4 w-4" />, destination: (l) => (l.email ?? '').trim() },
];

function interpolateTemplate(templateText: string, lead: Lead): string {
  let body = templateText;
  const firstName = lead.contact_name?.trim().split(' ')[0] || lead.contact_name || '';
  const safeReplacements: Record<string, string | number | null | undefined> = {
    business_name: lead.business_name,
    company_name: lead.business_name,
    industry: lead.industry,
    location: lead.location,
    country: lead.country ?? '',
    rating: lead.google_rating ?? '',
    source_platform: lead.source_platform,
    classification: lead.classification ?? '',
    contact_name: lead.contact_name,
    client_name: lead.contact_name,
    first_name: firstName,
    phone: lead.phone,
    email: lead.email,
  };
  for (const [key, value] of Object.entries(safeReplacements)) {
    const doubleBraceRegex = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'g');
    const singleBraceRegex = new RegExp(`\\{${key}\\}`, 'g');
    body = body.replace(doubleBraceRegex, String(value ?? '')).replace(singleBraceRegex, String(value ?? ''));
  }
  return body;
}

export function QuickResponseModal({ lead, onClose }: Props) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const availableChannels = useMemo(
    () => channelOptions.filter((opt) => !!opt.destination(lead)),
    [lead],
  );

  const [channel, setChannel] = useState<MessageChannel | null>(availableChannels[0]?.channel ?? null);
  const [search, setSearch] = useState('');
  const [skipReview, setSkipReview] = useState(false);
  const [reviewTemplate, setReviewTemplate] = useState<Template | null>(null);
  const [composeMode, setComposeMode] = useState<'template' | 'custom' | 'meta'>('template');
  const [customSubject, setCustomSubject] = useState('');
  const [customBody, setCustomBody] = useState('');

  const { data: templatesData, isLoading: templatesLoading } = useTemplates({
    channel: channel ?? undefined,
    approval_status: 'approved',
  });
  const templates = (templatesData?.items ?? []).filter((t) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return t.name.toLowerCase().includes(q) || t.body.toLowerCase().includes(q);
  });

  const quickSend = useQuickSend();
  const { showToast } = useToast();

  const handleChannelChange = (next: MessageChannel) => {
    setChannel(next);
    setReviewTemplate(null);
    if (composeMode === 'meta' && next !== 'whatsapp') setComposeMode('template');
  };

  const doSend = async (input: Omit<QuickSendInput, 'leadId' | 'channel'>) => {
    if (!channel) return;
    try {
      await quickSend.mutateAsync({ leadId: lead.id, channel, ...input });
      showToast('Message sent.');
      onClose();
    } catch (err) {
      showToast(getApiErrorMessage(err, 'Failed to send message.'), 'error');
    }
  };

  const handleSelect = (template: Template) => {
    if (skipReview) {
      void doSend({ templateId: template.id });
    } else {
      setReviewTemplate(template);
    }
  };

  const handleCustomSend = () => {
    if (!channel) return;
    const body = interpolateTemplate(customBody.trim(), lead);
    const subject = channel === 'email' ? interpolateTemplate(customSubject.trim(), lead) : undefined;
    if (!body.trim()) {
      showToast('Enter a message before sending.', 'error');
      return;
    }
    if (channel === 'email' && !subject?.trim()) {
      showToast('Enter an email subject before sending.', 'error');
      return;
    }
    void doSend({ body, ...(subject ? { subject } : {}) });
  };

  const activeChannel = channelOptions.find((o) => o.channel === channel);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-response-title"
        className="flex h-[min(720px,90dvh)] w-full max-w-3xl flex-col rounded-lg bg-white shadow-xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Send Quick Response to</p>
            <h2 id="quick-response-title" className="text-lg font-bold text-slate-900">
              {lead.business_name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {availableChannels.length === 0 ? (
          <div className="px-6 py-8">
            <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-700">
              This lead has no phone number or email address on file.
            </p>
          </div>
        ) : reviewTemplate ? (
          <ReviewStep
            template={reviewTemplate}
            lead={lead}
            channelLabel={activeChannel?.label ?? ''}
            destination={activeChannel ? activeChannel.destination(lead) : ''}
            isSending={quickSend.isPending}
            onBack={() => setReviewTemplate(null)}
            onSend={() => doSend({ templateId: reviewTemplate.id })}
          />
        ) : (
          <div className="flex flex-1 overflow-hidden">
            {/* Left: channel picker */}
            <div className="w-56 shrink-0 border-r border-slate-100 p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Sending via</p>
              <div className="space-y-1">
                {channelOptions.map((opt) => {
                  const dest = opt.destination(lead);
                  const isAvail = !!dest;
                  const isSelected = channel === opt.channel;
                  return (
                    <button
                      key={opt.channel}
                      type="button"
                      disabled={!isAvail}
                      onClick={() => handleChannelChange(opt.channel)}
                      className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm transition-colors ${
                        isSelected
                          ? 'bg-slate-900 font-medium text-white'
                          : isAvail
                          ? 'text-slate-700 hover:bg-slate-100'
                          : 'cursor-not-allowed text-slate-300'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {opt.icon}
                        {opt.label}
                      </span>
                      {!isAvail && <span className="text-[10px] uppercase">N/A</span>}
                    </button>
                  );
                })}
              </div>

              <div className="mt-6 border-t border-slate-100 pt-4">
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={skipReview}
                    onChange={(e) => setSkipReview(e.target.checked)}
                    disabled={composeMode !== 'template'}
                    className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  Skip template review step
                </label>
              </div>
            </div>

            {/* Right: template selector or custom composer */}
            <div className="flex flex-1 flex-col overflow-hidden p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex rounded-md border border-slate-200 p-0.5" role="tablist" aria-label="Message type">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={composeMode === 'template'}
                    onClick={() => {
                      setComposeMode('template');
                      setReviewTemplate(null);
                    }}
                    className={`rounded px-2.5 py-1 text-xs font-medium ${
                      composeMode === 'template' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Approved templates
                  </button>
                  {channel === 'whatsapp' && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={composeMode === 'meta'}
                      onClick={() => {
                        setComposeMode('meta');
                        setReviewTemplate(null);
                      }}
                      className={`rounded px-2.5 py-1 text-xs font-medium ${
                        composeMode === 'meta' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Meta templates
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={composeMode === 'custom'}
                    onClick={() => {
                      setComposeMode('custom');
                      setReviewTemplate(null);
                    }}
                    className={`rounded px-2.5 py-1 text-xs font-medium ${
                      composeMode === 'custom' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Custom message
                  </button>
                </div>
                {composeMode === 'template' && (
                  <div className="relative w-48">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search templates..."
                      aria-label="Search approved templates"
                      className="w-full rounded-md border border-slate-200 py-1.5 pl-9 pr-3 text-sm focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
                    />
                  </div>
                )}
              </div>

              {composeMode === 'meta' ? (
                <MetaWhatsAppComposer
                  destination={activeChannel?.destination(lead) ?? ''}
                  lead={lead}
                  sending={quickSend.isPending}
                  onSend={({ name, language }, headerImageFileId) =>
                    void doSend({
                      metaTemplate: { name, language, recipientHasOptedIn: true, ...(headerImageFileId && { headerImageFileId }) },
                    })
                  }
                />
              ) : composeMode === 'custom' ? (
                <CustomMessageComposer
                  channel={channel}
                  destination={activeChannel ? activeChannel.destination(lead) : ''}
                  subject={customSubject}
                  body={customBody}
                  isSending={quickSend.isPending}
                  onSubjectChange={setCustomSubject}
                  onBodyChange={setCustomBody}
                  onBackToTemplates={() => setComposeMode('template')}
                  onSend={handleCustomSend}
                />
              ) : (
                <div className="flex-1 overflow-y-auto">
                  {templatesLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-16 w-full" />
                      <Skeleton className="h-16 w-full" />
                    </div>
                  ) : templates.length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-200 p-4">
                      <p className="text-sm text-slate-400">
                        No approved {channel} templates match. You can write a custom message instead.
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mt-3"
                        onClick={() => setComposeMode('custom')}
                      >
                        Write custom message
                      </Button>
                    </div>
                  ) : (
                    <ul className="space-y-2">
                      {templates.map((t) => (
                        <li
                          key={t.id}
                          className="flex items-start justify-between gap-3 rounded-md border border-slate-200 p-3 hover:border-slate-300"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-800">{t.name}</p>
                            <p className="line-clamp-2 text-xs text-slate-500">{t.body}</p>
                          </div>
                          <Button size="sm" onClick={() => handleSelect(t)} className="shrink-0">
                            Select
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MetaWhatsAppComposer({ destination, lead, sending, onSend }: {
  destination: string;
  lead: Lead;
  sending: boolean;
  onSend: (template: MetaWhatsAppTemplate, headerImageFileId?: string) => void;
}) {
  const { data, isLoading, error, refetch } = useMetaWhatsAppTemplates(true);
  const [selection, setSelection] = useState('');
  const [consented, setConsented] = useState(false);
  const [headerImageFileId, setHeaderImageFileId] = useState('');
  const selected = data?.find(({ name, language }) => `${name}:${language}` === selection);
  const normalize = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim() ?? '';
  const values = {
    business_name: normalize(lead.business_name),
    email: normalize(lead.email),
    first_name: normalize(lead.contact_name?.trim().split(/\s+/)[0]),
    contact_name: normalize(lead.contact_name),
    location: normalize(lead.location),
  };
  const missing = (selected?.bodyVariables ?? []).filter((name) => !values[name]);

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto text-sm">
      <p className="text-slate-600">Sending via WhatsApp to <strong>{destination}</strong></p>
      {isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : error ? (
        <div role="alert" className="space-y-2">
          <p>{getApiErrorMessage(error, 'Unable to load approved Meta templates.')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Retry</Button>
        </div>
      ) : !data?.length ? (
        <p>No supported approved Meta templates are available.</p>
      ) : (
        <>
          <label className="space-y-1">
            <span className="font-medium">Approved Meta template</span>
            <select
              className="block w-full rounded-md border border-slate-300 bg-white p-2"
              value={selection}
              disabled={sending}
              onChange={(event) => {
                setSelection(event.target.value);
                setHeaderImageFileId('');
                setConsented(false);
              }}
            >
              <option value="">Select a template</option>
              {data.map(({ name, language }) => (
                <option key={`${name}:${language}`} value={`${name}:${language}`}>
                  {name} ({language})
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <>
              <p className="whitespace-pre-wrap rounded-md bg-slate-50 p-3">
                {previewMetaBody(selected.body, values)}
              </p>
              {missing.length > 0 && (
                <p role="alert">Complete these lead fields before sending: {missing.map((name) => metaLeadVariables[name].label).join(', ')}.</p>
              )}
              {selected.requiresHeaderImage && (
                <MetaHeaderImageField
                  value={headerImageFileId}
                  disabled={sending}
                  onChange={setHeaderImageFileId}
                />
              )}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={consented}
                  disabled={sending}
                  onChange={(event) => setConsented(event.target.checked)}
                />
                The recipient opted in to WhatsApp messages from us.
              </label>
              <div>
                <Button
                  type="button"
                  disabled={!consented || sending || missing.length > 0 || (selected.requiresHeaderImage && !headerImageFileId)}
                  onClick={() => onSend(selected, headerImageFileId || undefined)}
                >
                  {sending ? 'Sending…' : 'Send Meta template'}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function MetaHeaderImageField({ value, disabled, onChange }: {
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const { data, isLoading, error, refetch } = useFiles();
  const images = data?.filter((file) =>
    ['image/jpeg', 'image/png'].includes(file.mime_type) &&
    file.size_bytes <= 5 * 1024 * 1024 &&
    file.url.startsWith('https://'),
  );

  if (isLoading) return <p>Loading images…</p>;
  if (error) return (
    <div role="alert">
      <p>Could not load images from Files.</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Retry</Button>
    </div>
  );
  if (!images?.length) return <p>Add a JPEG or PNG up to 5 MB in Content → Files, then reopen Quick Response.</p>;

  return (
    <label className="space-y-1">
      <span className="font-medium">Header image from Files</span>
      <select
        className="block w-full rounded-md border border-slate-300 bg-white p-2"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Select an image</option>
        {images.map(({ id, filename }) => <option key={id} value={id}>{filename}</option>)}
      </select>
    </label>
  );
}

function CustomMessageComposer({
  channel,
  destination,
  subject,
  body,
  isSending,
  onSubjectChange,
  onBodyChange,
  onBackToTemplates,
  onSend,
}: {
  channel: MessageChannel | null;
  destination: string;
  subject: string;
  body: string;
  isSending: boolean;
  onSubjectChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  onBackToTemplates: () => void;
  onSend: () => void;
}) {
  const hasRequiredFields = body.trim().length > 0 && (channel !== 'email' || subject.trim().length > 0);

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="mb-3 text-sm text-slate-500">
        Sending via <span className="font-medium text-slate-700">{channel}</span> to{' '}
        <span className="font-medium text-slate-700">{destination}</span>
      </div>
      <div className="flex-1 overflow-y-auto">
        {channel === 'email' && (
          <label className="mb-4 block text-sm font-medium text-slate-700">
            Subject
            <input
              type="text"
              value={subject}
              maxLength={500}
              onChange={(e) => onSubjectChange(e.target.value)}
              placeholder="Enter an email subject"
              className="mt-1.5 w-full rounded-md border border-slate-200 px-3 py-2 font-normal focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
            />
          </label>
        )}
        <label className="block text-sm font-medium text-slate-700">
          Message
          <textarea
            value={body}
            maxLength={10_000}
            onChange={(e) => onBodyChange(e.target.value)}
            placeholder="Write a message to this lead..."
            rows={9}
            className="mt-1.5 w-full resize-none rounded-md border border-slate-200 px-3 py-2 font-normal focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
          />
        </label>
        <div className="mt-1 flex justify-between gap-3 text-xs text-slate-400">
          <span>Use {'{{first_name}}'} or {'{{business_name}}'} for lead details.</span>
          <span>{body.length}/10,000</span>
        </div>
      </div>
      <div className="flex justify-between gap-3 border-t border-slate-100 pt-4">
        <Button type="button" variant="outline" onClick={onBackToTemplates} disabled={isSending}>
          Use approved template
        </Button>
        <Button type="button" onClick={onSend} disabled={!hasRequiredFields || isSending}>
          {isSending ? 'Sending…' : 'Send custom message'}
        </Button>
      </div>
    </div>
  );
}

function ReviewStep({
  template,
  lead,
  channelLabel,
  destination,
  isSending,
  onBack,
  onSend,
}: {
  template: Template;
  lead: Lead;
  channelLabel: string;
  destination: string;
  isSending: boolean;
  onBack: () => void;
  onSend: () => void;
}) {
  const renderedSubject = template.subject ? interpolateTemplate(template.subject, lead) : null;
  const renderedBody = useMemo(() => interpolateTemplate(template.body, lead), [template.body, lead]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto p-6">
        <p className="mb-3 text-sm text-slate-500">
          Sending via <span className="font-medium text-slate-700">{channelLabel}</span> to{' '}
          <span className="font-medium text-slate-700">{destination}</span>
        </p>
        {renderedSubject && (
          <p className="mb-2 text-sm">
            <span className="text-slate-500">Subject: </span>
            <span className="font-medium text-slate-800">{renderedSubject}</span>
          </p>
        )}
        {template.channel === 'email' && /<[a-z][\s\S]*>/i.test(renderedBody) ? (
          <iframe
            title="Personalized email preview"
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={renderedBody}
            className="h-[440px] w-full rounded-md border border-slate-200 bg-white"
          />
        ) : (
          <div className="whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            {renderedBody}
          </div>
        )}
        {template.attachments?.length > 0 && (
          <div className="mt-3 text-sm text-slate-600">
            <p className="font-medium">Attachments</p>
            <ul>{template.attachments.map((file) => <li key={file.id}>{file.filename}</li>)}</ul>
          </div>
        )}
        <p className="mt-2 text-xs text-slate-400">
          Preview with lead details. Email clients may render differently; send-time personalization and unsubscribe links may be added.
        </p>
      </div>
      <div className="flex justify-between gap-3 border-t border-slate-100 px-6 py-4">
        <Button type="button" variant="outline" onClick={onBack} disabled={isSending}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back
        </Button>
        <Button type="button" onClick={onSend} disabled={isSending}>
          {isSending ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </div>
  );
}
