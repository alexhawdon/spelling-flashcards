import {
  actionsPath,
  type PracticeAction,
  practicePath,
  type SaveResult,
  weeklyReviewsPath,
  type WordAction,
  wordsPath,
} from '../src/shared-practice-contract';
import { hasAccess } from './access';
import { handleCheckpoint } from './checkpoint';
import { checkpointPath } from './checkpoint-contract';
import { handleRecovery, type RecoveryBindings } from './recovery';
import { recoveryPath } from './recovery-contract';
import type { SharedPractice } from './shared-practice';

export { SharedPractice } from './shared-practice';

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const response = Response.json(data, { status, headers });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function read(view: unknown) {
  return view === undefined ? json({ message: 'Shared practice is paused.' }, 503) : json(view);
}

function write<View>(result: SaveResult<View> | undefined) {
  if (!result) return json({ message: 'Shared practice saves are paused.' }, 503);
  return json(result, { saved: 200, invalid: 400, conflict: 409 }[result.status]);
}

function invalid(message: string) {
  return json({ status: 'invalid', message }, 400);
}

function isTimeZone(value: string | null): value is string {
  if (!value || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function wordAction(value: Record<string, unknown>, revision: string): WordAction | undefined {
  const { kind, spelling, promptSentence } = value;
  if (typeof spelling !== 'string') return;
  if (kind === 'delete word') return { kind, revision, spelling };
  if (kind === 'add word' && typeof promptSentence === 'string') {
    return { kind, revision, spelling, promptSentence };
  }
}

function practiceAction(
  value: Record<string, unknown>,
  revision: string
): PracticeAction | undefined {
  const { kind, spelling, outcome } = value;
  if (kind === 'undo') return { kind, revision };
  if (
    kind === 'mark' &&
    typeof spelling === 'string' &&
    (outcome === 'correct' || outcome === 'incorrect')
  ) {
    return { kind, revision, spelling, outcome, early: value.early === true };
  }
}

export default {
  async fetch(request: Request, env: RecoveryBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const namespace = ctx.exports
      .SharedPractice as unknown as DurableObjectNamespace<SharedPractice>;
    if (path === recoveryPath) {
      return handleRecovery(request, env, (command) =>
        namespace.getByName('practice').recover(command)
      );
    }
    if (path === checkpointPath) {
      return handleCheckpoint(request, env, (id, requireEmpty) =>
        namespace.getByName('practice').checkpoint(id, requireEmpty)
      );
    }
    if (!(await hasAccess(request, env.ACCESS_ISSUER, env.ACCESS_AUDIENCE))) {
      return json({ message: 'Sign in to view shared practice.' }, 401);
    }

    const practice = namespace.getByName('practice');
    if (request.method === 'GET') {
      if (path === wordsPath) return read(await practice.readWords());
      if (path === practicePath)
        return read(await practice.readTurn(url.searchParams.has('early')));
      if (path === weeklyReviewsPath) {
        const before = url.searchParams.get('before');
        const timeZone = url.searchParams.get('timeZone');
        if (
          !isTimeZone(timeZone) ||
          (before !== null &&
            (!Number.isFinite(Date.parse(before)) || new Date(before).toISOString() !== before))
        ) {
          return invalid('Invalid weekly review calendar or cursor.');
        }
        return read(await practice.readWeeklyReviews(timeZone, before));
      }
    }

    const allow = {
      [wordsPath]: 'GET, POST',
      [actionsPath]: 'POST',
      [practicePath]: 'GET',
      [weeklyReviewsPath]: 'GET',
    }[path];
    if (!allow) return json({ message: 'Page not found.' }, 404);
    if (request.method !== 'POST' || (path !== wordsPath && path !== actionsPath)) {
      return json({ message: 'Method not allowed.' }, 405, { Allow: allow });
    }
    if (request.headers.get('Origin') !== url.origin) {
      return json({ message: 'Save shared practice from this site.' }, 403);
    }

    const body: unknown = await request.json().catch(() => undefined);
    const value = body as Record<string, unknown> | undefined | null;
    const revision = value?.revision;
    if (typeof revision === 'string' && value) {
      if (path === wordsPath) {
        const action = wordAction(value, revision);
        if (action) return write(await practice.saveWord(action));
      } else {
        const action = practiceAction(value, revision);
        if (action) return write(await practice.saveMark(action));
      }
    }
    return invalid('This practice action could not be saved. Check the values and try again.');
  },
};
