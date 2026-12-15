import { bindings } from 'cf/config';

export const previewWorkerName = 'spelling-flashcards-preview';
export const productionWorkerName = 'spelling-flashcards';

export const issuerPattern = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
export const audiencePattern = /^[0-9a-f]{64}$/;
const clientIdPattern = /^[0-9a-f]{32}\.access$/;

export function isSharedMode(mode: string | undefined) {
  return mode === 'shared-preview' || mode === 'shared-production';
}

export function productionTarget(env: NodeJS.ProcessEnv) {
  const {
    ACCESS_ISSUER: issuer = '',
    ACCESS_AUDIENCE: audience = '',
    PREVIEW_AUDIENCE: previewAudience = '',
    RECOVERY_AUDIENCE: recoveryAudience,
    RECOVERY_CLIENT_ID: recoveryClientId,
  } = env;
  if (
    !issuerPattern.test(issuer) ||
    !audiencePattern.test(audience) ||
    !audiencePattern.test(previewAudience) ||
    audience === previewAudience
  ) {
    throw new Error('Expected separate production and preview Access applications.');
  }

  const recoveryEnabled = Boolean(recoveryAudience || recoveryClientId);
  if (
    recoveryEnabled &&
    (!recoveryAudience ||
      !audiencePattern.test(recoveryAudience) ||
      recoveryAudience === audience ||
      recoveryAudience === previewAudience ||
      !recoveryClientId ||
      !clientIdPattern.test(recoveryClientId))
  ) {
    throw new Error('Expected a separate recovery Access application and service client ID.');
  }

  return {
    mode: 'shared-production',
    preview: false,
    worker: productionWorkerName,
    issuer,
    audience,
    env: {
      ACCESS_ISSUER: bindings.text(issuer),
      ACCESS_AUDIENCE: bindings.text(audience),
      ...(recoveryAudience && recoveryClientId
        ? {
            RECOVERY_AUDIENCE: bindings.text(recoveryAudience),
            RECOVERY_CLIENT_ID: bindings.text(recoveryClientId),
          }
        : {}),
    },
  };
}
