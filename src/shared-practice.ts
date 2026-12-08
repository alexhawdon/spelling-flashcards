import {
  type SharedAction,
  type SharedActionResult,
  type SharedPracticeView,
  actionsPath,
  practicePath,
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
