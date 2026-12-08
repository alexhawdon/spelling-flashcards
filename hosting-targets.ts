import { bindings } from 'cf/config';

export const previewWorkerName = 'spelling-flashcards-preview';
export const productionWorkerName = 'spelling-flashcards';
export const rehearsalWorkerName = 'spelling-flashcards-rehearsal';

export const issuerPattern = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
export const audiencePattern = /^[0-9a-f]{64}$/;
const clientIdPattern = /^[0-9a-f]{32}\.access$/;
const kvIdPattern = /^[0-9a-f]{32}$/;

export function isSharedMode(mode: string) {
  return (
    mode === 'shared-preview' ||
    mode === 'shared-production' ||
    mode === 'shared-production-bootstrap' ||
    mode === 'shared-rehearsal' ||
    mode === 'shared-rehearsal-bootstrap' ||
    mode === 'shared-production-recovery' ||
    mode === 'shared-production-recovery-verify' ||
    mode === 'shared-rehearsal-recovery' ||
    mode === 'shared-rehearsal-recovery-verify'
  );
}

function setting(env: NodeJS.ProcessEnv, name: string, pattern: RegExp) {
  const value = env[name] ?? '';
  if (!pattern.test(value)) throw new Error(`Missing or invalid hosting setting ${name}.`);
  return value;
}

function requireDistinct(values: string[]) {
  if (new Set(values).size !== values.length) {
    throw new Error('Hosting settings must use separate applications, credentials and storage.');
  }
}

export function checkpointTarget(mode: string, env: NodeJS.ProcessEnv) {
  if (!isSharedMode(mode) || mode === 'shared-preview') {
    throw new Error('Expected a production or rehearsal mode.');
  }
  const rehearsal = mode.startsWith('shared-rehearsal');
  const recovery = mode.includes('-recovery');
  const phase = mode.endsWith('-bootstrap') ? 'bootstrap' : 'live';
  const issuer = setting(env, 'ACCESS_ISSUER', issuerPattern);
  const audience = setting(env, 'ACCESS_AUDIENCE', audiencePattern);
  const previewAudience = setting(env, 'PREVIEW_AUDIENCE', audiencePattern);
  const checkpointAudience = setting(env, 'CHECKPOINT_AUDIENCE', audiencePattern);
  const clientId = setting(env, 'CHECKPOINT_CLIENT_ID', clientIdPattern);
  const kvId = setting(env, 'CHECKPOINT_KV_ID', kvIdPattern);
  const audiences = [audience, previewAudience, checkpointAudience];

  if (rehearsal) {
    audiences.push(setting(env, 'PRODUCTION_AUDIENCE', audiencePattern));
    const productionConfigured = [
      env.PRODUCTION_CHECKPOINT_AUDIENCE,
      env.PRODUCTION_CHECKPOINT_CLIENT_ID,
      env.PRODUCTION_CHECKPOINT_KV_ID,
    ].some(Boolean);
    if (productionConfigured || env.PRODUCTION_CHECKPOINT_UNPROVISIONED !== 'true') {
      audiences.push(setting(env, 'PRODUCTION_CHECKPOINT_AUDIENCE', audiencePattern));
      requireDistinct([clientId, setting(env, 'PRODUCTION_CHECKPOINT_CLIENT_ID', clientIdPattern)]);
      requireDistinct([kvId, setting(env, 'PRODUCTION_CHECKPOINT_KV_ID', kvIdPattern)]);
    }
  }
  let operationBindings: Record<string, ReturnType<typeof bindings.text>> = {
    CHECKPOINT_PHASE: bindings.text(phase),
  };
  if (recovery) {
    const recoveryAudience = setting(env, 'RECOVERY_AUDIENCE', audiencePattern);
    const recoveryClientId = setting(env, 'RECOVERY_CLIENT_ID', clientIdPattern);
    audiences.push(recoveryAudience);
    const recoveryClients = [clientId, recoveryClientId];
    if (rehearsal) {
      if (env.PRODUCTION_CHECKPOINT_CLIENT_ID) {
        recoveryClients.push(setting(env, 'PRODUCTION_CHECKPOINT_CLIENT_ID', clientIdPattern));
      }
      if (
        env.PRODUCTION_RECOVERY_AUDIENCE ||
        env.PRODUCTION_RECOVERY_CLIENT_ID ||
        env.PRODUCTION_RECOVERY_UNPROVISIONED !== 'true'
      ) {
        audiences.push(setting(env, 'PRODUCTION_RECOVERY_AUDIENCE', audiencePattern));
        recoveryClients.push(setting(env, 'PRODUCTION_RECOVERY_CLIENT_ID', clientIdPattern));
      }
    }
    requireDistinct(recoveryClients);
    operationBindings = {
      RECOVERY_PHASE: bindings.text(mode.endsWith('-verify') ? 'verify' : 'restore'),
      RECOVERY_AUDIENCE: bindings.text(recoveryAudience),
      RECOVERY_CLIENT_ID: bindings.text(recoveryClientId),
    };
  }

  requireDistinct(audiences);

  return {
    mode,
    preview: false,
    worker: rehearsal ? rehearsalWorkerName : productionWorkerName,
    issuer,
    audience,
    env: {
      ACCESS_ISSUER: bindings.text(issuer),
      ACCESS_AUDIENCE: bindings.text(audience),
      CHECKPOINT_AUDIENCE: bindings.text(checkpointAudience),
      CHECKPOINT_CLIENT_ID: bindings.text(clientId),
      ...operationBindings,
      CHECKPOINT_KV: bindings.kv({ id: kvId }),
      WORKER_VERSION: bindings.versionMetadata(),
    },
  };
}
