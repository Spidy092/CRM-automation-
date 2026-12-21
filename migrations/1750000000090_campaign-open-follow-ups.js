exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE campaign_open_follow_ups (
      campaign_id uuid PRIMARY KEY REFERENCES campaigns(id),
      template_id uuid NOT NULL REFERENCES templates(id),
      created_by uuid NOT NULL,
      channel text NOT NULL CHECK (channel IN ('email', 'sms')),
      delay_hours integer NOT NULL CHECK (delay_hours BETWEEN 0 AND 720),
      include_past boolean NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE campaign_open_follow_up_deliveries (
      campaign_id uuid REFERENCES campaign_open_follow_ups(campaign_id),
      lead_id uuid REFERENCES leads(id),
      state text NOT NULL CHECK (state IN ('claimed', 'sent', 'skipped', 'needs_review')),
      claimed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (campaign_id, lead_id)
    );
    CREATE INDEX outreach_logs_open_follow_up_idx
      ON outreach_logs (campaign_id, lead_id, opened_at)
      WHERE channel = 'email' AND opened_at IS NOT NULL;
  `);
};
