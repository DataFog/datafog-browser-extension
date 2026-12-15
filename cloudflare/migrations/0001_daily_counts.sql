-- Keep a fixed catalogue so even events with zero reports appear in summaries.
CREATE TABLE events (
  event TEXT PRIMARY KEY
) STRICT, WITHOUT ROWID;

INSERT INTO events (event) VALUES
  ('extension_installed'),
  ('onboarding_completed'),
  ('first_successful_masking'),
  ('pdf_processed'),
  ('pdf_review_completed'),
  ('manual_mask_applied'),
  ('automatic_finding_dismissed'),
  ('reversible_masking_used'),
  ('restoration_completed'),
  ('sixth_pdf_within_30_days'),
  ('processing_error');

CREATE TABLE daily_counts (
  day TEXT NOT NULL CHECK (date(day) IS day),
  event TEXT NOT NULL REFERENCES events(event),
  total INTEGER NOT NULL CHECK (total > 0),
  PRIMARY KEY (day, event)
) STRICT, WITHOUT ROWID;
