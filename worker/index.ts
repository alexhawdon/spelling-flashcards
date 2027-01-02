import {
  actionsPath,
  practicePath,
  type SaveResult,
  wordsPath,
} from '../src/shared-practice-contract';
import { type AccessBindings, identity } from './access';
import { SharedPractice } from './shared-practice';

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const response = Response.json(data, { status, headers });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function write<View>(result: SaveResult<View>) {
  return json(result, { saved: 200, invalid: 400, conflict: 409 }[result.status]);
}

function invalid(message: string) {
  return json({ status: 'invalid', message }, 400);
}

export default {
  async fetch(request: Request, env: AccessBindings & { DB: D1Database }): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const role = await identity(request, env);
    const monitor = role === 'monitor';
    if (
      !role ||
      (monitor && (request.method !== 'GET' || ![wordsPath, practicePath].includes(path)))
    ) {
      return json({ message: 'Sign in to view shared practice.' }, 401);
    }

    const practice = new SharedPractice(env.DB);
    if (request.method === 'GET') {
      if (path === wordsPath || path === practicePath) {
        const view = path === wordsPath ? await practice.readWords() : await practice.readTurn();
        return json(monitor ? { ok: true } : view);
      }
    }

    const allow = {
      [wordsPath]: 'GET, POST',
      [actionsPath]: 'POST',
      [practicePath]: 'GET',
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
    const { kind, spelling, revision, outcome } = value ?? {};
    if (typeof spelling === 'string') {
      if (path === wordsPath && kind === 'add word') {
        return write(await practice.saveWord({ kind, spelling }));
      }
      if (typeof revision === 'string') {
        if (path === wordsPath && kind === 'delete word') {
          return write(await practice.saveWord({ kind, spelling, revision }));
        }
        if (
          path === actionsPath &&
          kind === 'mark' &&
          (outcome === 'correct' || outcome === 'incorrect')
        ) {
          return write(await practice.saveMark({ kind, spelling, revision, outcome }));
        }
      }
    }
    return invalid('This practice action could not be saved. Check the values and try again.');
  },
};
