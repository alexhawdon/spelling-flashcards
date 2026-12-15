export const currentPracticeSchema = 5;
const schemaKey = 'schemaVersion';

export function isPracticeSchemaVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function practiceSchema({ kv }: DurableObjectStorage) {
  const version = kv.get(schemaKey);
  return isPracticeSchemaVersion(version) ? version : null;
}

export function initializePracticeSchema(storage: DurableObjectStorage) {
  const { kv, sql } = storage;
  storage.transactionSync(() => {
    const version = practiceSchema(storage) ?? 0;
    if (version < 2) {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS words (
          spelling TEXT PRIMARY KEY,
          promptSentence TEXT NOT NULL,
          addedAt TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS accepted_actions (
          id TEXT PRIMARY KEY,
          request TEXT NOT NULL
        ) STRICT;
        ALTER TABLE words ADD COLUMN card TEXT;
        ALTER TABLE words ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE attempts (
          id TEXT PRIMARY KEY,
          sessionId TEXT NOT NULL,
          spelling TEXT NOT NULL,
          correct INTEGER NOT NULL,
          markedAt TEXT NOT NULL,
          review INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX attempts_session ON attempts (sessionId);
      `);
    }
    if (version < 3) {
      sql.exec(`
        CREATE TABLE completed_sessions (
          sequence INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          startedAt TEXT NOT NULL,
          correct INTEGER NOT NULL,
          total INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX completed_sessions_started ON completed_sessions (startedAt, id);
        CREATE INDEX review_attempts_marked ON attempts (markedAt, correct) WHERE review = 1;
      `);
    }
    if (version < 4) {
      sql.exec(`
        ALTER TABLE words ADD COLUMN due TEXT;
        UPDATE words SET due = json_extract(card, '$.due') WHERE card IS NOT NULL;
        DELETE FROM words WHERE removed = 1;
        ALTER TABLE words DROP COLUMN removed;
        CREATE INDEX words_due ON words (due, addedAt, spelling);
        DROP INDEX attempts_session;
        ALTER TABLE attempts DROP COLUMN sessionId;
        DROP TABLE completed_sessions;
        DROP TABLE accepted_actions;
      `);
      kv.delete('session');
      kv.put('revision', crypto.randomUUID());
    }
    if (version < 5) kv.delete('undoMark');
    if (version < currentPracticeSchema) kv.put(schemaKey, currentPracticeSchema);
  });
}
