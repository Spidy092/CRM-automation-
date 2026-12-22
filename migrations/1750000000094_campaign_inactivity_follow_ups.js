exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE campaign_inactivity_follow_ups (
      campaign_id uuid NOT NULL REFERENCES campaigns(id),
      trigger text NOT NULL CHECK (trigger IN ('no-open', 'no-reply')),
      template_id uuid NOT NULL REFERENCES templates(id),
      created_by uuid NOT NULL,
      channel text NOT NULL CHECK (channel IN ('email', 'sms')),
      delay_hours integer NOT NULL CHECK (delay_hours BETWEEN 1 AND 720),
      include_past boolean NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (campaign_id, trigger)
    );
    CREATE TABLE campaign_inactivity_follow_up_deliveries (
      campaign_id uuid NOT NULL,
      trigger text NOT NULL,
      lead_id uuid NOT NULL REFERENCES leads(id),
      state text NOT NULL CHECK (state IN ('claimed', 'sent', 'skipped', 'needs_review')),
      claimed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (campaign_id, trigger, lead_id),
      FOREIGN KEY (campaign_id, trigger) REFERENCES campaign_inactivity_follow_ups(campaign_id, trigger)
    );
    CREATE INDEX outreach_logs_inactivity_latest_idx
      ON outreach_logs (campaign_id, lead_id, sent_at DESC, id DESC)
      WHERE channel = 'email' AND sent_at IS NOT NULL AND step_number IS NOT NULL AND status <> 'failed';
  `);
};
