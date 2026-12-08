import { defineConfig } from '@playwright/test';
import config from './playwright.config';

export default defineConfig({
  ...config,
  testMatch: ['shared-practice.spec.ts', 'shared-word-list.spec.ts'],
  testIgnore: [],
  webServer: undefined,
  use: undefined,
});
