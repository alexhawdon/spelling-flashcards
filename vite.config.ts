import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';
import { isSharedMode } from './hosting-targets.ts';

export default defineConfig(({ mode }) => {
  const sharedPractice = isSharedMode(mode);
  return {
    define: { __SHARED_PRACTICE__: sharedPractice },
    plugins: sharedPractice ? cloudflare() : [],
  };
});
