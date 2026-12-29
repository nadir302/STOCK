#!/usr/bin/env node
/**
 * Seeds LABELLED SYNTHETIC DEMO data for forecast preview into localhost:5433/stockflow_test ONLY.
 * Re-runnable: removes previous demo org (demo-forecast-preview) then recreates it.
 * Also creates an ACTIVE demo-organisation user with all permissions and writes
 * login fixtures to apps/web/e2e/.auth/demo-forecast.json (gitignored; never printed).
 * No production/shared DB. No secrets printed.
 */
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { fileURLToPath } from 'url';
import { hash as argon2Hash } from '@node-rs/argon2';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../../../.env');
const env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const get = (k) => { const m = env.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim() : (process.env[k] || ''); };
const url = get('TEST_MIGRATION_DATABASE_URL') || get('TEST_DATABASE_URL'); // owner URL needed for seed inserts
const mig = get('TEST_MIGRATION_DATABASE_URL');
const runtime = get('TEST_DATABASE_URL');
const ok = (v) => {
  try {
    const u = new URL(v);
    const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.port === '5433' && db === 'stockflow_test';
  } catch { return false; }
};
if (!ok(url) || !ok(mig) || !ok(runtime)) {
  console.error('REFUSED: TEST_DATABASE_URL/TEST_MIGRATION_DATABASE_URL must target localhost:5433/stockflow_test');
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: url });
const client = await pool.connect();
const ids = {
  org: '11111111-1111-4111-8111-111111111111',
  user: '22222222-2222-4222-8222-222222222222',
  role: '33333333-3333-4333-8333-333333333333',
  unit: '44444444-4444-4444-8444-444444444444',
  site: '55555555-5555-4555-8555-555555555550',
  wh: '55555555-5555-4555-8555-555555555555',
  zone: '55555555-5555-4555-8555-555555555556',
  loc: '66666666-6666-4666-8666-666666666666',
  product: '77777777-7777-4777-8777-777777777777',
  customer: '88888888-8888-4888-8888-888888888888',
};
const orgSlug = 'demo-forecast-preview';
const email = 'demo@example.test';
const password = 'Demo!' + randomBytes(9).toString('base64url') + 'aA1';
const passwordHash = await argon2Hash(password, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
try {
  await client.query('BEGIN');
  const org = await client.query(`SELECT id FROM "Organization" WHERE slug=$1`, [orgSlug]);
  if (org.rows[0]) {
    const id = org.rows[0].id;
    await client.query(`DELETE FROM "ForecastPoint" WHERE "forecastRunId" IN (SELECT id FROM "ForecastRun" WHERE "organizationId"=$1)`, [id]);
    await client.query(`DELETE FROM "ForecastRun" WHERE "organizationId"=$1`, [id]);
    for (const t of ['StockMovementLine','StockMovement','StockBalance','InventoryReservation','SalesOrderLine','SalesOrder','PurchaseOrderLine','PurchaseOrder','GoodsReceiptLine','GoodsReceipt','ProductLot','Customer','Product','StorageLocation','WarehouseZone','Warehouse','Site','UnitOfMeasure','RolePermission','UserRole','RefreshToken','AuditLog','AppUser','Role','OrganizationSettings','Organization']) {
      const exists = await client.query(`SELECT to_regclass($1) as t`, [`public."${t}"`]);
      if (!exists.rows[0]?.t) continue;
      const cols = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, [t]);
      const names = cols.rows.map(r=>r.column_name);
      if (names.includes('organizationId')) await client.query(`DELETE FROM "${t}" WHERE "organizationId"=$1`, [id]);
      else if (t==='Organization') await client.query(`DELETE FROM "Organization" WHERE id=$1`, [id]);
    }
  }

  await client.query(`INSERT INTO "Organization" (id, name, slug, status) VALUES ($1,'SYNTHETIC DEMO Forecast Org',$2,'ACTIVE') ON CONFLICT (id) DO NOTHING`, [ids.org, orgSlug]);
  await client.query(`INSERT INTO "OrganizationSettings" ("organizationId") VALUES ($1) ON CONFLICT DO NOTHING`, [ids.org]);
  await client.query(`INSERT INTO "AppUser" (id, "organizationId", email, "displayName", status, "passwordHash") VALUES ($1,$2,$3,'Demo User (synthetic)','ACTIVE',$4) ON CONFLICT (id) DO NOTHING`, [ids.user, ids.org, email, passwordHash]);
  await client.query(`INSERT INTO "Role" (id, "organizationId", name, code) VALUES ($1,$2,'Demo Admin','DEMO_ADMIN') ON CONFLICT (id) DO NOTHING`, [ids.role, ids.org]);
  await client.query(`INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ids.org, ids.user, ids.role]);
  const permissions = await client.query(`SELECT code FROM "Permission" ORDER BY code`);
  for (const r of permissions.rows) {
    await client.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ids.org, ids.role, r.code]);
  }
  await client.query(`INSERT INTO "UnitOfMeasure" (id, "organizationId", code, name) VALUES ($1,$2,'EA','Each') ON CONFLICT (id) DO NOTHING`, [ids.unit, ids.org]);
  await client.query(`INSERT INTO "Site" (id, "organizationId", code, name, type, status) VALUES ($1,$2,'SITE-DEMO','Synthetic Demo Site','DISTRIBUTION_CENTER','ACTIVE') ON CONFLICT (id) DO NOTHING`, [ids.site, ids.org]);
  await client.query(`INSERT INTO "Warehouse" (id, "organizationId", "siteId", code, name, status) VALUES ($1,$2,$3,'WH-DEMO','Synthetic Demo Warehouse','ACTIVE') ON CONFLICT (id) DO NOTHING`, [ids.wh, ids.org, ids.site]);
  await client.query(`INSERT INTO "WarehouseZone" (id, "organizationId", "warehouseId", code, name) VALUES ($1,$2,$3,'ZONE-DEMO','Default Zone') ON CONFLICT (id) DO NOTHING`, [ids.zone, ids.org, ids.wh]);
  await client.query(`INSERT INTO "StorageLocation" (id, "organizationId", "warehouseId", "warehouseZoneId", code, name, "locationType", status) VALUES ($1,$2,$3,$4,'LOC-DEMO','Default Location','STORAGE','ACTIVE') ON CONFLICT (id) DO NOTHING`, [ids.loc, ids.org, ids.wh, ids.zone]);
  await client.query(`INSERT INTO "Product" (id, "organizationId", sku, name, status, "productType", "baseUnitId", "minStockLevel", "maxStockLevel") VALUES ($1,$2,'SKU-DEMO-001','SYNTHETIC Demo Product','ACTIVE','FINISHED_GOOD',$3,10,50) ON CONFLICT (id) DO NOTHING`, [ids.product, ids.org, ids.unit]);
  await client.query(`INSERT INTO "Customer" (id, "organizationId", code, name, status) VALUES ($1,$2,'CUST-DEMO','Synthetic Demo Customer','ACTIVE') ON CONFLICT (id) DO NOTHING`, [ids.customer, ids.org]);

  const sb = await client.query(`SELECT to_regclass('public."StockBalance"') as t`);
  if (sb.rows[0].t) {
    await client.query(`DELETE FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2 AND "warehouseId"=$3`, [ids.org, ids.product, ids.wh]);
    await client.query(`INSERT INTO "StockBalance" (id, "organizationId", "productId", "warehouseId", "storageLocationId", "onHandQuantity", "reservedQuantity", "quarantinedQuantity") VALUES (gen_random_uuid(),$1,$2,$3,$4,12,0,0)`, [ids.org, ids.product, ids.wh, ids.loc]);
  }

  // Demand dates are relative to today (UTC date) and end yesterday, so the demo
  // never shows stale history or a past stock-out date.
  const todayUtc = new Date().toISOString().slice(0, 10);
  const shiftDate = (days) => {
    const d = new Date(todayUtc + 'T00:00:00.000Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  for (let i = 40; i >= 1; i--) {
    // i=40 -> today-40, i=1 -> yesterday
    const dateStr = shiftDate(-i);
    const soId = `aaaaaaaa-aaaa-4aaa-8aaa-${String(1000+i).padStart(12,'0')}`;
    const solId = `bbbbbbbb-bbbb-4bbb-8bbb-${String(1000+i).padStart(12,'0')}`;
    const qty = (i % 7 === 0) ? 8 : 5;
    await client.query(`INSERT INTO "SalesOrder" (id, "organizationId", "soNumber", "customerId", status, "createdByUserId") VALUES ($1,$2,$3,$4,'APPROVED',$5) ON CONFLICT (id) DO NOTHING`, [soId, ids.org, `SO-DEMO-${i}`, ids.customer, ids.user]);
    await client.query(`INSERT INTO "SalesOrderLine" (id, "organizationId", "salesOrderId", "productId", "baseUnitId", "sourceWarehouseId", "sourceStorageLocationId", "lineNo", "orderedQuantity", "requestedDate") VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9::date) ON CONFLICT (id) DO NOTHING`, [solId, ids.org, soId, ids.product, ids.unit, ids.wh, ids.loc, qty, dateStr]);
  }

  await client.query('COMMIT');

  const authDir = path.resolve(__dirname, '../../web/e2e/.auth');
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.resolve(authDir, 'demo-forecast.json'), JSON.stringify({
    db: 'stockflow_test',
    orgSlug,
    email,
    password,
    productSku: 'SKU-DEMO-001',
    warehouseCode: 'WH-DEMO',
    productId: ids.product,
    warehouseId: ids.wh,
  }, null, 2), 'utf8');

  console.log(JSON.stringify({
    ok: true,
    label: 'SYNTHETIC_DEMO_DATA',
    orgSlug,
    productSku: 'SKU-DEMO-001',
    warehouse: 'WH-DEMO',
    datedDemandDays: 40,
    demandStartDate: shiftDate(-40),
    demandEndDate: shiftDate(-1),
    permissionsGranted: permissions.rows.length,
    loginFixtures: 'apps/web/e2e/.auth/demo-forecast.json (gitignored, credentials not printed)',
    note: 'Synthetic demo data for local preview only. Re-run script to recreate.',
  }));
} catch (e) {
  await client.query('ROLLBACK');
  console.error('SEED_FAILED ' + e.message);
  process.exit(1);
} finally {
  client.release();
  await pool.end();
}
