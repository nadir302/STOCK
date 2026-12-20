// Development-only `prisma migrate dev` runner.
// Requires an explicit --confirm-dev flag and refuses *_test databases.
// Secrets are never logged.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

const apiRoot = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

function fail(message) {
  console.error(`[migrate-dev] refused: ${message}`);
  process.exit(1);
}

if (!args.includes('--confirm-dev')) {
  fail(
    'pass --confirm-dev to run prisma migrate dev against the development database',
  );
}

config({
  path: resolve(apiRoot, '../../.env'),
  quiet: true,
});

function parsePostgresUrl(raw, name) {
  if (!raw) fail(`${name} is required`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`${name} must be a valid PostgreSQL connection URL`);
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    fail(`${name} must use the postgresql:// scheme`);
  }
  if (!url.username || !url.password) {
    fail(`${name} must include a username and password`);
  }
  if (!url.pathname || url.pathname === '/') {
    fail(`${name} must include a database name`);
  }
  return url;
}

const rawUrl = process.env.DEV_MIGRATION_DATABASE_URL?.trim();
if (!rawUrl) {
  fail('DEV_MIGRATION_DATABASE_URL is required');
}
const devUrl = parsePostgresUrl(rawUrl, 'DEV_MIGRATION_DATABASE_URL');
const ownerRole = decodeURIComponent(devUrl.username);
const databaseName = decodeURIComponent(devUrl.pathname.slice(1));

if (ownerRole === 'stockflow_runtime') {
  fail('DEV_MIGRATION_DATABASE_URL must not use the runtime role');
}
if (/^[a-z][a-z0-9_]*_test$/.test(databaseName)) {
  fail(
    'DEV_MIGRATION_DATABASE_URL must not target a *_test database; use prepare-test-db.mjs',
  );
}

console.log(
  `[migrate-dev] target database: ${databaseName} (${devUrl.hostname}:${devUrl.port || '5432'})`,
);

const prismaCli = resolve(apiRoot, 'node_modules/prisma/build/index.js');
if (!existsSync(prismaCli)) {
  fail(`Prisma CLI entry point not found at ${prismaCli}; run pnpm install`);
}

const prismaArgs = args.filter((arg) => arg !== '--confirm-dev');
const child = spawnSync(
  process.execPath,
  [prismaCli, 'migrate', 'dev', ...prismaArgs],
  {
    cwd: apiRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      DEV_MIGRATION_DATABASE_URL: rawUrl,
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
    },
  },
);

if (child.error) {
  fail(`failed to run prisma migrate dev: ${child.error.message}`);
}
if (child.status !== 0) {
  process.exitCode = child.status ?? 1;
}
