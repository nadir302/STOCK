#!/usr/bin/env node
/**
 * Creates one ACTIVE demo user per workspace role for a single organization in
 * localhost:5433/stockflow_test ONLY. Re-runnable: resets the demo password
 * and replaces each demo user's role assignment with its intended role.
 *
 * Usage (PowerShell):
 *   $env:ROLE_DEMO_PASSWORD='choose-a-strong-password'
 *   node apps/api/scripts/seed-role-demo-users.mjs --slug=hakim123
 *
 * Safety:
 * - ROLE_DEMO_PASSWORD is required (no default).
 * - Refuses any database other than localhost:5433/stockflow_test.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hash as argon2Hash } from '@node-rs/argon2';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const envPath = path.join(repoRoot, '.env');
const envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const getEnv = (key) => {
  const fromFile = envText.match(new RegExp(`^${key}=(.*)$`, 'm'));
  return fromFile ? fromFile[1].trim() : (process.env[key] || '');
};

const slugArg = process.argv.find((arg) => arg.startsWith('--slug='));
const slug = (slugArg ? slugArg.slice('--slug='.length) : process.env.ROLE_DEMO_ORG_SLUG || '').trim();
if (!slug) {
  console.error('Usage: node apps/api/scripts/seed-role-demo-users.mjs --slug=<organization-slug>');
  process.exit(2);
}

const password = process.env.ROLE_DEMO_PASSWORD || '';
if (password.length < 8 || password.length > 200) {
  console.error('ROLE_DEMO_PASSWORD is required and must be 8..200 characters.');
  process.exit(2);
}

const url = getEnv('TEST_MIGRATION_DATABASE_URL') || getEnv('TEST_DATABASE_URL');
let parsed;
try {
  parsed = new URL(url);
} catch {
  console.error('TEST_DATABASE_URL / TEST_MIGRATION_DATABASE_URL is missing or invalid.');
  process.exit(2);
}
const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
if (parsed.hostname !== 'localhost' || parsed.port !== '5433' || database !== 'stockflow_test') {
  console.error('Refusing: target must be localhost:5433/stockflow_test.');
  process.exit(2);
}

const ROLE_USERS = [
  { code: 'MANAGER', localPart: 'manager', displayName: 'Manager Démo' },
  { code: 'MAGASINIER', localPart: 'magasinier', displayName: 'Magasinier Démo' },
  { code: 'ACHETEUR', localPart: 'acheteur', displayName: 'Acheteur Démo' },
  { code: 'COMMERCIAL', localPart: 'commercial', displayName: 'Commercial Démo' },
  { code: 'PRODUCTION_QUALITE', localPart: 'production', displayName: 'Production Qualité Démo' },
  { code: 'VIEWER', localPart: 'viewer', displayName: 'Viewer Démo' },
  { code: 'INVOICE_APPROVER', localPart: 'factures', displayName: 'Factures Démo' },
];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const org = (await client.query('SELECT id, slug FROM "Organization" WHERE slug=$1', [slug])).rows[0];
  if (!org) throw new Error(`Organization not found: ${slug}`);

  const passwordHash = await argon2Hash(password, {
    algorithm: 2,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });

  console.log(`Seeding role demo users for ${org.slug} (${org.id})`);
  for (const spec of ROLE_USERS) {
    const role = (await client.query(
      'SELECT id FROM "Role" WHERE "organizationId"=$1 AND code=$2',
      [org.id, spec.code],
    )).rows[0];
    if (!role) throw new Error(`Missing role ${spec.code}; run the workspace role provisioning first.`);

    const email = `${spec.localPart}@${slug}.local`;
    const user = (await client.query(`
      INSERT INTO "AppUser"
        ("organizationId", email, "displayName", "passwordHash", status, "failedLoginAttempts", "lockedUntil")
      VALUES ($1, $2, $3, $4, 'ACTIVE', 0, NULL)
      ON CONFLICT ("organizationId", email) DO UPDATE SET
        "displayName" = EXCLUDED."displayName",
        "passwordHash" = EXCLUDED."passwordHash",
        status = 'ACTIVE',
        "failedLoginAttempts" = 0,
        "lockedUntil" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
      RETURNING id
    `, [org.id, email, spec.displayName, passwordHash])).rows[0];

    await client.query('DELETE FROM "UserRole" WHERE "organizationId"=$1 AND "userId"=$2', [org.id, user.id]);
    await client.query(
      'INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3)',
      [org.id, user.id, role.id],
    );
    console.log(`ok ${spec.code.padEnd(20)} ${email}`);
  }
  console.log(`DONE ${ROLE_USERS.length} users. Password was set from ROLE_DEMO_PASSWORD (not printed).`);
} finally {
  await client.end();
}
