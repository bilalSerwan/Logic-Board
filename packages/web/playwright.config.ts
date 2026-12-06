import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  reporter: process.env.CI ? 'line' : 'list',
  use: { trace: 'off', viewport: { width: 1280, height: 800 } },
  outputDir: '../../test-results',
});
