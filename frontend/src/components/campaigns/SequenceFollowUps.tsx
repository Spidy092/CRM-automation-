import { useState } from 'react';
import { useCampaignLinkClicks, useCampaigns } from '@/api/campaigns';
import { useAuthStore } from '@/store/authStore';
import { OpenFollowUp } from './OpenFollowUp';

const selectClass = 'mt-1 block w-full rounded-md border bg-background p-2 text-sm';

export function SequenceFollowUps({ sequenceId }: { sequenceId: string }) {
  const role = useAuthStore((state) => state.user?.role);
  if (role !== 'admin' && role !== 'manager' && role !== 'marketing') return null;
  return <CampaignFollowUpSteps key={sequenceId} sequenceId={sequenceId} />;
}

function CampaignFollowUpSteps({ sequenceId }: { sequenceId: string }) {
  const campaigns = useCampaigns();
  const [campaignId, setCampaignId] = useState('');
  const eligible = (campaigns.data ?? []).filter((campaign) =>
    campaign.sequence_id === sequenceId && campaign.launched_at && campaign.status !== 'archived',
  );
  const selected = eligible.find((campaign) => campaign.id === campaignId);

  return (
    <section className="mt-6 space-y-3 border-t pt-4" aria-label="Engagement follow-up steps">
      <h3 className="font-semibold">Engagement follow-up steps</h3>
      <p className="text-sm text-muted-foreground">Activate each follow-up for one campaign. Saving the sequence does not activate a follow-up.</p>
      {campaigns.isLoading && <p className="text-sm">Loading campaigns…</p>}
      {campaigns.isError && <button type="button" className="text-sm underline" onClick={() => void campaigns.refetch()}>Retry loading campaigns</button>}
      {campaigns.isSuccess && (eligible.length ? (
        <label className="block text-sm font-medium">
          Campaign
          <select className={selectClass} value={selected?.id ?? ''} onChange={(event) => setCampaignId(event.target.value)}>
            <option value="">Choose a campaign</option>
            {eligible.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
          </select>
        </label>
      ) : <p className="text-sm text-muted-foreground">Launch a campaign using this sequence to configure follow-up steps.</p>)}
      {selected && <EngagementStep key={selected.id} campaignId={selected.id} />}
    </section>
  );
}

function EngagementStep({ campaignId }: { campaignId: string }) {
  const [trigger, setTrigger] = useState('opened');
  return (
    <>
      <label className="block text-sm font-medium">
        Trigger
        <select className={selectClass} value={trigger} onChange={(event) => setTrigger(event.target.value)}>
          <option value="opened">Email opened</option>
          <option value="clicked">Link clicked</option>
          <option value="no-open">No open recorded</option>
          <option value="no-reply">No reply recorded</option>
        </select>
      </label>
      {trigger === 'opened' && <OpenFollowUp key={trigger} id={campaignId} />}
      {trigger === 'clicked' && <TrackedLinkStep campaignId={campaignId} />}
      {(trigger === 'no-open' || trigger === 'no-reply') && (
        <OpenFollowUp key={trigger} id={campaignId} inactivity={trigger} />
      )}
    </>
  );
}

function TrackedLinkStep({ campaignId }: { campaignId: string }) {
  const links = useCampaignLinkClicks(campaignId, 0);
  const [linkId, setLinkId] = useState('');
  if (links.isLoading) return <p className="text-sm">Loading tracked links…</p>;
  if (links.isError) return <button type="button" className="text-sm underline" onClick={() => void links.refetch()}>Retry loading links</button>;
  const tracked = links.data?.links ?? [];
  if (!tracked.length) return <p className="text-sm text-muted-foreground">Tracked links appear after the campaign sends an email with a tracked link.</p>;

  return (
    <>
      <label className="block text-sm font-medium">
        Tracked link
        <select className={selectClass} value={linkId} onChange={(event) => setLinkId(event.target.value)}>
          <option value="">Choose a link</option>
          {tracked.map((link) => (
            <option key={link.id} value={link.id}>{link.label} · {link.template_name} · Link {link.position + 1}</option>
          ))}
        </select>
      </label>
      {linkId && <OpenFollowUp key={linkId} id={campaignId} linkId={linkId} />}
    </>
  );
}
