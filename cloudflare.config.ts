import { bindings, defineConfig, exports } from 'cf/config';

import {
  checkpointTarget,
  isSharedMode,
  previewWorkerName,
  productionWorkerName,
  rehearsalWorkerName,
} from './hosting-targets.ts';

export { previewWorkerName };

export default defineConfig(({ isPreview, mode = '' }) => {
  const bootstrap =
    mode === 'bootstrap' || mode === 'bootstrap-preview' || mode === 'bootstrap-rehearsal';
  const shared = isSharedMode(mode);
  const checkpoint =
    shared && mode !== 'shared-preview' ? checkpointTarget(mode, process.env) : undefined;
  if (checkpoint && isPreview) throw new Error('Production and rehearsal cannot use Preview URLs.');
  const previewWorker = isPreview || mode === 'bootstrap-preview' || mode === 'shared-preview';
  const worker = {
    name:
      checkpoint?.worker ??
      (previewWorker
        ? previewWorkerName
        : mode === 'bootstrap-rehearsal'
          ? rehearsalWorkerName
          : productionWorkerName),
    compatibilityDate: '2026-12-05',
    workersDev: !bootstrap && !previewWorker,
    previewUrls: !bootstrap && previewWorker,
  };

  if (!shared) return { worker };

  return {
    worker: {
      ...worker,
      compatibilityDate: '2026-11-30',
      entrypoint: './worker/index.ts',
      compatibilityFlags: ['enable_ctx_exports'],
      assets: { runWorkerFirst: ['/api/*'] },
      exports: { SharedPractice: exports.durableObject({ storage: 'sqlite' }) },
      env: checkpoint?.env ?? {
        ACCESS_ISSUER: bindings.text(
          process.env.ACCESS_ISSUER ?? 'https://spelling-local.cloudflareaccess.com'
        ),
        ACCESS_AUDIENCE: bindings.text(process.env.ACCESS_AUDIENCE ?? 'local-spelling-practice'),
      },
    },
  };
});
