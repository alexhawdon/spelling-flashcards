import {
  type SharedAction,
  type SharedActionResult,
  type SharedPracticeView,
  type SharedProgressPage,
  type SharedReviewWeek,
  type SharedSessionSummary,
  actionsPath,
  practicePath,
  sessionHistoryPath,
  weeklyReviewsPath,
} from './shared-practice-contract';

export class SignInRequired extends Error {}
export class PracticeForbidden extends Error {}

async function requestPractice(path: string, options?: RequestInit) {
  const response = await fetch(path, { ...options, redirect: 'manual' });
  if (response.type === 'opaqueredirect' || response.status === 401) {
    throw new SignInRequired();
  }
  if (response.status === 403) throw new PracticeForbidden();
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('Shared practice returned an unreadable response.');
  }
  return response;
}

export async function readSharedPractice(): Promise<SharedPracticeView> {
  const response = await requestPractice(practicePath);
  if (!response.ok) throw new Error('Shared practice could not be read.');
  return response.json();
}

async function readProgressPage<Item>(path: string, query: Record<string, string>) {
  const response = await requestPractice(`${path}?${new URLSearchParams(query)}`);
  if (!response.ok) throw new Error('Progress could not be read.');
  return response.json() as Promise<SharedProgressPage<Item>>;
}

export function readSharedSessionHistory(before: string | null) {
  return readProgressPage<SharedSessionSummary>(sessionHistoryPath, before ? { before } : {});
}

export function readSharedWeeklyReviews(before: string | null) {
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return readProgressPage<SharedReviewWeek>(weeklyReviewsPath, {
    timeZone,
    ...(before ? { before } : {}),
  });
}

export async function saveSharedAction(action: SharedAction): Promise<SharedActionResult> {
  const response = await requestPractice(actionsPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  });
  if (
    !response.ok &&
    response.status !== 400 &&
    response.status !== 409 &&
    response.status !== 503
  ) {
    throw new Error('The practice save could not be confirmed.');
  }
  const result: SharedActionResult = await response.json();
  if (response.status === 503 && result.status !== 'paused') {
    throw new Error('The practice save could not be confirmed.');
  }
  return result;
}
