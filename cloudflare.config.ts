import { bindings, defineConfig } from 'cf/config';
import {
  previewDatabaseId,
  previewWorkerName,
  productionTarget,
  productionWorkerName,
} from './hosting-targets.ts';

export default defineConfig(({ isPreview, mode }) => {
  const bootstrap = mode === 'bootstrap' || mode === 'bootstrap-preview';
  const production = mode === 'shared-production';
  const preview = isPreview || mode === 'bootstrap-preview' || !production;
  const worker = {
    name: preview && mode !== 'bootstrap' ? previewWorkerName : productionWorkerName,
    compatibilityDate: '2026-11-30',
    workersDev: production,
    previewUrls: !bootstrap && preview,
  };
  if (bootstrap) return { worker };

  const target = production ? productionTarget(process.env) : undefined;
  return {
    worker: {
      ...worker,
      entrypoint: './worker/index.ts',
      assets: { runWorkerFirst: ['/api/*'] },
      env: target?.env ?? {
        DB: bindings.d1({ id: previewDatabaseId }),
        ACCESS_ISSUER: bindings.text(
          process.env.ACCESS_ISSUER ?? 'https://spelling-local.cloudflareaccess.com'
        ),
        ACCESS_AUDIENCE: bindings.text(process.env.ACCESS_AUDIENCE ?? 'local-spelling-practice'),
      },
    },
  };
});
