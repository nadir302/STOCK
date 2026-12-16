import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import pg from 'pg';

const { Pool } = pg;
const apiRoot = resolve(import.meta.dirname, '..');
config({ path: resolve(apiRoot, '../../.env'), quiet: true });

function must(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}
function hash(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function setup(runtime, owner) {
  const orgId = randomUUID();
  const slug = `bench-${orgId.slice(0, 8)}`;
  await owner.query(`INSERT INTO "Organization" ("id","name","slug","status") VALUES ($1,$2,$3,'ACTIVE')`, [orgId, `Bench ${slug}`, slug]);
  const userId = randomUUID();
  await owner.query(
    `INSERT INTO "AppUser" ("id","organizationId","email","displayName","status","passwordHash") VALUES ($1,$2,$3,$4,'ACTIVE',$5)`,
    [userId, orgId, `${slug}@local.test`, 'Bench Actor', '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$c29tZWhhc2hzb21laGFzaHNvbWVoYXNo'],
  );
  const roleId = randomUUID();
  await owner.query(`INSERT INTO "Role" ("id","organizationId","name","code","isSystemRole") VALUES ($1,$2,$3,$4,false)`, [roleId, orgId, 'Bench Role', `BENCH_${orgId.slice(0, 8).toUpperCase()}`]);
  for (const code of ['inventory.create_movement', 'inventory.manage_reservations', 'inventory.read']) {
    await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [orgId, roleId, code]);
  }
  await owner.query(`INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3)`, [orgId, userId, roleId]);

  const unitId = randomUUID();
  await owner.query(`INSERT INTO "UnitOfMeasure" ("id","organizationId","name","code") VALUES ($1,$2,$3,$4)`, [unitId, orgId, 'Each', `EA${orgId.slice(0, 4).toUpperCase()}`]);
  const productId = randomUUID();
  await owner.query(`INSERT INTO "Product" ("id","organizationId","name","sku","productType","baseUnitId","status") VALUES ($1,$2,$3,$4,'FINISHED_GOOD',$5,'ACTIVE')`, [productId, orgId, 'Bench Product', `SKU-${orgId.slice(0, 8).toUpperCase()}`, unitId]);
  const siteId = randomUUID();
  await owner.query(`INSERT INTO "Site" ("id","organizationId","name","code","type","status") VALUES ($1,$2,$3,$4,'FACTORY','ACTIVE')`, [siteId, orgId, 'Bench Site', `S-${orgId.slice(0, 6).toUpperCase()}`]);
  const whId = randomUUID();
  await owner.query(`INSERT INTO "Warehouse" ("id","organizationId","siteId","name","code","status") VALUES ($1,$2,$3,$4,$5,'ACTIVE')`, [whId, orgId, siteId, 'Bench WH', `W-${orgId.slice(0, 6).toUpperCase()}`]);
  const zone = await owner.query(`SELECT "id" FROM "WarehouseZone" WHERE "organizationId"=$1 AND "warehouseId"=$2 AND "code"='DEFAULT'`, [orgId, whId]);
  const zoneId = zone.rows[0].id;
  const locId = randomUUID();
  await owner.query(`INSERT INTO "StorageLocation" ("id","organizationId","warehouseId","warehouseZoneId","name","code","locationType","status") VALUES ($1,$2,$3,$4,$5,$6,'STORAGE','ACTIVE')`, [locId, orgId, whId, zoneId, 'Bench Loc', `L-${orgId.slice(0, 6).toUpperCase()}`]);
  return { orgId, userId, productId, unitId, whId, locId };
}

async function postReceipt(runtime, f, key, qty = 1) {
  const payload = { key, qty, productId: f.productId, loc: f.locId };
  const res = await runtime.query(
    `SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",$5,$6,NULL,NULL,NULL,$7,$8,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL) AS id`,
    [f.orgId, f.userId, key, hash(payload), qty, f.productId, f.whId, f.locId],
  );
  return res.rows[0].id;
}

async function bench(name, fn) {
  const t0 = performance.now();
  const result = await fn();
  const ms = performance.now() - t0;
  return { name, ms, ...result };
}

async function main() {
  const runtime = new Pool({ connectionString: must('TEST_DATABASE_URL') });
  const owner = new Pool({ connectionString: must('TEST_MIGRATION_DATABASE_URL') });
  try {
    const f = await setup(runtime, owner);

    const singleN = 200;
    const single = await bench('single-key sequential receipts (same balance key)', async () => {
      for (let i = 0; i < singleN; i++) await postReceipt(runtime, f, `single-${i}`, 1);
      return { ops: singleN };
    });

    const parallelN = 100;
    const products = [];
    for (let i = 0; i < parallelN; i++) {
      const pid = randomUUID();
      await owner.query(`INSERT INTO "Product" ("id","organizationId","name","sku","productType","baseUnitId","status") VALUES ($1,$2,$3,$4,'FINISHED_GOOD',$5,'ACTIVE')`, [pid, f.orgId, `P${i}`, `SKU-P-${i}-${f.orgId.slice(0, 4).toUpperCase()}`, f.unitId]);
      products.push(pid);
    }
    const many = await bench('many-keys parallel receipts (distinct product keys)', async () => {
      await Promise.all(products.map((pid, i) => {
        const key = `many-${i}`;
        const payload = { key, pid };
        return runtime.query(
          `SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",1,$5,NULL,NULL,NULL,$6,$7,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`,
          [f.orgId, f.userId, key, hash(payload), pid, f.whId, f.locId],
        );
      }));
      return { ops: parallelN };
    });

    const components = [];
    for (let i = 0; i < 5; i++) {
      const pid = randomUUID();
      await owner.query(`INSERT INTO "Product" ("id","organizationId","name","sku","productType","baseUnitId","status") VALUES ($1,$2,$3,$4,'RAW_MATERIAL',$5,'ACTIVE')`, [pid, f.orgId, `C${i}`, `SKU-C-${i}-${f.orgId.slice(0, 4).toUpperCase()}`, f.unitId]);
      const key = `seed-c-${i}`;
      await runtime.query(`SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",1000,$5,NULL,NULL,NULL,$6,$7,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`, [f.orgId, f.userId, key, hash({ key, pid }), pid, f.whId, f.locId]);
      components.push(pid);
    }
    const outputs = [];
    for (let i = 0; i < 2; i++) {
      const pid = randomUUID();
      await owner.query(`INSERT INTO "Product" ("id","organizationId","name","sku","productType","baseUnitId","status") VALUES ($1,$2,$3,$4,'FINISHED_GOOD',$5,'ACTIVE')`, [pid, f.orgId, `O${i}`, `SKU-O-${i}-${f.orgId.slice(0, 4).toUpperCase()}`, f.unitId]);
      outputs.push(pid);
    }
    const prodN = 50;
    const prod = await bench('production runs (5 consumptions + 2 outputs each)', async () => {
      for (let i = 0; i < prodN; i++) {
        const k = `prod-${i}`;
        const consumptions = components.map((pid) => ({ quantity: 1, productId: pid, sourceWarehouseId: f.whId, sourceLocationId: f.locId }));
        const outs = outputs.map((pid) => ({ quantity: 1, productId: pid, destinationWarehouseId: f.whId, destinationLocationId: f.locId }));
        await runtime.query(`SELECT public."post_production"($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`, [f.orgId, f.userId, k, hash({ k, consumptions, outs }), randomUUID(), JSON.stringify(consumptions), JSON.stringify(outs)]);
      }
      return { ops: prodN, legsPerOp: 7 };
    });

    const fmt = (r) => ({ name: r.name, ops: r.ops, totalMs: Number(r.ms.toFixed(1)), msPerOp: Number((r.ms / r.ops).toFixed(2)), opsPerSec: Number((r.ops / (r.ms / 1000)).toFixed(1)), ...(r.legsPerOp ? { legsPerOp: r.legsPerOp, legsPerSec: Number(((r.ops * r.legsPerOp) / (r.ms / 1000)).toFixed(1)) } : {}) });
    console.log(JSON.stringify({
      note: 'Local laptop Docker PostgreSQL benchmark; not a pass/fail test; not a production performance claim.',
      env: { db: 'local docker postgres:18.7-alpine (stockflow_test, localhost:5433)', node: process.version },
      results: [fmt(single), fmt(many), fmt(prod)],
    }, null, 2));
  } finally {
    await runtime.end();
    await owner.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
