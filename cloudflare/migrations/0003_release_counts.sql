-- Subtotals of daily_counts, never additional activity. No backfill.
CREATE TABLE release_counts (
  day TEXT NOT NULL CHECK (date(day) IS day),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 5 AND 17),
  event TEXT NOT NULL REFERENCES events(event),
  total INTEGER NOT NULL CHECK (total > 0),
  PRIMARY KEY (day, version, event)
) STRICT, WITHOUT ROWID;
