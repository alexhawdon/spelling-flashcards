import type { Practice } from './practice';

interface ReviewWeek {
  start: Date;
  correct: number;
  total: number;
}

function startOfWeek(date: Date): Date {
  const monday = new Date(date);
  monday.setDate(date.getDate() - (date.getDay() + 6) % 7);
  monday.setHours(0, 0, 0, 0);
  return monday;
}

export function weeklyReviewAccuracy(practice: Practice, now: Date) {
  const seenSpellings = new Set<string>();
  const weeks = new Map<number, ReviewWeek>();
  const attempts = practice.completedSessions.flatMap(session => session.attempts);
  if (practice.session) attempts.push(...practice.session.attempts);

  for (const { spelling, correct, markedAt } of attempts) {
    if (!seenSpellings.has(spelling)) {
      seenSpellings.add(spelling);
      continue;
    }

    const start = startOfWeek(markedAt);
    const key = start.getTime();
    const week = weeks.get(key) ?? { start, correct: 0, total: 0 };
    week.total++;
    if (correct) week.correct++;
    weeks.set(key, week);
  }

  if (weeks.size < 2) return [];

  const currentWeek = startOfWeek(now).getTime();
  return [...weeks.values()]
    .sort((first, second) => second.start.getTime() - first.start.getTime())
    .map(week => ({ ...week, isCurrentWeek: week.start.getTime() === currentWeek }));
}
