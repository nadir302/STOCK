import { defineConfig } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://localhost:5174';
const useExternalServer = !!process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: 0,
  workers: process.env.E2E_BACKEND ? 1 : undefined,
  globalSetup: process.env.E2E_BACKEND ? './e2e/global-setup.ts' : undefined,
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  webServer: useExternalServer ? undefined : {
    command: process.env.E2E_BACKEND
      ? 'pnpm dev --port 5174 --strictPort'
      : 'pnpm dev --port 5174 --strictPort',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      ...process.env,
      VITE_API_PROXY_TARGET: process.env.VITE_API_PROXY_TARGET || 'http://localhost:3101',
    },
  },
});
