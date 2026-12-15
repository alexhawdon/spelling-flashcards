import { hasServiceAccess } from './access.ts';

export const recoveryPath = '/api/maintenance/recovery';

export interface AccessBindings {
  ACCESS_ISSUER: string;
  ACCESS_AUDIENCE: string;
  RECOVERY_AUDIENCE?: string;
  RECOVERY_CLIENT_ID?: string;
}

type RecoveryCommand =
  | { operation: 'status' }
  | { operation: 'restore'; target: { timestamp: number } | { bookmark: string } }
  | { operation: 'restart'; returnBookmark: string };

const bookmarkPattern = /^[a-z0-9-]{12,128}$/i;
const utcTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const retentionMs = 30 * 24 * 60 * 60 * 1000;

function parseCommand(body: unknown, now: number): RecoveryCommand | undefined {
  if (!body || typeof body !== 'object') return;
  const { operation, at, bookmark, returnBookmark } = body as Record<string, unknown>;
  if (operation === 'status') return { operation };
  if (
    operation === 'restart' &&
    typeof returnBookmark === 'string' &&
    bookmarkPattern.test(returnBookmark)
  ) {
    return { operation, returnBookmark };
  }
  if (operation !== 'restore') return;
  if (at === undefined && typeof bookmark === 'string' && bookmarkPattern.test(bookmark)) {
    return { operation, target: { bookmark } };
  }
  if (bookmark === undefined && typeof at === 'string' && utcTime.test(at)) {
    const timestamp = Date.parse(at);
    const canonical = at.length === 20 ? at.replace('Z', '.000Z') : at;
    if (
      timestamp <= now &&
      timestamp >= now - retentionMs &&
      new Date(timestamp).toISOString() === canonical
    ) {
      return { operation, target: { timestamp } };
    }
  }
}

export async function recoverPractice(ctx: DurableObjectState, command: RecoveryCommand) {
  const storage = ctx.storage;
  if (command.operation === 'status') {
    return { bookmark: await storage.getCurrentBookmark() };
  }
  if (command.operation === 'restart') {
    if ((await storage.getCurrentBookmark()) < command.returnBookmark) {
      ctx.abort('Restarting shared practice to apply the scheduled rewind.');
    }
    return { restarted: false };
  }

  const bookmark =
    'timestamp' in command.target
      ? await storage.getBookmarkForTime(command.target.timestamp)
      : command.target.bookmark;
  return { bookmark, returnBookmark: await storage.onNextSessionRestoreBookmark(bookmark) };
}

export async function handleRecovery(
  request: Request,
  env: AccessBindings,
  recover: (command: RecoveryCommand) => ReturnType<typeof recoverPractice>
) {
  const { RECOVERY_AUDIENCE: audience, RECOVERY_CLIENT_ID: clientId } = env;
  const response = (data: unknown, status = 200, headers?: HeadersInit) => {
    const result = Response.json(data, { status, headers });
    result.headers.set('Cache-Control', 'private, no-store');
    return result;
  };
  if (!audience || !clientId || audience === env.ACCESS_AUDIENCE) {
    return response({ message: 'Recovery is unavailable.' }, 404);
  }
  if (!(await hasServiceAccess(request, env.ACCESS_ISSUER, audience, clientId))) {
    return response({ message: 'Recovery requires maintainer credentials.' }, 401);
  }
  if (request.method !== 'POST') {
    return response({ message: 'Method not allowed.' }, 405, { Allow: 'POST' });
  }
  const command = parseCommand(await request.json().catch(() => undefined), Date.now());
  if (!command) return response({ message: 'Invalid recovery request.' }, 400);

  try {
    return response(await recover(command));
  } catch {
    return response({ message: 'Check recovery status before retrying.' }, 503);
  }
}
