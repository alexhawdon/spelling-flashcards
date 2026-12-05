import { defineConfig } from 'cf/config';

export default defineConfig(({ isPreview, mode }) => {
  const bootstrap = mode === 'bootstrap' || mode === 'bootstrap-preview';
  const previewWorker = isPreview || mode === 'bootstrap-preview';

  return {
    worker: {
      name: previewWorker ? 'spelling-flashcards-preview' : 'spelling-flashcards',
      compatibilityDate: '2026-12-05',
      workersDev: !bootstrap && !previewWorker,
      previewUrls: !bootstrap && previewWorker,
    },
  };
});
