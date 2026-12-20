// Creates or updates the non-owner runtime PostgreSQL role and grants it
// CONNECT on the application database. Run as the migration/owner role before
// applying migrations. Secrets are never logged.
import { resolve } from 'node:path';
import { config } from 'dotenv';
import pg from 'pg';

const { Client } = pg;
const RUNTIME_ROLE = 'stockflow_runtime';

config({
  path: resolve(import.meta.dirname, '../../../.env'),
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
  const ownerUrl = parsePostgresUrl(
    process.env.DEV_MIGRATION_DATABASE_URL,
    'DEV_MIGRATION_DATABASE_URL',
  );
  const runtimePassword = process.env.RUNTIME_DB_PASSWORD?.trim();
  if (!runtimePassword || runtimePassword.length < 12) {
    fail('RUNTIME_DB_PASSWORD must be at least 12 characters');
  }

  const ownerRole = decodeURIComponent(ownerUrl.username);
  const databaseName = decodeURIComponent(ownerUrl.pathname.slice(1));
  if (ownerRole === RUNTIME_ROLE) {
    fail('DEV_MIGRATION_DATABASE_URL must not use the runtime role');
  }

  ownerUrl.searchParams.delete('schema');
  const client = new Client({ connectionString: ownerUrl.toString() });
  await client.connect();
  try {
    const existing = await client.query(
      'SELECT 1 FROM pg_roles WHERE rolname = $1',
      [RUNTIME_ROLE],
    );
    const verb = existing.rowCount === 0 ? 'CREATE' : 'ALTER';
    const statement = await client.query(
      `SELECT format(
        '${verb} ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
        $1::text,
        $2::text
      ) AS sql`,
      [RUNTIME_ROLE, runtimePassword],
    );
    await client.query(statement.rows[0].sql);

    // The runtime role only receives CONNECT on the database here. Table and
    // schema privileges are granted by reviewed migration SQL.
    const revokeDb = await client.query(
      'SELECT format(\'REVOKE ALL ON DATABASE %I FROM %I\', $1::text, $2::text) AS sql',
      [databaseName, RUNTIME_ROLE],
    );
    await client.query(revokeDb.rows[0].sql);
    const grantConnect = await client.query(
      'SELECT format(\'GRANT CONNECT ON DATABASE %I TO %I\', $1::text, $2::text) AS sql',
      [databaseName, RUNTIME_ROLE],
    );
    await client.query(grantConnect.rows[0].sql);

    const attributes = await client.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin
       FROM pg_roles WHERE rolname = $1`,
      [RUNTIME_ROLE],
    );
    console.log(
      `[db:bootstrap-roles] role ${RUNTIME_ROLE} is ready (${verb.toLowerCase()}) on database ${databaseName}; attributes=${JSON.stringify(attributes.rows[0])}`,
    );
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[db:bootstrap-roles] failed: ${message}`);
  process.exitCode = 1;
});
