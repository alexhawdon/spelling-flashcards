import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { initializePracticeSchema } from '../../worker/practice-schema.ts';

test('continuous practice migration preserves active schedules and past Attempts', (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const metadata = new Map([
    ['schemaVersion', 3],
    ['session', { id: 'old-session' }],
    ['revision', 'before-migration'],
  ]);
  const due = '2026-12-18T12:00:00.000Z';
  database.exec(`
    CREATE TABLE words (
      spelling TEXT PRIMARY KEY, promptSentence TEXT NOT NULL, addedAt TEXT NOT NULL,
      card TEXT, removed INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE attempts (
      id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, spelling TEXT NOT NULL,
      correct INTEGER NOT NULL, markedAt TEXT NOT NULL, review INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX attempts_session ON attempts(sessionId);
    CREATE INDEX review_attempts_marked ON attempts(markedAt, correct) WHERE review = 1;
    CREATE TABLE completed_sessions (id TEXT PRIMARY KEY);
    CREATE TABLE accepted_actions (id TEXT PRIMARY KEY);
    INSERT INTO words VALUES
      ('active', '', '2026-12-15', '{"due":"${due}"}', 0),
      ('removed', '', '2026-12-15', '{"due":"${due}"}', 1),
      ('new', '', '2026-12-15', NULL, 0);
    INSERT INTO attempts VALUES ('attempt', 'old-session', 'removed', 1, '${due}', 1);
  `);
  const storage = {
    kv: {
      get: metadata.get.bind(metadata),
      put: metadata.set.bind(metadata),
      delete: metadata.delete.bind(metadata),
    },
    sql: { exec: database.exec.bind(database) },
    transactionSync(migrate) {
      database.exec('BEGIN');
      migrate();
      database.exec('COMMIT');
    },
  };

  initializePracticeSchema(storage);
  const revision = metadata.get('revision');
  initializePracticeSchema(storage);
  assert.equal(metadata.get('revision'), revision);
  assert.notEqual(revision, 'before-migration');
  assert.equal(metadata.has('session'), false);
  assert.deepEqual(
    database
      .prepare('SELECT spelling, due FROM words ORDER BY spelling')
      .all()
      .map((row) => ({ ...row })),
    [
      { spelling: 'active', due },
      { spelling: 'new', due: null },
    ]
  );
  assert.equal(database.prepare('SELECT spelling FROM attempts').get().spelling, 'removed');
  assert.match(
    database
      .prepare(
        'EXPLAIN QUERY PLAN SELECT spelling FROM words WHERE due <= ? ORDER BY due, addedAt, spelling LIMIT 1'
      )
      .get(due).detail,
    /SEARCH words USING COVERING INDEX words_due/
  );
});
