import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { apiClient, type ApiResponse } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { getApiErrorMessage } from '@/lib/apiError';
import { metaBodyVariables, metaLeadVariableNames, metaLeadVariables, previewMetaBody, type MetaLeadVariable } from '@/lib/metaTemplateVariables';

const mediaFormats = {
  IMAGE: { label: 'Image', accept: 'image/jpeg,image/png', hint: 'JPEG or PNG, up to 5 MB.' },
  DOCUMENT: { label: 'Document', accept: 'application/pdf', hint: 'PDF, up to 10 MB.' },
  VIDEO: { label: 'Video', accept: 'video/mp4', hint: 'MP4, up to 10 MB.' },
} as const;
type MediaFormat = keyof typeof mediaFormats;
type TemplateButton =
  | { type: 'URL'; text: string; url: string }
  | { type: 'PHONE_NUMBER'; text: string; phone_number: string }
  | { type: 'QUICK_REPLY'; text: string };

interface ManagedTemplate {
  id: string;
  name: string;
  language: string;
  category: string | null;
  status: string;
  editable: boolean;
  header: string;
  headerFormat?: MediaFormat | null;
  body: string;
  footer: string;
  buttons?: TemplateButton[];
  rejectedReason: string | null;
  review: { time: number; status: string; reason: string | null } | null;
}

const queryKey = ['templates', 'meta-whatsapp'];
const path = '/templates/meta-whatsapp';
const businessNameToken = '{{business_name}}';
const fixedText = (max: number) =>
  z.string().trim().max(max).refine((value) => !value.includes('{{'), 'Enter fixed text without variables.');
const formSchema = z.object({
  name: z.string().min(1).max(512).regex(/^[a-z0-9_]+$/, 'Use lowercase letters, digits and underscores.'),
  language: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/, 'Use a language code such as en_US.'),
  category: z.enum(['MARKETING', 'UTILITY']),
  header: fixedText(60),
  headerFormat: z.enum(['TEXT', 'IMAGE', 'DOCUMENT', 'VIDEO']),
  body: z.string().trim().min(1, 'Enter the template body.').max(1024)
    .refine((text) => metaBodyVariables(text) !== null, 'Use each supported lead variable once in the message body.'),
  variableExamples: z.record(fixedText(255)),
  footer: fixedText(60),
  buttons: z.array(z.object({
    type: z.enum(['URL', 'PHONE_NUMBER', 'QUICK_REPLY']),
    text: fixedText(25).refine(Boolean, 'Enter a button label.'),
    target: z.string().trim().max(2000),
  }).superRefine(({ type, target }, context) => {
    const website = z.string().url().safeParse(target).success && /^https?:\/\//i.test(target)
      && !target.includes('{{');
    if (type === 'URL' && !website) {
      context.addIssue({ code: 'custom', path: ['target'], message: 'Enter a complete HTTP or HTTPS URL.' });
    }
    if (type === 'PHONE_NUMBER' && !/^\+?[1-9]\d{6,14}$/.test(target)) {
      context.addIssue({ code: 'custom', path: ['target'], message: 'Enter a phone number with country code.' });
    }
  })).max(10),
});
type FormValues = z.infer<typeof formSchema>;

export function MetaWhatsAppTemplates() {
  const [editor, setEditor] = useState<'new' | ManagedTemplate | null>(null);
  const [notice, setNotice] = useState('');
  const catalog = useQuery({
    queryKey,
    refetchInterval: 15_000,
    retry: false,
    queryFn: async ({ signal }): Promise<ManagedTemplate[]> =>
      (await apiClient.get<ApiResponse<ManagedTemplate[]>>(path, { signal })).data.data,
  });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle>Meta WhatsApp templates</CardTitle>
        <div className="flex gap-2">
          <Button variant="outline" disabled={catalog.isFetching} onClick={() => void catalog.refetch()}>
            Refresh
          </Button>
          <Button disabled={!!editor || !catalog.data} onClick={() => { setNotice(''); setEditor('new'); }}>
            New Meta template
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
        {editor && (
          <MetaTemplateEditor
            key={editor === 'new' ? editor : editor.id}
            template={editor === 'new' ? undefined : editor}
            onClose={() => setEditor(null)}
            onSubmitted={() => {
              setEditor(null);
              setNotice('Submitted to Meta. The catalog will refresh automatically.');
            }}
          />
        )}
        {catalog.isLoading && <p role="status" className="text-sm">Loading Meta templates…</p>}
        {catalog.error && (
          <p role="alert" className="text-sm text-red-700">
            {getApiErrorMessage(catalog.error, 'Could not load Meta templates.')}
          </p>
        )}
        {catalog.data?.length === 0 && <p className="text-sm text-slate-600">No templates in this Meta account.</p>}
        {catalog.data?.length ? (
          <ul className="space-y-2">
            {catalog.data.map((template) => (
              <li key={template.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{template.name}</strong>
                  <span className="text-sm text-slate-600">{template.language} · {template.category}</span>
                  <StatusBadge tone={template.status === 'APPROVED' ? 'green' : template.status === 'REJECTED' ? 'red' : 'amber'}>
                    {template.status}
                  </StatusBadge>
                  {template.editable && (
                    <Button variant="outline" size="sm" className="ml-auto" disabled={!!editor}
                      onClick={() => { setNotice(''); setEditor(template); }}>
                      Edit {template.name}
                    </Button>
                  )}
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm">{template.body}</p>
                {template.headerFormat && (
                  <p className="mt-2 text-xs text-slate-600">{mediaFormats[template.headerFormat].label} header</p>
                )}
                {Boolean(template.buttons?.length) && (
                  <ul className="mt-2 flex flex-wrap gap-2 text-xs" aria-label="Template buttons">
                    {template.buttons?.map((button, index) => (
                      <li key={index} className="rounded border px-2 py-1">{button.text}</li>
                    ))}
                  </ul>
                )}
                {template.rejectedReason && !template.review?.reason && (
                  <p className="mt-2 text-xs text-red-700">{template.rejectedReason}</p>
                )}
                {template.review && (
                  <p className="mt-2 text-xs text-slate-600">
                    Last Meta webhook update · {template.review.status} · {new Date(template.review.time * 1000).toLocaleString()}
                    {template.review.reason && <span className="mt-1 block">{template.review.reason}</span>}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

function MetaTemplateEditor({ template, onClose, onSubmitted }: {
  template?: ManagedTemplate;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const queryClient = useQueryClient();
  const [sample, setSample] = useState<File | null>(null);
  const bodyInput = useRef<HTMLTextAreaElement | null>(null);
  const schema = template ? formSchema.extend({ name: z.string(), language: z.string() }) : formSchema;
  const { register, control, watch, setValue, handleSubmit, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(schema.refine(
      (input) => metaBodyVariables(input.body)?.every((name) => !!input.variableExamples[name]) ?? true,
      { path: ['variableExamples'], message: 'Enter a sample value for each variable for Meta review.' },
    )),
    defaultValues: {
      name: template?.name ?? '',
      language: template?.language ?? 'en_US',
      category: template?.category === 'UTILITY' ? 'UTILITY' : 'MARKETING',
      header: template?.header ?? '',
      headerFormat: template?.headerFormat ?? 'TEXT',
      body: template?.body ?? '',
      variableExamples: {},
      footer: template?.footer ?? '',
      buttons: template?.buttons?.map((button) => ({
        type: button.type,
        text: button.text,
        target: button.type === 'URL' ? button.url : button.type === 'PHONE_NUMBER' ? button.phone_number : '',
      })) ?? [],
    },
  });
  const buttonFields = useFieldArray({ control, name: 'buttons' });
  const buttons = watch('buttons');
  const headerFormat = watch('headerFormat');
  const body = watch('body');
  const bodyVariables = metaBodyVariables(body) ?? [];
  const variableExamples = watch('variableExamples');
  const { ref: bodyRef, ...bodyField } = register('body');
  const insertVariable = (name: MetaLeadVariable) => {
    const input = bodyInput.current;
    if (!input) return;
    const token = `{{${name}}}`;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const updated = body.slice(0, start) + token + body.slice(end);
    if (updated.length > 1024) return;
    setValue('body', updated, { shouldDirty: true, shouldValidate: true });
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const media = headerFormat === 'TEXT' ? null : mediaFormats[headerFormat];
  const submit = useMutation({
    mutationFn: async ({ name, language, category, headerFormat, buttons, variableExamples, ...content }: FormValues): Promise<void> => {
      const actionButtons = buttons.map(({ type, text, target }): TemplateButton => {
        if (type === 'URL') return { type, text, url: target };
        if (type === 'PHONE_NUMBER') return { type, text, phone_number: target };
        return { type, text };
      });
      const variables = metaBodyVariables(content.body) ?? [];
      const payload = {
        ...content,
        ...(variables.length ? {
          variableExamples: Object.fromEntries(variables.map((name) => [name, variableExamples[name]])),
        } : {}),
        ...(buttons.length ? { buttons: actionButtons } : {}),
        ...(headerFormat !== 'TEXT' ? { header: '', headerFormat } : {}),
        ...(!template ? { name, language, category } : {}),
      };
      if (headerFormat !== 'TEXT') {
        if (!sample || !mediaFormats[headerFormat].accept.split(',').includes(sample.type)) {
          throw new Error('Choose a sample file that matches the header format.');
        }
        const limit = headerFormat === 'IMAGE' ? 5 : 10;
        if (sample.size > limit * 1024 * 1024) {
          throw new Error(`Choose a sample file up to ${limit} MB.`);
        }
        const formData = new FormData();
        formData.append('template', JSON.stringify(payload));
        formData.append('file', sample);
        const config = { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 75_000 };
        if (template) await apiClient.put(`${path}/${template.id}`, formData, config);
        else await apiClient.post(path, formData, config);
      } else if (template) {
        await apiClient.put(`${path}/${template.id}`, payload);
      } else {
        await apiClient.post(path, payload);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      onSubmitted();
    },
  });
  return (
    <form className="space-y-3 rounded-lg border bg-slate-50 p-4"
      onSubmit={handleSubmit((values) => submit.mutate(values))}>
      <h3 className="font-semibold">{template ? `Edit ${template.name}` : 'New Meta WhatsApp template'}</h3>
      {!template && (
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-sm">Template name<Input {...register('name')} maxLength={512} /></label>
          <label className="space-y-1 text-sm">Language code<Input {...register('language')} maxLength={24} /></label>
          <label className="space-y-1 text-sm">Category
            <select className="block w-full rounded-md border p-2" {...register('category')}>
              <option value="MARKETING">Marketing</option>
              <option value="UTILITY">Utility</option>
            </select>
          </label>
        </div>
      )}
      <label className="block space-y-1 text-sm">Header format
        <select className="block w-full rounded-md border p-2" {...register('headerFormat', { onChange: () => setSample(null) })}>
          <option value="TEXT">Text or no header</option>
          {Object.entries(mediaFormats).map(([id, info]) => <option key={id} value={id}>{info.label}</option>)}
        </select>
      </label>
      {media ? (
        <label className="block space-y-1 text-sm">
          Sample {media.label.toLowerCase()} for Meta review
          <Input key={headerFormat} type="file" accept={media.accept} required
            onChange={(event) => setSample(event.currentTarget.files?.[0] ?? null)} />
          <span className="block text-xs text-slate-600">{media.hint}</span>
        </label>
      ) : (
        <label className="block space-y-1 text-sm">Header (optional)<Input {...register('header')} maxLength={60} /></label>
      )}
      <label className="block space-y-1 text-sm">Message body
        <Textarea {...bodyField} ref={(element) => { bodyRef(element); bodyInput.current = element; }} rows={5} maxLength={1024} />
      </label>
      <div className="flex flex-wrap gap-2" aria-label="Insert a lead variable">
        {metaLeadVariableNames.map((name) => (
          <Button key={name} type="button" variant="outline" size="sm"
            disabled={body.includes(`{{${name}}}`)} onClick={() => insertVariable(name)}>
            Insert {metaLeadVariables[name].label}
          </Button>
        ))}
      </div>
      {body.includes('[your institution]') && !body.includes(businessNameToken) && (
        <Button type="button" variant="outline" size="sm" onClick={() => {
          setValue('body', body.replace('[your institution]', businessNameToken), { shouldDirty: true, shouldValidate: true });
        }}>Use lead’s Business Name</Button>
      )}
      {bodyVariables.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-slate-600">Enter fictional sample values for Meta review. Quick Response uses the selected lead’s saved details.</p>
          {bodyVariables.map((name) => (
            <label key={name} className="block space-y-1 text-sm">
              Sample {metaLeadVariables[name].label}
              <Input {...register(`variableExamples.${name}`)} placeholder={metaLeadVariables[name].example} maxLength={255} />
              {errors.variableExamples?.[name]?.message && (
                <span role="alert" className="text-sm text-red-700">{errors.variableExamples[name].message}</span>
              )}
            </label>
          ))}
          {bodyVariables.some((name) => variableExamples[name]?.trim()) && (
            <div aria-label="Sample message preview" className="whitespace-pre-wrap rounded-md border bg-white p-3 text-sm">
              {previewMetaBody(body, variableExamples)}
            </div>
          )}
        </div>
      )}
      <label className="block space-y-1 text-sm">Footer (optional)<Input {...register('footer')} maxLength={60} /></label>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Buttons (optional)</legend>
        {buttonFields.fields.map((field, index) => (
          <div key={field.id} className="grid items-start gap-2 rounded-md border p-2 md:grid-cols-[10rem_1fr_1fr_auto]">
            <label className="text-sm">Button type
              <select className="block w-full rounded-md border p-2" {...register(`buttons.${index}.type`)}>
                <option value="URL">Visit website</option>
                <option value="PHONE_NUMBER">Call phone number</option>
                <option value="QUICK_REPLY">Quick reply</option>
              </select>
            </label>
            <label className="text-sm">Button label<Input {...register(`buttons.${index}.text`)} maxLength={25} /></label>
            {buttons[index]?.type !== 'QUICK_REPLY' && (
              <label className="text-sm">
                {buttons[index]?.type === 'URL' ? 'Website URL' : 'Phone number with country code'}
                <Input {...register(`buttons.${index}.target`)} />
              </label>
            )}
            <Button type="button" variant="outline" size="sm" onClick={() => buttonFields.remove(index)}>
              Remove button
            </Button>
            {errors.buttons?.[index]?.text?.message && (
              <p role="alert" className="text-sm text-red-700 md:col-span-4">{errors.buttons[index].text.message}</p>
            )}
            {errors.buttons?.[index]?.target?.message && (
              <p role="alert" className="text-sm text-red-700 md:col-span-4">{errors.buttons[index].target.message}</p>
            )}
          </div>
        ))}
        <Button type="button" variant="outline" disabled={buttons.length >= 10}
          onClick={() => buttonFields.append({ type: 'URL', text: '', target: '' })}>
          Add button
        </Button>
        {buttons.some(({ type }) => type === 'QUICK_REPLY') && (
          <p className="text-xs text-slate-600">Keep quick replies together, before or after other buttons.</p>
        )}
      </fieldset>
      <p className="text-xs text-slate-600">Meta reviews every submission.</p>
      {Object.entries(errors).map(([field, error]) => typeof error.message === 'string' && (
        <p key={field} role="alert" className="text-sm text-red-700">{error.message}</p>
      ))}
      {submit.error && <p role="alert" className="text-sm text-red-700">
        {getApiErrorMessage(submit.error, 'Meta could not confirm the submission. Refresh before retrying.')}
      </p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={submit.isPending}>{submit.isPending ? 'Submitting…' : 'Submit to Meta'}</Button>
        <Button type="button" variant="outline" onClick={onClose} disabled={submit.isPending}>Cancel</Button>
      </div>
    </form>
  );
}
