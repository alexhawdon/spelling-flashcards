import { bindings, defineConfig, exports } from 'cf/config';
import {
  isSharedMode,
  previewWorkerName,
  productionTarget,
  productionWorkerName,
} from './hosting-targets.ts';

export default defineConfig(({ isPreview, mode }) => {
  const bootstrap = mode === 'bootstrap' || mode === 'bootstrap-preview';
  const preview = isPreview || mode === 'bootstrap-preview' || mode === 'shared-preview';
  const worker = {
    name: preview ? previewWorkerName : productionWorkerName,
    compatibilityDate: '2026-12-05',
    workersDev: !bootstrap && !preview,
    previewUrls: !bootstrap && preview,
  };

  if (!isSharedMode(mode)) return { worker };

  return {
    worker: {
      ...worker,
      compatibilityDate: '2026-11-30',
      compatibilityFlags: ['enable_ctx_exports'],
      entrypoint: './worker/index.ts',
      assets: { runWorkerFirst: ['/api/*'] },
      exports: { SharedPractice: exports.durableObject({ storage: 'sqlite' }) },
      env:
        mode === 'shared-production'
          ? productionTarget(process.env).env
          : {
              ACCESS_ISSUER: bindings.text(
                process.env.ACCESS_ISSUER ?? 'https://spelling-local.cloudflareaccess.com'
              ),
              ACCESS_AUDIENCE: bindings.text(
                process.env.ACCESS_AUDIENCE ?? 'local-spelling-practice'
              ),
            },
    },
  };
});
