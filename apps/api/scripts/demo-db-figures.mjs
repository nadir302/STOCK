#!/usr/bin/env node
/**
 * Read-only helper for E2E: returns demo-org stock/demand figures directly
 * from localhost:5433/stockflow_test so the /assistant answer can be compared
 * with the database. Refuses any other DB target. Never prints credentials/URLs.
 */
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../../../.env');
const env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const get = (k) => { const m = env.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim() : (process.env[k] || ''); };
const isLocalTest = (v) => {
  try {
    const u = new URL(v);
    const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.port === '5433' && db === 'stockflow_test';
  } catch { return false; }
};
const runtime = get('TEST_DATABASE_URL');
const owner = get('TEST_MIGRATION_DATABASE_URL');
if (!isLocalTest(runtime) || !isLocalTest(owner)) {
  console.error('REFUSED: test DB URLs must target localhost:5433/stockflow_test');
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: owner });
const orgSlug = 'demo-forecast-preview';
const sku = 'SKU-DEMO-001';
const warehouseCode = 'WH-DEMO';
const todayUtc = new Date().toISOString().slice(0, 10);
const yesterdayUtc = (() => {
  const d = new Date(todayUtc + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();

try {
  const org = await pool.query(`SELECT id FROM "Organization" WHERE slug=$1`, [orgSlug]);
  if (!org.rows[0]) throw new Error('demo org not found (run seed-forecast-demo.mjs)');
  const orgId = org.rows[0].id;
  const stock = await pool.query(`
    SELECT p.id AS "productId", p.sku, p.name, p."minStockLevel"::text AS "minStockLevel", p."maxStockLevel"::text AS "maxStockLevel",
           w.id AS "warehouseId", w.code AS "warehouseCode",
           COALESCE(SUM(sb."onHandQuantity"),0)::text AS "onHand",
           COALESCE(SUM(sb."reservedQuantity"),0)::text AS "reserved",
           COALESCE(SUM(sb."quarantinedQuantity"),0)::text AS "quarantined",
           (COALESCE(SUM(sb."onHandQuantity"),0)-COALESCE(SUM(sb."reservedQuantity"),0)-COALESCE(SUM(sb."quarantinedQuantity"),0))::text AS available
    FROM "Product" p
    JOIN "Warehouse" w ON w."organizationId"=p."organizationId" AND w.code=$3
    LEFT JOIN "StockBalance" sb ON sb."organizationId"=p."organizationId" AND sb."productId"=p.id AND sb."warehouseId"=w.id
    WHERE p."organizationId"=$1 AND p.sku=$2
    GROUP BY p.id, w.id
  `, [orgId, sku, warehouseCode]);
  if (!stock.rows[0]) throw new Error('demo product/warehouse not found');
  const row = stock.rows[0];
  const demand = await pool.query(`
    SELECT
      MAX(sol."requestedDate")::text AS "latestDemandDate",
      COUNT(DISTINCT sol."requestedDate")::int AS "demandDays",
      COUNT(*) FILTER (WHERE sol."requestedDate"=$4::date)::int AS "yesterdayDemandLines",
      COALESCE(SUM(sol."orderedQuantity") FILTER (WHERE sol."requestedDate"=$4::date),0)::text AS "yesterdayDemandQty"
    FROM "SalesOrderLine" sol
    JOIN "SalesOrder" so ON so."organizationId"=sol."organizationId" AND so."id"=sol."salesOrderId"
    WHERE sol."organizationId"=$1 AND sol."productId"=$2 AND sol."sourceWarehouseId"=$3
      AND so."status" NOT IN ('DRAFT','CANCELLED') AND sol."requestedDate" IS NOT NULL
  `, [orgId, row.productId, row.warehouseId, yesterdayUtc]);
  const d = demand.rows[0] || {};
  console.log(JSON.stringify({
    db: 'stockflow_test',
    orgSlug,
    sku: row.sku,
    productName: row.name,
    warehouseCode: row.warehouseCode,
    available: Number(row.available),
    onHand: Number(row.onHand),
    reserved: Number(row.reserved),
    quarantined: Number(row.quarantined),
    minStockLevel: row.minStockLevel === null ? null : Number(row.minStockLevel),
    maxStockLevel: row.maxStockLevel === null ? null : Number(row.maxStockLevel),
    todayUtc,
    yesterdayUtc,
    latestDemandDate: d.latestDemandDate ?? null,
    demandDays: d.demandDays ?? 0,
    yesterdayDemandLines: d.yesterdayDemandLines ?? 0,
    yesterdayDemandQty: Number(d.yesterdayDemandQty ?? 0),
  }));
} catch (e) {
  console.error('DB_FIGURES_FAILED ' + e.message);
  process.exit(1);
} finally {
  await pool.end();
}
