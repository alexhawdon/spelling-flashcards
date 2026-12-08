import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { initializePracticeSchema } from '../../worker/practice-schema.ts';
import { sessionHistoryPage, weeklyReviewPage } from '../../worker/progress.ts';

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
    kv: { get: metadata.get.bind(metadata), put: metadata.set.bind(metadata) },
    sql,
    transactionSync: (migrate) => migrate(),
  });

  const start = Date.UTC(2016, 0, 4);
  const day = 86_400_000;
  const insertSession = database.prepare(
    'INSERT INTO completed_sessions (id, startedAt, correct, total) VALUES (?, ?, ?, ?)'
  );
  const insertAttempt = database.prepare(
    'INSERT INTO attempts (id, sessionId, spelling, correct, markedAt, review) VALUES (?, ?, ?, ?, ?, ?)'
  );
  for (let i = 0; i < 4000; i++) {
    const at = new Date(start + Math.floor(i / 2) * day).toISOString();
    insertSession.run(`session-${String(i).padStart(4, '0')}`, at, i % 5, 5);
    insertAttempt.run(`first-${i}`, `session-${i}`, `unique spelling ${i}`, 0, at, 0);
  }
  for (let week = 0; week < 120; week++) {
    const monday = start + week * 28 * day;
    for (let i = 0; i < 24; i++) {
      const at = new Date(monday + day + i * 60000).toISOString();
      insertAttempt.run(`review-${week}-${i}`, 'synthetic-session', `word ${i}`, i % 2, at, 1);
    }
  }

  const sessions = sessionHistoryPage(sql, null);
  const [startedAt, id] = sessions.nextBefore.split('|');
  const older = sessionHistoryPage(sql, { startedAt, id });
  assert.equal(sessions.items.length, 12);
  assert.equal(older.items.length, 12);
  assert.equal(queries[0].rows.at(-1).id, queries[1].rows[0].id);
  assert.ok(older.nextBefore);
  assert.ok(
    queries.every(
      ({ plan, rows, query }) =>
        /USING (?:COVERING )?INDEX completed_sessions_started/.test(plan) &&
        !plan.includes('TEMP B-TREE') &&
        /LIMIT \?$/.test(query) &&
        rows.length === 13
    )
  );
  assert.match(queries[1].plan, /^SEARCH completed_sessions/);

  queries.length = 0;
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
