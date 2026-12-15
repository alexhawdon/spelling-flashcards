import {
  type PracticeAction,
  type SaveResult,
  type SharedProgressPage,
  type SharedReviewWeek,
  type SharedTurn,
  type SharedWords,
  type WordAction,
  actionsPath,
  practicePath,
  weeklyReviewsPath,
  wordsPath,
} from './shared-practice-contract';

export class SignInRequired extends Error {}
export class PracticeForbidden extends Error {}

async function requestPractice<Result>(path: string, action?: WordAction | PracticeAction) {
  const options = action
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action),
      }
    : undefined;
  const response = await fetch(path, { ...options, redirect: 'manual' });
  if (response.type === 'opaqueredirect' || response.status === 401) throw new SignInRequired();
  if (response.status === 403) throw new PracticeForbidden();
  if (!response.ok && (!action || ![400, 409].includes(response.status))) {
    throw new Error('Shared practice request failed.');
  }
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('Shared practice returned an unreadable response.');
  }
  return response.json() as Promise<Result>;
}

export function readSharedWords() {
  return requestPractice<SharedWords>(wordsPath);
}

export function readSharedTurn(keepPractising = false) {
  return requestPractice<SharedTurn>(keepPractising ? `${practicePath}?early=1` : practicePath);
}

export function readSharedWeeklyReviews(before: string | null) {
  const query = new URLSearchParams({
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(before ? { before } : {}),
  });
  return requestPractice<SharedProgressPage<SharedReviewWeek>>(`${weeklyReviewsPath}?${query}`);
}

export function saveSharedWord(action: WordAction) {
  return requestPractice<SaveResult<SharedWords>>(wordsPath, action);
}

export function saveSharedMark(action: PracticeAction) {
  return requestPractice<SaveResult<SharedTurn>>(actionsPath, action);
}
