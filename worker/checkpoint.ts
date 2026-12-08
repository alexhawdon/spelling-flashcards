import { hasServiceAccess } from './access.ts';
import { gitSha, objectIdPattern, versionIdPattern } from './checkpoint-contract.ts';

export interface CheckpointBindings {
  ACCESS_ISSUER: string;
  ACCESS_AUDIENCE: string;
  CHECKPOINT_AUDIENCE?: string;
  CHECKPOINT_CLIENT_ID?: string;
  CHECKPOINT_PHASE?: 'bootstrap' | 'live';
  CHECKPOINT_KV?: KVNamespace;
  WORKER_VERSION?: WorkerVersionMetadata;
}

interface CheckpointSnapshot {
  bookmark: string;
  objectId: string;
  schemaVersion: number;
  capturedAt: string;
}

interface CheckpointRequest {
  activeVersion: string;
  activeSha: string;
  objectId: string;
}

type BaselineRequest = CheckpointRequest & { operation: 'bootstrap-empty' };

type ReleaseRequest = CheckpointRequest & {
  operation: 'release';
  incomingSha: string;
  runId: string;
  runAttempt: string;
};

const retention = 2_592_000;
const runNumber = /^[1-9][0-9]{0,19}$/;

function parseRequest(input: unknown): BaselineRequest | ReleaseRequest | undefined {
  if (!input || typeof input !== 'object') return;
  const { activeVersion, activeSha, objectId, operation, incomingSha, runId, runAttempt } =
    input as Record<string, unknown>;
  if (
    typeof activeVersion !== 'string' ||
    !versionIdPattern.test(activeVersion) ||
    typeof activeSha !== 'string' ||
    !gitSha.test(activeSha) ||
    typeof objectId !== 'string' ||
    !objectIdPattern.test(objectId)
  ) {
    return;
  }

  const target = { activeVersion, activeSha, objectId };
  if (operation === 'bootstrap-empty') return { ...target, operation };
  if (
    operation === 'release' &&
    typeof incomingSha === 'string' &&
    gitSha.test(incomingSha) &&
    typeof runId === 'string' &&
    runNumber.test(runId) &&
    typeof runAttempt === 'string' &&
    runNumber.test(runAttempt)
  ) {
    return { ...target, operation, incomingSha, runId, runAttempt };
  }
}

function response(status: number, headers?: HeadersInit) {
  const result = new Response(null, { status, headers });
  result.headers.set('Cache-Control', 'private, no-store');
  return result;
}

export async function handleCheckpoint(
  request: Request,
  env: CheckpointBindings,
  capture: (objectId: string, requireEmpty: boolean) => Promise<CheckpointSnapshot | undefined>
) {
  const {
    CHECKPOINT_AUDIENCE: audience,
    CHECKPOINT_CLIENT_ID: clientId,
    CHECKPOINT_PHASE: phase,
    CHECKPOINT_KV: kv,
    WORKER_VERSION: version,
  } = env;
  if (!audience || !clientId || !kv || !version || (phase !== 'bootstrap' && phase !== 'live')) {
    return response(404);
  }
  if (
    audience === env.ACCESS_AUDIENCE ||
    !(await hasServiceAccess(request, env.ACCESS_ISSUER, audience, clientId))
  ) {
    return response(401);
  }
  if (request.method !== 'POST') return response(405, { Allow: 'POST' });

  const target = parseRequest(await request.json().catch(() => undefined));
  if (!target) return response(400);
  if (version.id !== target.activeVersion || version.tag !== target.activeSha) {
    return response(409);
  }

  const paused = phase === 'bootstrap';
  const baselineKey = `checkpoint:baseline:${version.id}`;
  try {
    if (target.operation === 'bootstrap-empty' && !paused) return response(409);
    if (target.operation === 'release' && paused) {
      const baseline = await kv.get<BaselineRequest & CheckpointSnapshot>(baselineKey, 'json');
      if (
        baseline?.operation !== 'bootstrap-empty' ||
        baseline.activeVersion !== target.activeVersion ||
        baseline.activeSha !== target.activeSha ||
        baseline.objectId !== target.objectId ||
        !baseline.bookmark ||
        !Number.isInteger(baseline.schemaVersion) ||
        baseline.schemaVersion < 1
      ) {
        return response(409);
      }
    }

    const snapshot = await capture(target.objectId, paused);
    if (!snapshot || snapshot.objectId !== target.objectId) return response(409);
    const key =
      target.operation === 'bootstrap-empty'
        ? baselineKey
        : `checkpoint:release:${target.runId}:${target.runAttempt}:${target.incomingSha}:${crypto.randomUUID()}`;
    await kv.put(key, JSON.stringify({ ...target, ...snapshot }), { expirationTtl: retention });
    return response(204, { 'X-Practice-Checkpoint': 'saved' });
  } catch {
    return response(503);
  }
}

export async function capturePracticeCheckpoint(
  ctx: DurableObjectState,
  expectedObjectId: string
): Promise<CheckpointSnapshot | undefined> {
  const objectId = ctx.id.toString();
  if (objectId !== expectedObjectId) return;
  const schemaVersion = ctx.storage.kv.get<number>('schemaVersion');
  if (schemaVersion === undefined || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error('Shared practice schema metadata is unavailable.');
  }
  const bookmark = await ctx.storage.getCurrentBookmark();
  if (!bookmark) throw new Error('Shared practice bookmark is unavailable.');
  return { objectId, schemaVersion, bookmark, capturedAt: new Date().toISOString() };
}
