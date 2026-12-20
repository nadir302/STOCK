// Recreates the isolated integration-test database and applies all migrations
// as the owner/migration role. Refuses to drop any database whose name does not
// end with _test.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import pg from 'pg';

const { Client } = pg;
const RUNTIME_ROLE = 'stockflow_runtime';
const apiRoot = resolve(import.meta.dirname, '..');

config({
  path: resolve(apiRoot, '../../.env'),
  quiet: true,
});

function fail(message) {
  throw new Error(message);
}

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

async function main() {
  const testOwnerUrl = parsePostgresUrl(
    process.env.TEST_MIGRATION_DATABASE_URL,
    'TEST_MIGRATION_DATABASE_URL',
  );
  const databaseName = decodeURIComponent(testOwnerUrl.pathname.slice(1));
  if (!/^[a-z][a-z0-9_]*_test$/.test(databaseName)) {
    fail('Refusing to recreate a database whose name does not end in _test');
  }

  const maintenanceUrl = new URL(testOwnerUrl.toString());
  maintenanceUrl.pathname = '/postgres';
  maintenanceUrl.searchParams.delete('schema');
  testOwnerUrl.searchParams.delete('schema');

  const ownerRole = decodeURIComponent(testOwnerUrl.username);
  if (ownerRole === RUNTIME_ROLE) {
    fail('TEST_MIGRATION_DATABASE_URL must not use the runtime role');
  }

  const admin = new Client({ connectionString: maintenanceUrl.toString() });
  await admin.connect();
  try {
    const runtime = await admin.query(
      'SELECT 1 FROM pg_roles WHERE rolname = $1',
      [RUNTIME_ROLE],
    );
    if (runtime.rowCount === 0) {
      fail(
        `role ${RUNTIME_ROLE} does not exist; run db:bootstrap-roles before preparing the test database`,
      );
    }

    await admin.query(
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [databaseName],
    );

    const drop = await admin.query(
      'SELECT format(\'DROP DATABASE IF EXISTS %I\', $1::text) AS sql',
      [databaseName],
    );
    await admin.query(drop.rows[0].sql);

    const create = await admin.query(
      'SELECT format(\'CREATE DATABASE %I OWNER %I TEMPLATE template0\', $1::text, $2::text) AS sql',
      [databaseName, ownerRole],
    );
    await admin.query(create.rows[0].sql);

    const grant = await admin.query(
      'SELECT format(\'GRANT CONNECT ON DATABASE %I TO %I\', $1::text, $2::text) AS sql',
      [databaseName, RUNTIME_ROLE],
    );
    await admin.query(grant.rows[0].sql);
    console.log(
      `[prepare-test-db] recreated database ${databaseName} owned by ${ownerRole}`,
    );
  } finally {
    await admin.end();
  }

  const prismaCli = resolve(apiRoot, 'node_modules/prisma/build/index.js');
  if (!existsSync(prismaCli)) {
    fail(`Prisma CLI entry point not found at ${prismaCli}; run pnpm install`);
  }
  const generate = spawnSync(
    process.execPath,
    [prismaCli, 'generate'],
    {
      cwd: apiRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        DEV_MIGRATION_DATABASE_URL: process.env.TEST_MIGRATION_DATABASE_URL,
        PRISMA_HIDE_UPDATE_MESSAGE: '1',
      },
    },
  );
  if (generate.error) {
    fail(`failed to run prisma generate: ${generate.error.message}`);
  }
  if (generate.status !== 0) {
    fail(`prisma generate exited with code ${generate.status}`);
  }
  console.log(
    `[prepare-test-db] applying migrations to database ${databaseName} via TEST_MIGRATION_DATABASE_URL`,
  );
  const deploy = spawnSync(
    process.execPath,
    [prismaCli, 'migrate', 'deploy'],
    {
      cwd: apiRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        DEV_MIGRATION_DATABASE_URL: process.env.TEST_MIGRATION_DATABASE_URL,
        PRISMA_HIDE_UPDATE_MESSAGE: '1',
      },
    },
  );
  if (deploy.error) {
    fail(`failed to run prisma migrate deploy: ${deploy.error.message}`);
  }
  if (deploy.status !== 0) {
    fail(`prisma migrate deploy exited with code ${deploy.status}`);
  }
  console.log('[prepare-test-db] migrations applied to test database');
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[prepare-test-db] failed: ${message}`);
  process.exitCode = 1;
});
