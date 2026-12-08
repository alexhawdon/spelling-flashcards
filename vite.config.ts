import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const sharedPractice = mode === 'shared-preview' || mode === 'shared-production';
  return {
    define: { __SHARED_PRACTICE__: sharedPractice },
    plugins: sharedPractice ? cloudflare() : [],
  };
});
