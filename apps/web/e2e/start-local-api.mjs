#!/usr/bin/env node
/**
 * Playwright webServer helper: verifies the local test DB URLs, then starts the
 * real NestJS API (package script "start": nest start) with DATABASE_URL set
 * only for this child process. Never prints credentials/URLs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const envPath = path.join(repoRoot, '.env');
const envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const get = (k) => {
  const m = envText.match(new RegExp('^' + k + '=(.*)$', 'm'));
  return m ? m[1].trim() : (process.env[k] || '');
};
const isLocalTestUrl = (v) => {
  try {
    const u = new URL(v);
    const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.port === '5433' && db === 'stockflow_test';
  } catch { return false; }
};
const testUrl = get('TEST_DATABASE_URL');
const migUrl = get('TEST_MIGRATION_DATABASE_URL');
if (!isLocalTestUrl(testUrl) || !isLocalTestUrl(migUrl)) {
  console.error('[e2e-api] REFUSED: test DB URLs must target localhost:5433/stockflow_test');
  process.exit(2);
}

const childEnv = {
  ...process.env,
  DATABASE_URL: testUrl,
  API_PORT: process.env.API_PORT || '3000',
  // Local CPU Ollama can exceed the 15s default on a cold/real prompt.
  OLLAMA_TIMEOUT_MS: process.env.OLLAMA_TIMEOUT_MS || '60000',
};
console.log('[e2e-api] verified test DB target (localhost:5433/stockflow_test); starting @stockflow/api start');
const child = spawn('pnpm', ['--filter', '@stockflow/api', 'start'], {
  cwd: repoRoot,
  env: childEnv,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
const shutdown = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
