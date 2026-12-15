CREATE TABLE IF NOT EXISTS words (
  spelling TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  addedAt TEXT NOT NULL,
  card TEXT,
  due TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS words_due ON words (due, addedAt, spelling);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  spelling TEXT NOT NULL,
  correct INTEGER NOT NULL,
  markedAt TEXT NOT NULL,
  review INTEGER NOT NULL
) STRICT;
