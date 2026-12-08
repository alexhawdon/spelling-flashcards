import {
  actionsPath,
  type SharedAction,
  practicePath,
  sessionHistoryPath,
  weeklyReviewsPath,
} from '../src/shared-practice-contract';
import { hasAccess } from './access';
import { handleCheckpoint } from './checkpoint';
import { checkpointPath } from './checkpoint-contract';
import { handleRecovery, type RecoveryBindings } from './recovery';
import { recoveryPath } from './recovery-contract';
import type { SharedPractice } from './shared-practice';

export { SharedPractice } from './shared-practice';

function json(data: unknown, status = 200, headers?: HeadersInit) {
  const response = Response.json(data, { status, headers });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function practiceRead(view: unknown) {
  if (view !== undefined) return json(view);
  return json({ message: 'Shared practice is paused for recovery.' }, 503);
}

function invalid(message: string) {
  return json({ status: 'invalid', message }, 400);
}

function isInstant(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function isTimeZone(value: string | null): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

async function parseAction(request: Request): Promise<SharedAction | undefined> {
  const value = await request.json().catch(() => undefined);
  if (!value || typeof value !== 'object') return;
  const {
    kind,
    id,
    revision,
    spelling,
    promptSentence,
    originalSpelling,
    sessionId,
    outcome,
    attemptId,
  } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) || typeof revision !== 'string')
    return;
  if (kind === 'add word' && typeof spelling === 'string' && typeof promptSentence === 'string') {
    return { kind, id, revision, spelling, promptSentence };
  }
  if (
    kind === 'edit word' &&
    typeof originalSpelling === 'string' &&
    typeof spelling === 'string' &&
    typeof promptSentence === 'string'
  ) {
    return { kind, id, revision, originalSpelling, spelling, promptSentence };
  }
  if (kind === 'remove word' && typeof spelling === 'string') {
    return { kind, id, revision, spelling };
  }
  if (kind === 'open session' && (typeof sessionId === 'string' || sessionId === null)) {
    return { kind, id, revision, sessionId };
  }
  if (typeof sessionId !== 'string') return;
  if (
    kind === 'mark' &&
    typeof spelling === 'string' &&
    (outcome === 'correct' || outcome === 'incorrect')
  ) {
    return { kind, id, revision, sessionId, spelling, outcome };
  }
  if (kind === 'undo' && typeof attemptId === 'string') {
    return { kind, id, revision, sessionId, attemptId };
  }
  if (kind === 'finish') return { kind, id, revision, sessionId };
}

export default {
  async fetch(request: Request, env: RecoveryBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // Generated types include the legacy assets-only modes alongside this module.
    const namespace = ctx.exports
      .SharedPractice as unknown as DurableObjectNamespace<SharedPractice>;
    if (url.pathname === recoveryPath) {
      return handleRecovery(request, env, (command) =>
        namespace.getByName('practice').recover(command)
      );
    }
    if (url.pathname === checkpointPath) {
      return handleCheckpoint(request, env, (id, requireEmpty) =>
        namespace.getByName('practice').checkpoint(id, requireEmpty)
      );
    }
    if (!(await hasAccess(request, env.ACCESS_ISSUER, env.ACCESS_AUDIENCE))) {
      return json({ message: 'Sign in to view shared practice.' }, 401);
    }

    if (
      ![practicePath, actionsPath, sessionHistoryPath, weeklyReviewsPath].includes(url.pathname)
    ) {
      return json({ message: 'Page not found.' }, 404);
    }
    const allow = url.pathname === actionsPath ? 'POST' : 'GET';
    if (request.method !== allow) {
      return json({ message: 'Method not allowed.' }, 405, { Allow: allow });
    }
    if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) {
      return json({ message: 'Save shared practice from this site.' }, 403);
    }

    const practice = namespace.getByName('practice');
    if (url.pathname === sessionHistoryPath) {
      const before = url.searchParams.get('before');
      if (before === null) return practiceRead(await practice.readSessionHistory(null));
      const [startedAt, id, extra] = before.split('|');
      if (extra !== undefined || !isInstant(startedAt) || !id || !/^[a-f0-9-]{36}$/i.test(id)) {
        return invalid('Invalid Session history cursor.');
      }
      return practiceRead(await practice.readSessionHistory({ startedAt, id }));
    }
    if (url.pathname === weeklyReviewsPath) {
      const timeZone = url.searchParams.get('timeZone');
      const before = url.searchParams.get('before');
      if (!isTimeZone(timeZone) || (before !== null && !isInstant(before))) {
        return invalid('Invalid weekly review calendar or cursor.');
      }
      return practiceRead(await practice.readWeeklyReviews(timeZone, before));
    }
    if (request.method === 'GET') return practiceRead(await practice.read());

    const action = await parseAction(request);
    if (!action)
      return invalid('This practice action could not be saved. Check the values and try again.');

    const result = await practice.apply(action);
    const status = { invalid: 400, conflict: 409, saved: 200, paused: 503 }[result.status];
    return json(result, status);
  },
};
