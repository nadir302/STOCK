import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Ensures E2E fixtures exist for the real-backend Playwright suite.
 * Safety: delegates to seed-e2e-fixtures.mjs which verifies the target DB name is exactly stockflow_test
 * and refuses otherwise. No secrets are printed.
 */
export default async function globalSetup() {
  if (!process.env.E2E_BACKEND) return;

  const here = path.dirname(fileURLToPath(import.meta.url));
  const webRoot = path.resolve(here, '..');
  const repoRoot = path.resolve(webRoot, '../..');
  const apiRoot = path.join(repoRoot, 'apps/api');
  const fixturesPath = path.join(here, '.auth', 'fixtures.json');

  // Always (re)seed when E2E_BACKEND is active to recover from integration DB recreation.
  // The seed script is idempotent-ish for fixture creation and is stockflow_test-guarded.
  execFileSync(process.execPath, ['scripts/seed-e2e-fixtures.mjs'], {
    cwd: apiRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: { ...process.env },
  });
  // Recreate the labelled synthetic demo org + its login fixtures for /ai and /assistant E2E.
  execFileSync(process.execPath, ['scripts/seed-forecast-demo.mjs'], {
    cwd: apiRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: { ...process.env },
  });

  if (!fs.existsSync(fixturesPath)) {
    throw new Error(`E2E fixtures were not created at ${fixturesPath}`);
  }
  const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
  if (fixtures?.db !== 'stockflow_test') {
    throw new Error(`E2E fixtures DB mismatch: expected stockflow_test`);
  }
  // Clear cached auth tokens so tests re-login after fixture reseed (avoids stale tokens / rate-limit bursts).
  const tokenCachePath = path.join(here, '.auth', 'token-cache.json');
  if (fs.existsSync(tokenCachePath)) fs.unlinkSync(tokenCachePath);
}
