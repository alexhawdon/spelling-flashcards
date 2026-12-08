import type {
  SharedProgressPage,
  SharedReviewWeek,
  SharedSessionSummary,
} from '../src/shared-practice-contract';

export interface SessionHistoryCursor {
  startedAt: string;
  id: string;
}

export function sessionHistoryPage(
  sql: SqlStorage,
  before: SessionHistoryCursor | null
): SharedProgressPage<SharedSessionSummary> {
  const pageSize = 12;
  const rows = sql
    .exec<SharedSessionSummary & { id: string }>(
      `SELECT id, startedAt, correct, total FROM completed_sessions
       ${before ? 'WHERE (startedAt, id) < (?, ?)' : ''}
       ORDER BY startedAt DESC, id DESC LIMIT ?`,
      ...(before ? [before.startedAt, before.id] : []),
      pageSize + 1
    )
    .toArray();
  const hasOlder = rows.length > pageSize;
  if (hasOlder) rows.pop();
  const last = rows.at(-1);
  return {
    items: rows.map(({ startedAt, correct, total }) => ({ startedAt, correct, total })),
    nextBefore: hasOlder && last ? `${last.startedAt}|${last.id}` : null,
  };
}

function localClock(instant: number, calendar: Intl.DateTimeFormat) {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    calendar.formatToParts(new Date(instant)).map(({ type, value }) => [type, Number(value)])
  );
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

function startOfLocalWeek(markedAt: string, calendar: Intl.DateTimeFormat) {
  const date = new Date(localClock(Date.parse(markedAt), calendar));
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  const midnight = date.getTime();
  const twoDays = 2 * 86_400_000;
  const before = midnight - twoDays;
  const after = midnight + twoDays;
  const withEarlierOffset = midnight - (localClock(before, calendar) - before);
  const withLaterOffset = midnight - (localClock(after, calendar) - after);
  const earlier = Math.min(withEarlierOffset, withLaterOffset);

  // Match Date's local-time rules at a midnight transition. Choose the first
  // midnight if it repeats, or advance by the gap if midnight is skipped.
  const start =
    withEarlierOffset === withLaterOffset || localClock(earlier, calendar) === midnight
      ? earlier
      : Math.max(withEarlierOffset, withLaterOffset);
  return new Date(start).toISOString();
}

export function weeklyReviewPage(
  sql: SqlStorage,
  timeZone: string,
  before: string | null
): SharedProgressPage<SharedReviewWeek> {
  const calendar = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  });
  const lastReviewBefore = (end: string | null) =>
    sql
      .exec<{ markedAt: string }>(
        `SELECT markedAt FROM attempts WHERE review = 1 ${end === null ? '' : 'AND markedAt < ?'}
         ORDER BY markedAt DESC LIMIT 1`,
        ...(end === null ? [] : [end])
      )
      .toArray()[0]?.markedAt;

  const items: SharedReviewWeek[] = [];
  let markedAt = lastReviewBefore(before);
  while (markedAt && items.length < 8) {
    const start = startOfLocalWeek(markedAt, calendar);
    const counts = sql
      .exec<{ correct: number; total: number }>(
        `SELECT SUM(correct) AS correct, COUNT(*) AS total FROM attempts
         WHERE review = 1 AND markedAt >= ? AND markedAt <= ?`,
        start,
        markedAt
      )
      .one();
    items.push({ start, ...counts });
    // Seek directly to the previous non-empty week, even after a long gap.
    markedAt = lastReviewBefore(start);
  }
  return { items, nextBefore: markedAt ? (items.at(-1)?.start ?? null) : null };
}
