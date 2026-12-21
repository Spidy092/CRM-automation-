exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE outreach_email_links (
      id uuid PRIMARY KEY,
      outreach_log_id uuid NOT NULL REFERENCES outreach_logs(id) ON DELETE CASCADE,
      position integer NOT NULL CHECK (position >= 0),
      label text NOT NULL,
      destination text NOT NULL,
      first_clicked_at timestamptz,
      last_clicked_at timestamptz,
      click_count integer NOT NULL DEFAULT 0
    );
    CREATE INDEX outreach_email_links_clicked_log_idx
      ON outreach_email_links (outreach_log_id, last_clicked_at DESC)
      WHERE first_clicked_at IS NOT NULL;
  `);
};
