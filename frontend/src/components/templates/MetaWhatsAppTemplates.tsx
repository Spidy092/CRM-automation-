import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { apiClient, type ApiResponse } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { getApiErrorMessage } from '@/lib/apiError';

interface ManagedTemplate {
  id: string;
  name: string;
  language: string;
  category: string | null;
  status: string;
  editable: boolean;
  header: string;
  body: string;
  footer: string;
  rejectedReason: string | null;
  review: { time: number; status: string; reason: string | null } | null;
}

const queryKey = ['templates', 'meta-whatsapp'];
const path = '/templates/meta-whatsapp';
const fixedText = (max: number) =>
  z.string().trim().max(max).refine((value) => !value.includes('{{'), 'Enter fixed text without variables.');
const formSchema = z.object({
  name: z.string().min(1).max(512).regex(/^[a-z0-9_]+$/, 'Use lowercase letters, digits and underscores.'),
  language: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/, 'Use a language code such as en_US.'),
  category: z.enum(['MARKETING', 'UTILITY']),
  header: fixedText(60),
  body: fixedText(1024).refine(Boolean, 'Enter the template body.'),
  footer: fixedText(60),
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
  const { register, handleSubmit, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(template ? formSchema.extend({ name: z.string(), language: z.string() }) : formSchema),
    defaultValues: {
      name: template?.name ?? '',
      language: template?.language ?? 'en_US',
      category: template?.category === 'UTILITY' ? 'UTILITY' : 'MARKETING',
      header: template?.header ?? '',
      body: template?.body ?? '',
      footer: template?.footer ?? '',
    },
  });
  const submit = useMutation({
    mutationFn: async ({ name, language, category, ...content }: FormValues): Promise<void> => {
      if (template) await apiClient.put(`${path}/${template.id}`, content);
      else await apiClient.post(path, { name, language, category, ...content });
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
      <label className="block space-y-1 text-sm">Header (optional)<Input {...register('header')} maxLength={60} /></label>
      <label className="block space-y-1 text-sm">Message body<Textarea {...register('body')} rows={5} maxLength={1024} /></label>
      <label className="block space-y-1 text-sm">Footer (optional)<Input {...register('footer')} maxLength={60} /></label>
      <p className="text-xs text-slate-600">Use fixed text. Meta reviews every submission.</p>
      {Object.entries(errors).map(([field, error]) => (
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
