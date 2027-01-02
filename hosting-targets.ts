import { bindings } from 'cf/config';

export const previewWorkerName = 'spelling-flashcards-preview';
export const productionWorkerName = 'spelling-flashcards';
// The trusted Preview publisher replaces this local-only ID after validation.
export const previewDatabaseId = '00000000-0000-4000-8000-000000000000';
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const issuerPattern = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
export const audiencePattern = /^[0-9a-f]{64}$/;

export function productionTarget(env: NodeJS.ProcessEnv) {
  const {
    CLOUDFLARE_D1_DATABASE_ID: databaseId = '',
    ACCESS_ISSUER: issuer = '',
    ACCESS_AUDIENCE: audience = '',
    PREVIEW_AUDIENCE: previewAudience = '',
  } = env;
  if (
    !uuidPattern.test(databaseId) ||
    databaseId === previewDatabaseId ||
    !issuerPattern.test(issuer) ||
    !audiencePattern.test(audience) ||
    !audiencePattern.test(previewAudience) ||
    audience === previewAudience
  ) {
    throw new Error(
      'Expected a production D1 database ID and separate production and preview Access applications.'
    );
  }
  const monitor = env.MONITOR_ID_HASH;
  if (monitor && !audiencePattern.test(monitor)) throw new Error('Invalid monitor ID hash.');
  return {
    mode: 'shared-production',
    preview: false,
    worker: productionWorkerName,
    issuer,
    audience,
    env: {
      ACCESS_ISSUER: bindings.text(issuer),
      ACCESS_AUDIENCE: bindings.text(audience),
      ...(monitor ? { MONITOR_ID_HASH: bindings.text(monitor) } : {}),
      DB: bindings.d1({ id: databaseId }),
    },
  };
}
