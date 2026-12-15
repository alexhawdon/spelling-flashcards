import { bindings, exports } from 'cf/config';

export const previewWorkerName = 'spelling-flashcards-preview';
export const productionWorkerName = 'spelling-flashcards';
export const releaseWorkflowName = 'spelling-flashcards-release';

export const issuerPattern = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
export const audiencePattern = /^[0-9a-f]{64}$/;

export function productionTarget(env: NodeJS.ProcessEnv) {
  const {
    ACCESS_ISSUER: issuer = '',
    ACCESS_AUDIENCE: audience = '',
    PREVIEW_AUDIENCE: previewAudience = '',
  } = env;
  if (
    !issuerPattern.test(issuer) ||
    !audiencePattern.test(audience) ||
    !audiencePattern.test(previewAudience) ||
    audience === previewAudience
  ) {
    throw new Error('Expected separate production and preview Access applications.');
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
      WORKER_VERSION: bindings.versionMetadata(),
    },
    exports: {
      SharedPractice: exports.durableObject({ storage: 'sqlite' }),
      PracticeRelease: exports.workflow({ name: releaseWorkflowName }),
    },
  };
}
