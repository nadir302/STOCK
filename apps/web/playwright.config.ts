import { defineConfig } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://localhost:5174';
const parsedBaseURL = new URL(baseURL);
const isLocalBaseURL = parsedBaseURL.hostname === 'localhost' || parsedBaseURL.hostname === '127.0.0.1';
// Start/reuse the Vite dev server whenever the target is local. E2E_BASE_URL may
// still be supplied to select the port, but it must not disable the managed
// webServer: without this, the documented E2E command fails with
// ERR_CONNECTION_REFUSED whenever no external Vite process is already running.
// reuseExistingServer avoids duplicate Vite processes while strictPort stays on.
const webServers: any[] = [];
if (isLocalBaseURL && process.env.E2E_BACKEND) {
  // Start the real NestJS API against verified localhost:5433/stockflow_test only.
  webServers.push({
    command: 'node e2e/start-local-api.mjs',
    url: process.env.E2E_API_URL || 'http://localhost:3000/api/v1/health',
    reuseExistingServer: false,
    timeout: 180_000,
    env: { ...process.env },
  });
}
if (isLocalBaseURL) {
  webServers.push({
    command: `pnpm dev --port ${parsedBaseURL.port || '5174'} --strictPort`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      ...process.env,
      VITE_API_PROXY_TARGET: process.env.VITE_API_PROXY_TARGET || 'http://localhost:3000',
    },
  });
}
const webServer = webServers.length > 0 ? webServers : undefined;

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
  webServer,
});
