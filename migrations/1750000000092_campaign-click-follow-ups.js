exports.up = (pgm) => {
  pgm.sql(`
    CREATE INDEX outreach_email_links_log_idx ON outreach_email_links (outreach_log_id);
    CREATE TABLE campaign_click_follow_ups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      campaign_id uuid NOT NULL REFERENCES campaigns(id),
      source_template_id uuid NOT NULL REFERENCES templates(id),
      link_position integer NOT NULL,
      link_label text NOT NULL,
      template_id uuid NOT NULL REFERENCES templates(id),
      created_by uuid NOT NULL,
      channel text NOT NULL CHECK (channel IN ('email', 'sms')),
      delay_hours integer NOT NULL CHECK (delay_hours BETWEEN 0 AND 720),
      include_past boolean NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (campaign_id, source_template_id, link_position, link_label)
    );
    CREATE TABLE campaign_click_follow_up_deliveries (
      rule_id uuid REFERENCES campaign_click_follow_ups(id),
      lead_id uuid REFERENCES leads(id),
      state text NOT NULL CHECK (state IN ('claimed', 'sent', 'skipped', 'needs_review')),
      PRIMARY KEY (rule_id, lead_id)
    );
    CREATE TABLE outreach_email_link_click_events (
      link_id uuid NOT NULL REFERENCES outreach_email_links(id) ON DELETE CASCADE,
      clicked_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX outreach_email_link_click_events_lookup_idx
      ON outreach_email_link_click_events (link_id, clicked_at);
  `);
};
