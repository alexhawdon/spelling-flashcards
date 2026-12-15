import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { initializePracticeSchema } from '../../worker/practice-schema.ts';
import { weeklyReviewPage } from '../../worker/progress.ts';

test('actual Progress queries use bounded indexed pages with years of practice', (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const queries = [];
  const sql = {
    exec(query, ...args) {
      if (query.trimStart().startsWith('SELECT')) {
        const rows = database.prepare(query).all(...args);
        const plan = database.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args);
        queries.push({ query, args, plan: plan.map(({ detail }) => detail).join('\n'), rows });
        return { toArray: () => [...rows], one: () => rows[0] };
      }
      database.exec(query);
    },
  };
  const metadata = new Map();
  initializePracticeSchema({
    kv: {
      get: metadata.get.bind(metadata),
      put: metadata.set.bind(metadata),
      delete: metadata.delete.bind(metadata),
    },
    sql,
    transactionSync: (migrate) => migrate(),
  });

  const start = Date.UTC(2016, 0, 4);
  const day = 86_400_000;
  const insertAttempt = database.prepare(
    'INSERT INTO attempts (id, spelling, correct, markedAt, review) VALUES (?, ?, ?, ?, ?)'
  );
  for (let i = 0; i < 4000; i++) {
    const at = new Date(start + Math.floor(i / 2) * day).toISOString();
    insertAttempt.run(`first-${i}`, `unique spelling ${i}`, 0, at, 0);
  }
  for (let week = 0; week < 120; week++) {
    const monday = start + week * 28 * day;
    for (let i = 0; i < 24; i++) {
      const at = new Date(monday + day + i * 60000).toISOString();
      insertAttempt.run(`review-${week}-${i}`, `word ${i}`, i % 2, at, 1);
    }
  }

  const reviews = weeklyReviewPage(sql, 'Europe/London', null);
  const olderReviews = weeklyReviewPage(sql, 'Europe/London', reviews.nextBefore);
  assert.equal(reviews.items.length, 8);
  assert.equal(olderReviews.items.length, 8);
  assert.ok(olderReviews.nextBefore);
  assert.ok(olderReviews.items[0].start < reviews.items.at(-1).start);
  assert.equal(queries.length, 34);
  for (const { plan, rows, query, args } of queries) {
    assert.match(plan, /USING COVERING INDEX review_attempts_marked/);
    assert.ok(!plan.includes('TEMP B-TREE'));
    assert.equal(rows.length, 1);
    if (query.includes('COUNT(*)')) {
      assert.match(plan, /^SEARCH attempts .*\(markedAt>\? AND markedAt<\?\)$/);
      assert.equal(rows[0].total, 24);
      assert.equal(rows[0].correct, 12);
      assert.ok(Date.parse(args[1]) - Date.parse(args[0]) < 7 * day);
    } else {
      assert.match(query, /LIMIT 1$/);
      if (args.length) assert.match(plan, /^SEARCH attempts /);
    }
  }
});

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
