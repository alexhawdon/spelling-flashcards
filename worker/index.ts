import { actionsPath, type AddWordAction, practicePath } from '../src/shared-practice-contract';
import { hasAccess } from './access';
import { handleCheckpoint, type CheckpointBindings } from './checkpoint';
import { checkpointPath } from './checkpoint-contract';
import type { SharedPractice } from './shared-practice';

export { SharedPractice } from './shared-practice';

function json(data: unknown, status = 200, headers?: HeadersInit) {
  const response = Response.json(data, { status, headers });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function invalid(message: string) {
  return json({ status: 'invalid', message }, 400);
}

async function parseAddWord(request: Request): Promise<AddWordAction | undefined> {
  const value = await request.json().catch(() => undefined);
  if (!value || typeof value !== 'object') return;
  const { kind, id, revision, spelling, promptSentence } = value as Record<string, unknown>;
  if (
    kind !== 'add word' ||
    typeof id !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(id) ||
    typeof revision !== 'string' ||
    typeof spelling !== 'string' ||
    typeof promptSentence !== 'string'
  )
    return;

  return { kind, id, revision, spelling, promptSentence };
}

export default {
  async fetch(request: Request, env: CheckpointBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // Generated types include the legacy assets-only modes alongside this module.
    const namespace = ctx.exports
      .SharedPractice as unknown as DurableObjectNamespace<SharedPractice>;
    if (url.pathname === checkpointPath) {
      return handleCheckpoint(request, env, (id, requireEmpty) =>
        namespace.getByName('practice').checkpoint(id, requireEmpty)
      );
    }
    if (!(await hasAccess(request, env.ACCESS_ISSUER, env.ACCESS_AUDIENCE))) {
      return json({ message: 'Sign in to view shared practice.' }, 401);
    }

    if (url.pathname !== practicePath && url.pathname !== actionsPath) {
      return json({ message: 'Page not found.' }, 404);
    }
    const allow = url.pathname === practicePath ? 'GET' : 'POST';
    if (request.method !== allow) {
      return json({ message: 'Method not allowed.' }, 405, { Allow: allow });
    }
    if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) {
      return json({ message: 'Save shared practice from this site.' }, 403);
    }

    const practice = namespace.getByName('practice');
    if (request.method === 'GET') return json(await practice.read());

    const action = await parseAddWord(request);
    if (!action) return invalid('This Word could not be saved. Check the values and try again.');

    const result = await practice.add(action);
    const status = { invalid: 400, conflict: 409, saved: 200, paused: 503 }[result.status];
    return json(result, status);
  },
};
