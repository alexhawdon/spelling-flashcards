import { hasServiceAccess } from './access.ts';
import type { CheckpointBindings } from './checkpoint.ts';
import {
  parseRecoveryRequest,
  type RecoveryPhase,
  type RecoveryRequest,
  type RecoveryResult,
} from './recovery-contract.ts';

export interface RecoveryBindings extends CheckpointBindings {
  RECOVERY_AUDIENCE?: string;
  RECOVERY_CLIENT_ID?: string;
  RECOVERY_PHASE?: RecoveryPhase;
}

function response(status: number, headers?: HeadersInit) {
  const result = new Response(null, { status, headers });
  result.headers.set('Cache-Control', 'private, no-store');
  return result;
}

export async function handleRecovery(
  request: Request,
  env: RecoveryBindings,
  recover: (command: RecoveryRequest) => Promise<RecoveryResult>
) {
  const {
    RECOVERY_AUDIENCE: audience,
    RECOVERY_CLIENT_ID: clientId,
    RECOVERY_PHASE: phase,
    CHECKPOINT_KV: kv,
    WORKER_VERSION: version,
  } = env;

  if (!audience || !clientId || !kv || !version || (phase !== 'restore' && phase !== 'verify')) {
    return response(404);
  }
  if (
    audience === env.ACCESS_AUDIENCE ||
    audience === env.CHECKPOINT_AUDIENCE ||
    clientId === env.CHECKPOINT_CLIENT_ID ||
    !(await hasServiceAccess(request, env.ACCESS_ISSUER, audience, clientId))
  )
    return response(401);
  if (request.method !== 'POST') return response(405, { Allow: 'POST' });

  const command = parseRecoveryRequest(await request.json().catch(() => undefined));
  if (!command) return response(400);
  if (
    version.id !== command.activeVersion ||
    version.tag !== command.activeSha ||
    (phase === 'verify' && command.operation !== 'status' && command.operation !== 'inspect') ||
    (phase === 'restore' && command.operation === 'inspect')
  )
    return response(409);

  try {
    const result = await recover(command);
    if (result.status === 'ready') {
      if (
        result.objectId !== command.objectId ||
        result.phase !== phase ||
        result.versionId !== command.activeVersion ||
        !result.writesPaused
      )
        return response(409);
      return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (result.status === 'inspected' && command.operation === 'inspect') {
      return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (result.status === 'conflict') return response(409);
    if (result.status === 'scheduled' || result.status === 'finalized') {
      return response(204, { 'X-Practice-Recovery': result.status });
    }
    return response(503);
  } catch {
    return response(503);
  }
}
