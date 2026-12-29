import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import pg from 'pg';
import { hash as argon2Hash } from '@node-rs/argon2';

const { Client } = pg;
const apiRoot = resolve(import.meta.dirname, '..');
const webAuthDir = resolve(apiRoot, '../web/e2e/.auth');
const outFile = resolve(webAuthDir, 'fixtures.json');

config({ path: resolve(apiRoot, '../../.env'), quiet: true });

function fail(msg) { console.error('[seed-e2e] ABORT:', msg); process.exit(2); }
function parseDb(urlRaw, name) {
  if (!urlRaw) fail(`${name} is required`);
  let u; try { u = new URL(urlRaw); } catch { fail(`${name} invalid URL`); }
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (db !== 'stockflow_test') fail(`${name} must point to stockflow_test (got ${db})`);
  return { u, db };
}

const mig = parseDb(process.env.TEST_MIGRATION_DATABASE_URL, 'TEST_MIGRATION_DATABASE_URL');
const rt = parseDb(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL');
console.log('[seed-e2e] TEST_MIGRATION_DATABASE_URL dbname=' + mig.db);
console.log('[seed-e2e] TEST_DATABASE_URL dbname=' + rt.db);

const password = 'E2e!' + randomBytes(9).toString('base64url') + 'aA1';
const passwordHash = await argon2Hash(password);

const client = new Client({ connectionString: rt.u.toString() });
await client.connect();
try {
  const stamp = Date.now().toString(36);
  const stampCode = stamp.toUpperCase();
  const orgA = { id: randomUUID(), slug: `e2e-a-${stamp}`, name: `E2E A ${stampCode}` };
  const orgB = { id: randomUUID(), slug: `e2e-b-${stamp}`, name: `E2E B ${stampCode}` };
  const adminPerms = (await client.query(`SELECT code FROM "Permission"`)).rows.map(r => r.code);
  for (const org of [orgA, orgB]) {
    await client.query(`INSERT INTO "Organization" ("id","name","slug","status") VALUES ($1,$2,$3,'ACTIVE') ON CONFLICT DO NOTHING`, [org.id, org.name, org.slug]);
    await client.query(`INSERT INTO "OrganizationSettings" ("organizationId") VALUES ($1) ON CONFLICT ("organizationId") DO NOTHING`, [org.id]);
    const siteId = randomUUID();
    await client.query(`INSERT INTO "Site" ("id","organizationId","code","name","type","status") VALUES ($1,$2,$3,$4,'FACTORY','ACTIVE')`, [siteId, org.id, `S${stampCode}`, `E2E Site ${stampCode}`]);
    org.siteId = siteId;
    const roleId = randomUUID();
    await client.query(`INSERT INTO "Role" ("id","organizationId","code","name","isSystemRole") VALUES ($1,$2,$3,$4,false)`, [roleId, org.id, `E2E_ADMIN_${stampCode}`, `E2E Admin ${stampCode}`]);
    for (const code of adminPerms) {
      await client.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org.id, roleId, code]);
    }
    const userId = randomUUID();
    const email = `e2e-admin-${org.slug}@example.test`;
    await client.query(`INSERT INTO "AppUser" ("id","organizationId","email","passwordHash","displayName","status") VALUES ($1,$2,$3,$4,$5,'ACTIVE')`, [userId, org.id, email, passwordHash, 'E2E Admin']);
    await client.query(`INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org.id, userId, roleId]);
    const userId2 = randomUUID();
    const email2 = `e2e-admin2-${org.slug}@example.test`;
    await client.query(`INSERT INTO "AppUser" ("id","organizationId","email","passwordHash","displayName","status") VALUES ($1,$2,$3,$4,$5,'ACTIVE')`, [userId2, org.id, email2, passwordHash, 'E2E Admin 2']);
    await client.query(`INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org.id, userId2, roleId]);
    org.userId = userId; org.email = email; org.roleId = roleId; org.email2 = email2;
  }
  if (!existsSync(webAuthDir)) mkdirSync(webAuthDir, { recursive: true });
  const payload = { createdAt: new Date().toISOString(), db: rt.db, password, orgA: { slug: orgA.slug, email: orgA.email, email2: orgA.email2, organizationId: orgA.id, siteId: orgA.siteId }, orgB: { slug: orgB.slug, email: orgB.email, email2: orgB.email2, organizationId: orgB.id, siteId: orgB.siteId } };
  writeFileSync(outFile, JSON.stringify(payload, null, 2), { encoding: 'utf-8' });
  console.log('[seed-e2e] fixtures written to apps/web/e2e/.auth/fixtures.json (gitignored)');
  console.log('[seed-e2e] orgA slug=' + orgA.slug);
  console.log('[seed-e2e] orgB slug=' + orgB.slug);
} finally {
  await client.end();
}
