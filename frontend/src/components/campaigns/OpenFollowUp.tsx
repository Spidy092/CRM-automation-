import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useCampaignOpenFollowUp, useCreateCampaignOpenFollowUp } from '@/api/campaigns';
import { Button } from '@/components/ui/button';
import { getApiErrorMessage } from '@/lib/apiError';
import { useTemplates } from '@/api/templates';

const formSchema = z.object({
  channel: z.enum(['email', 'sms']),
  templateId: z.string().uuid(),
  delayHours: z.number().int().min(0).max(720),
  includePast: z.boolean(),
});

export function OpenFollowUp({ id, linkId }: { id: string; linkId?: string }) {
  const rule = useCampaignOpenFollowUp(id, linkId);
  const create = useCreateCampaignOpenFollowUp(id, linkId);
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const { register, watch, setValue, handleSubmit, formState: { errors } } = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: { channel: 'email', templateId: '', delayHours: 0, includePast: true },
  });
  const channel = watch('channel');
  const templates = useTemplates({ channel, approval_status: 'approved', search, limit: 100 }, { enabled: expanded });
  const choices = templates.data?.items ?? [];

  const submit = handleSubmit(({ channel: selectedChannel, templateId, delayHours, includePast }) => {
    if (selectedChannel && templateId && delayHours !== undefined && includePast !== undefined) {
      create.mutate({ channel: selectedChannel, templateId, delayHours, includePast });
    }
  });

  if (rule.isLoading) return <p className="mt-2 text-xs">Checking follow-up…</p>;
  if (rule.isError) return <button type="button" className="mt-2 underline" onClick={() => void rule.refetch()}>Retry loading follow-up</button>;
  if (rule.data?.configured) return <p className="mt-2 text-sm font-medium">Follow-up configured</p>;
  if (!expanded) {
    return <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setExpanded(true)}>Create follow-up</Button>;
  }

  return (
    <form className="mt-3 space-y-2 text-sm" onSubmit={submit}>
      <p>{linkId ? 'Send once per lead after a click on this link.' : 'Send once per lead after an email open is recorded.'}</p>
      <label className="block">
        Channel
        <select className="block w-full rounded border bg-white p-1" {...register('channel', { onChange: () => setValue('templateId', '') })}>
          <option value="email">Email</option>
          <option value="sms">SMS</option>
        </select>
      </label>
      {channel === 'sms' && <p>Requires the SMS consent checkbox (sms_consent) on each lead.</p>}
      <label className="block">
        Find a template
        <input className="block w-full rounded border bg-white p-1" value={search}
          onChange={(event) => { setSearch(event.target.value); setValue('templateId', ''); }} />
      </label>
      {templates.isError && <p role="alert">Could not load templates.</p>}
      <label className="block">
        Template
        <select className="block w-full rounded border bg-white p-1" {...register('templateId')}>
          <option value="">{templates.isFetching ? 'Loading templates…' : choices.length ? 'Choose a template' : 'No approved templates found'}</option>
          {choices.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
        </select>
      </label>
      {errors.templateId && <p role="alert">Choose an approved template.</p>}
      <label className="block">
        Send delay in hours
        <input className="block w-full rounded border bg-white p-1" type="number" min={0} max={720} {...register('delayHours', { valueAsNumber: true })} />
      </label>
      {errors.delayHours && <p role="alert">Enter a whole number from 0 to 720.</p>}
      <label className="flex items-start gap-2">
        <input type="checkbox" {...register('includePast')} />
        {linkId ? 'Include people who already clicked this link' : 'Include people who already opened'}
      </label>
      {create.isError && <p role="alert">{getApiErrorMessage(create.error, 'Could not create follow-up.')}</p>}
      <Button type="submit" size="sm" disabled={create.isPending || !choices.length}>Activate follow-up</Button>
      <Button type="button" size="sm" variant="ghost" disabled={create.isPending} onClick={() => setExpanded(false)}>Cancel</Button>
    </form>
  );
}
