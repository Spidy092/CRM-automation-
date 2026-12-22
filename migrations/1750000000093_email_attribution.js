exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE newsletter_email_links (
      id uuid PRIMARY KEY,
      broadcast_id uuid NOT NULL REFERENCES newsletter_broadcasts(id) ON DELETE CASCADE,
      subscriber_id uuid NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
      position integer NOT NULL,
      label text NOT NULL,
      destination text NOT NULL
    );
    CREATE INDEX newsletter_email_links_broadcast_idx ON newsletter_email_links (broadcast_id);
    CREATE TABLE email_attribution_clicks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      campaign_link_id uuid REFERENCES outreach_email_links(id) ON DELETE CASCADE,
      newsletter_link_id uuid REFERENCES newsletter_email_links(id) ON DELETE CASCADE,
      clicked_at timestamptz NOT NULL DEFAULT now(),
      CHECK (num_nonnulls(campaign_link_id, newsletter_link_id) = 1)
    );
    CREATE INDEX email_attribution_campaign_idx
      ON email_attribution_clicks (campaign_link_id, clicked_at DESC);
    CREATE INDEX email_attribution_newsletter_idx
      ON email_attribution_clicks (newsletter_link_id, clicked_at DESC);
    CREATE TABLE email_attribution_conversions (
      kind text NOT NULL CHECK (kind IN ('form', 'booking')),
      conversion_id uuid NOT NULL,
      request_id uuid NOT NULL,
      click_id uuid REFERENCES email_attribution_clicks(id) ON DELETE SET NULL,
      converted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, conversion_id),
      UNIQUE (kind, request_id)
    );
    CREATE INDEX email_attribution_conversion_click_idx ON email_attribution_conversions (click_id);
  `);
};
