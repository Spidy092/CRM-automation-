import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useCampaignLaunchSchedule, useChangeCampaignLaunchSchedule } from '@/api/campaigns';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getApiErrorMessage } from '@/lib/apiError';

const formSchema = z.object({
  launchAtLocal: z.string().refine((value) => Date.parse(value) > Date.now(), {
    message: 'Choose a date and time in the future.',
  }),
});
type FormInput = z.infer<typeof formSchema>;

const scheduleLabels = {
  scheduled: 'Scheduled',
  running: 'Launching',
  completed: 'Launched',
  failed: 'Launch failed',
};

export function CampaignLaunchScheduleCard({
  campaignId,
  canSchedule,
}: {
  campaignId: string;
  canSchedule: boolean;
}) {
  const schedule = useCampaignLaunchSchedule(campaignId);
  const change = useChangeCampaignLaunchSchedule(campaignId);
  const [editing, setEditing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const form = useForm<FormInput>({ resolver: zodResolver(formSchema), defaultValues: { launchAtLocal: '' } });
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function save(launchAt: string | null): Promise<void> {
    setSaveError(null);
    try {
      await change.mutateAsync(launchAt);
      setEditing(false);
      form.reset();
    } catch (error) {
      setSaveError(getApiErrorMessage(error, 'Could not change the launch schedule.'));
    }
  }

  if (!canSchedule && !schedule.data && !schedule.isError) return null;
  const pending = schedule.data?.status === 'scheduled' || schedule.data?.status === 'failed';

  return (
    <Card>
      <CardHeader><CardTitle className="text-lg">One-time launch</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {schedule.isPending && <p>Checking launch schedule…</p>}
        {schedule.isError && (
          <div role="alert" className="flex items-center gap-3">
            <p>Could not check the saved launch schedule.</p>
            <Button variant="outline" size="sm" onClick={() => void schedule.refetch()}>Retry</Button>
          </div>
        )}
        {schedule.data && (
          <div className="space-y-2" aria-live="polite">
            <p>
              <strong>{scheduleLabels[schedule.data.status]}</strong>{' '}
              <time dateTime={schedule.data.launchAt}>
                {new Date(schedule.data.launchAt).toLocaleString(undefined, {
                  dateStyle: 'full',
                  timeStyle: 'short',
                  timeZone: timezone,
                })} ({timezone})
              </time>
            </p>
            {schedule.data.failureReason && <p>{schedule.data.failureReason}</p>}
            {pending && (
              <Button variant="outline" size="sm" disabled={change.isPending} onClick={() => void save(null)}>
                {schedule.data.status === 'failed' ? 'Clear failed schedule' : 'Cancel scheduled launch'}
              </Button>
            )}
          </div>
        )}
        {!schedule.data && schedule.isSuccess && canSchedule && !editing && (
          <Button variant="outline" onClick={() => setEditing(true)}>Schedule launch</Button>
        )}
        {!schedule.data && editing && (
          <form className="space-y-2" onSubmit={form.handleSubmit(({ launchAtLocal }) =>
            save(new Date(launchAtLocal).toISOString()),
          )}>
            <Label htmlFor="campaign-launch-time">Launch date and time ({timezone})</Label>
            <Input id="campaign-launch-time" type="datetime-local" className="max-w-xs" required
              {...form.register('launchAtLocal')} />
            {form.formState.errors.launchAtLocal && <p role="alert">{form.formState.errors.launchAtLocal.message}</p>}
            <div className="flex gap-2">
              <Button type="submit" disabled={change.isPending}>Save schedule</Button>
              <Button type="button" variant="outline" disabled={change.isPending} onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </form>
        )}
        {saveError && <p role="alert">{saveError}</p>}
      </CardContent>
    </Card>
  );
}
