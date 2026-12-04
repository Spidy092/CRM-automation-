import { useEffect, useState } from 'react';
import { useCreateTemplate, useLinkMetaWhatsAppTemplate, useMissingTemplates, useTemplates } from '@/api/templates';
import { useMetaWhatsAppTemplates, type Sequence, type SequenceStep } from '@/api/outreach';
import { MetaHeaderImageField } from '@/components/templates/MetaHeaderImageField';
import { metaLeadVariables, previewMetaBodyWithExamples } from '@/lib/metaTemplateVariables';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/Toast';
import { getApiErrorMessage } from '@/lib/apiError';
import { extractVariables } from '@/lib/templateVars';
import {
  Plus,
  Trash2,
  ChevronDown,
  ChevronUp,
  Mail,
  MessageSquare,
  Pencil,
  Phone,
  Zap,
  AlertTriangle,
} from 'lucide-react';

// ── Channel presentation (shared across sequence UIs) ──────────────────────

export const CHANNEL_ICONS: Record<string, React.ReactNode> = {
  whatsapp: <MessageSquare className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />,
  email: <Mail className="h-4 w-4 text-blue-600 dark:text-blue-400" />,
  sms: <Zap className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
  phone_call: <Phone className="h-4 w-4 text-purple-600 dark:text-purple-400" />,
};

export const CHANNEL_LABELS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  sms: 'SMS',
  phone_call: 'Phone Call (manual task)',
};

export const CHANNEL_COLORS: Record<string, string> = {
  whatsapp: 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200',
  email: 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800/60 text-blue-900 dark:text-blue-200',
  sms: 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200',
  phone_call: 'bg-purple-50 dark:bg-purple-950/60 border-purple-200 dark:border-purple-800/60 text-purple-900 dark:text-purple-200',
};

/** Every step must reference a template — the backend rejects steps without one. */
export function stepsAreComplete(steps: SequenceStep[]): boolean {
  return steps.length > 0 && steps.every((step) => Boolean(step.templateId));
}

// ── Inline template composer ────────────────────────────────────────────────

/**
 * Writes and saves a template without leaving the sequence editor. Templates created by
 * a role that could approve them land approved server-side, so the new message is
 * immediately selectable here — no trip to the Templates page.
 */
function InlineTemplateComposer({
  createTemplate,
  channel,
  onCreated,
  onCancel,
}: {
  createTemplate: ReturnType<typeof useCreateTemplate>;
  channel: SequenceStep['channel'];
  onCreated: (templateId: string) => void;
  onCancel: () => void;
}) {
  const { showToast } = useToast();
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');

  const needsSubject = channel === 'email';
  const canSave = name.trim() !== '' && body.trim() !== '' && (!needsSubject || subject.trim() !== '');

  const handleSave = async () => {
    if (!canSave) return;
    try {
      const created = await createTemplate.mutateAsync({
        name: name.trim(),
        channel,
        subject: needsSubject ? subject.trim() : null,
        body: body.trim(),
        variables: extractVariables(body),
      });
      showToast('Message saved and attached to this step.', 'success');
      onCreated(created.id);
    } catch (error) {
      showToast(getApiErrorMessage(error, 'Failed to save the message.'), 'error');
    }
  };

  return (
    <div className="mt-2 space-y-2 rounded-md border border-indigo-200 bg-white p-3">
      <div className="space-y-1">
        <Label className="text-xs text-slate-500">Name (internal)</Label>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={`${CHANNEL_LABELS[channel] ?? channel} — step message`}
          className="h-8 text-xs"
        />
      </div>

      {needsSubject && (
        <div className="space-y-1">
          <Label className="text-xs text-slate-500">Subject</Label>
          <Input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Quick question about {{company}}"
            className="h-8 text-xs"
          />
        </div>
      )}

      <div className="space-y-1">
        <Label className="text-xs text-slate-500">Message</Label>
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={5}
          placeholder={'Hi {{first_name}},\n\n...'}
          className="text-xs"
        />
        <p className="text-xs text-slate-500">
          Use <code className="rounded bg-slate-100 px-1">{'{{merge_field}}'}</code> for
          personalisation — e.g. <code className="rounded bg-slate-100 px-1">{'{{first_name}}'}</code>.
        </p>
      </div>

      <div className="flex items-center gap-2">
        <Button type="button" size="sm" onClick={handleSave} disabled={!canSave || createTemplate.isPending}>
          {createTemplate.isPending ? 'Saving…' : 'Save & use'}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function MetaTemplatePicker({ link, onCreated, onCancel }: {
  link: ReturnType<typeof useLinkMetaWhatsAppTemplate>;
  onCreated: (templateId: string) => void;
  onCancel: () => void;
}) {
  const { data, isLoading, error, refetch } = useMetaWhatsAppTemplates(true);
  const [choice, setChoice] = useState('');
  const [imageId, setImageId] = useState('');
  const selected = data?.find(({ name, language }) => `${name}:${language}` === choice);
  const save = async (): Promise<void> => {
    if (!selected) return;
    try {
      const linked = await link.mutateAsync({
        name: selected.name,
        language: selected.language,
        ...(imageId && { headerImageFileId: imageId }),
      });
      onCreated(linked.id);
    } catch {
      // The mutation error is displayed beside the save action.
    }
  };
  return (
    <div className="space-y-3 rounded-md border border-emerald-200 bg-white p-3 text-sm">
      {isLoading && <p>Loading approved Meta templates…</p>}
      {error && (
        <div role="alert">
          <p>{getApiErrorMessage(error, 'Could not load approved Meta templates.')}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>Retry</Button>
        </div>
      )}
      {data?.length === 0 && <p>No supported, approved Meta templates are available.</p>}
      {Boolean(data?.length) && (
        <label className="block space-y-1">
          <span className="font-medium">Approved Meta template</span>
          <select
            className="block w-full rounded-md border border-input bg-white p-2"
            value={choice}
            disabled={link.isPending}
            onChange={(event) => {
              setChoice(event.target.value);
              setImageId('');
              link.reset();
            }}
          >
            <option value="">Select a template</option>
            {data?.map(({ name, language }) => (
              <option key={`${name}:${language}`} value={`${name}:${language}`}>
                {name} ({language})
              </option>
            ))}
          </select>
        </label>
      )}
      {selected?.requiresHeaderImage && (
        <MetaHeaderImageField value={imageId} disabled={link.isPending} onChange={setImageId} />
      )}
      {selected && (
        <div className="rounded-md bg-slate-50 p-3">
          <p className="mb-1 text-xs font-medium">Preview with sample lead details</p>
          <p className="whitespace-pre-wrap">{previewMetaBodyWithExamples(selected.body)}</p>
          {selected.bodyVariables?.length ? (
            <p className="mt-2 text-xs text-slate-600">
              Filled at send time from {selected.bodyVariables.map((name) => metaLeadVariables[name].label).join(', ')}.
            </p>
          ) : null}
        </div>
      )}
      {link.error && <p role="alert">{getApiErrorMessage(link.error, 'Could not link the Meta template.')}</p>}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          className="select-none selection:bg-primary-foreground/25 selection:text-primary-foreground"
          disabled={!selected || (selected.requiresHeaderImage && !imageId) || link.isPending}
          onClick={() => void save()}
        >
          {link.isPending ? 'Linking…' : 'Use Meta template'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={link.isPending} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

// ── Step editor ─────────────────────────────────────────────────────────────

// Keep an empty draft editable so clearing a numeric value does not immediately
// coerce it back to zero while the user is typing a replacement.
function DelayHoursInput({
  value,
  onValueChange,
  className,
}: {
  value: number;
  onValueChange: (value: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [focused, value]);

  return (
    <Input
      type="number"
      min={0}
      step={1}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(event) => {
        const nextDraft = event.target.value;
        setDraft(nextDraft);
        if (nextDraft !== '') {
          const nextValue = Number(nextDraft);
          if (Number.isFinite(nextValue) && nextValue >= 0) onValueChange(nextValue);
        } else {
          onValueChange(0);
        }
      }}
      onBlur={() => {
        setFocused(false);
        const nextValue = draft === '' ? 0 : Number(draft);
        if (Number.isFinite(nextValue) && nextValue >= 0) {
          setDraft(String(nextValue));
          onValueChange(nextValue);
        } else {
          setDraft(String(value));
        }
      }}
      className={className}
    />
  );
}

export function SequenceStepEditor({
  steps,
  onChange,
  allowInlineMessageCreation = true,
}: {
  steps: SequenceStep[];
  onChange: (steps: SequenceStep[]) => void;
  allowInlineMessageCreation?: boolean;
}) {
  const link = useLinkMetaWhatsAppTemplate();
  const createTemplate = useCreateTemplate();
  const { data: templatesData } = useTemplates({ approval_status: 'approved', limit: 100 });
  const templateById = new Map((templatesData?.items ?? []).map((template) => [template.id, template]));
  const missing = useMissingTemplates(steps.map((step) => step.templateId), templateById);
  for (const { data } of missing) {
    if (data && data.approval_status === 'approved' && !data.archived_at) {
      templateById.set(data.id, data);
    }
  }
  const templates = [...templateById.values()];
  // Index of the step whose inline "write a new message" composer is open, if any.
  const [composingFor, setComposingFor] = useState<number | null>(null);
  const [pickingMetaFor, setPickingMetaFor] = useState<number | null>(null);

  const addStep = () => {
    const nextNumber = steps.length + 1;
    onChange([
      ...steps,
      {
        stepNumber: nextNumber,
        channel: 'email',
        delayHours: nextNumber === 1 ? 0 : 24,
        templateId: null,
      },
    ]);
  };

  const removeStep = (index: number) => {
    setPickingMetaFor(null);
    const updated = steps
      .filter((_, i) => i !== index)
      .map((s, i) => ({ ...s, stepNumber: i + 1 }));
    onChange(updated);
  };

  const moveUp = (index: number) => {
    setPickingMetaFor(null);
    if (index === 0) return;
    const updated = [...steps];
    [updated[index - 1], updated[index]] = [updated[index], updated[index - 1]];
    onChange(updated.map((s, i) => ({ ...s, stepNumber: i + 1 })));
  };

  const moveDown = (index: number) => {
    setPickingMetaFor(null);
    if (index === steps.length - 1) return;
    const updated = [...steps];
    [updated[index], updated[index + 1]] = [updated[index + 1], updated[index]];
    onChange(updated.map((s, i) => ({ ...s, stepNumber: i + 1 })));
  };

  const updateStep = (index: number, field: keyof SequenceStep, value: unknown) => {
    const updated = steps.map((s, i) => (i === index ? { ...s, [field]: value } : s));
    onChange(updated);
  };

  /**
   * Templates are channel-specific, so a step's existing template stops being valid
   * the moment its channel changes — clear it rather than leave a stale id that the
   * dropdown cannot display but the payload would still submit.
   */
  const updateChannel = (index: number, channel: SequenceStep['channel']) => {
    setPickingMetaFor(null);
    const updated = steps.map((s, i) => (i === index ? { ...s, channel, templateId: null } : s));
    onChange(updated);
    setComposingFor(null);
  };

  return (
    <fieldset className="min-w-0 space-y-3" disabled={link.isPending || createTemplate.isPending}>
      {steps.map((step, i) => {
        const isWhatsApp = step.channel === 'whatsapp';
        const selectedTemplate = step.templateId ? templateById.get(step.templateId) : undefined;
        const channelTemplates = templates.filter((template) => template.channel === step.channel);
        return (
          <div
            key={i}
            className={`rounded-lg border p-3 ${CHANNEL_COLORS[step.channel] ?? 'bg-slate-50 border-slate-200'}`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold shadow-sm">
                  {step.stepNumber}
                </span>
                {CHANNEL_ICONS[step.channel]}
                <span className="text-sm font-medium text-slate-700">
                  {CHANNEL_LABELS[step.channel]}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => moveUp(i)}
                  disabled={i === 0}
                  className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                  aria-label="Move up"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => moveDown(i)}
                  disabled={i === steps.length - 1}
                  className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                  aria-label="Move down"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => removeStep(i)}
                  className="rounded p-0.5 text-red-400 hover:text-red-600"
                  aria-label="Remove step"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs text-slate-500">Channel</Label>
                <select
                  value={step.channel}
                  onChange={(e) => updateChannel(i, e.target.value as SequenceStep['channel'])}
                  className="flex h-8 w-full rounded-md border border-input bg-white px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                  <option value="sms">SMS</option>
                  <option value="phone_call">Phone Call (manual)</option>
                </select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs text-slate-500">
                  {i === 0 ? 'Delay (hours, 0 = immediate)' : 'Delay after previous (hours)'}
                </Label>
                <DelayHoursInput
                  value={step.delayHours}
                  onValueChange={(value) => updateStep(i, 'delayHours', value)}
                  className="h-8 text-xs"
                />
              </div>

              <div className="col-span-1 space-y-1 sm:col-span-2">
                <Label className="text-xs text-slate-500">Message *</Label>

                {isWhatsApp ? (
                  selectedTemplate?.meta_whatsapp ? (
                    <p className="text-xs text-slate-700">
                      {selectedTemplate.name}
                      {selectedTemplate.attachments[0] ? ` · ${selectedTemplate.attachments[0].filename}` : ''}
                    </p>
                  ) : step.templateId ? (
                    <p className="text-xs text-amber-700">Replace this selection with a Meta-approved template.</p>
                  ) : null
                ) : channelTemplates.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No saved {CHANNEL_LABELS[step.channel] ?? step.channel} messages.
                  </p>
                ) : (
                  <div className="flex items-center gap-2">
                    <select
                      value={step.templateId ?? ''}
                      onChange={(e) => updateStep(i, 'templateId', e.target.value || null)}
                      className={`flex h-8 w-full rounded-md border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                        step.templateId ? 'border-input bg-white' : 'border-amber-400 bg-amber-50'
                      }`}
                    >
                      <option value="">Select a saved message</option>
                      {channelTemplates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.name}{template.meta_whatsapp && template.attachments[0] ? ` · ${template.attachments[0].filename}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {allowInlineMessageCreation && !isWhatsApp && (composingFor === i ? (
                  <InlineTemplateComposer
                    createTemplate={createTemplate}
                    channel={step.channel}
                    onCreated={(templateId) => {
                      updateStep(i, 'templateId', templateId);
                      setComposingFor(null);
                    }}
                    onCancel={() => setComposingFor(null)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => { setPickingMetaFor(null); setComposingFor(i); }}
                    className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-indigo-700 underline-offset-2 hover:underline"
                  >
                    <Pencil className="h-3 w-3" />
                    Write a new message
                  </button>
                ))}

                {step.channel === 'whatsapp' && (
                  pickingMetaFor === i ? (
                    <MetaTemplatePicker
                      link={link}
                      onCreated={(templateId) => {
                        updateStep(i, 'templateId', templateId);
                        setPickingMetaFor(null);
                      }}
                      onCancel={() => setPickingMetaFor(null)}
                    />
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="ml-2"
                      onClick={() => { link.reset(); setComposingFor(null); setPickingMetaFor(i); }}
                    >
                      Choose approved Meta template
                    </Button>
                  )
                )}

                {!step.templateId && composingFor !== i && pickingMetaFor !== i && (
                  <p className="flex items-center gap-1 text-xs text-amber-700">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    This step needs a message before the sequence can be saved.
                  </p>
                )}
              </div>
            </div>

            {step.channel === 'phone_call' && (
              <p className="mt-2 text-xs text-purple-600">
                ⚡ Phone call steps create a task for the assigned rep — no message is auto-sent.
              </p>
            )}
          </div>
        );
      })}

      <Button type="button" variant="outline" size="sm" onClick={addStep} className="w-full">
        <Plus className="mr-1 h-3.5 w-3.5" />
        Add Step
      </Button>
    </fieldset>
  );
}

// ── Sequence form (name + steps) ────────────────────────────────────────────

export function SequenceForm({
  initial,
  defaultName,
  allowInlineMessageCreation,
  onSave,
  onCancel,
  isPending,
}: {
  initial?: Sequence;
  defaultName?: string;
  allowInlineMessageCreation?: boolean;
  onSave: (name: string, steps: SequenceStep[], description?: string) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? defaultName ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [steps, setSteps] = useState<SequenceStep[]>(
    initial?.steps ?? [{ stepNumber: 1, channel: 'whatsapp', delayHours: 0, templateId: null }],
  );

  const complete = stepsAreComplete(steps);
  const hasName = Boolean(name.trim());

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasName || !complete || isPending) return;
    onSave(name.trim(), steps, description.trim() || undefined);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1">
        <Label htmlFor="seq-name">Sequence Name *</Label>
        <Input
          id="seq-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., 3-Step Restaurant Outreach"
          required
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="seq-description">Description <span className="text-xs font-normal text-slate-400">(optional)</span></Label>
        <textarea
          id="seq-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Describe what this sequence is for…"
          rows={2}
          className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        />
      </div>

      <div className="space-y-2">
        <Label>Steps (WhatsApp → Email → SMS → Phone Call)</Label>
        <SequenceStepEditor
          steps={steps}
          onChange={setSteps}
          allowInlineMessageCreation={allowInlineMessageCreation}
        />
      </div>

      {!hasName && <p className="text-xs text-amber-700">Enter a sequence name to save.</p>}
      {!complete && (
        <p className="text-xs text-amber-700">
          {steps.length ? 'Choose a message for every step to save.' : 'Add at least one step to save.'}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={isPending || !hasName || !complete}>
          {isPending ? 'Saving…' : initial ? 'Save Changes' : 'Create Sequence'}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={isPending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
