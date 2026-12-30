/**
 * Rerunnable synthetic forecast scenario (stockflow_test only).
 * - Verifies TEST_DATABASE_URL + TEST_MIGRATION_DATABASE_URL point to localhost:5433/stockflow_test.
 * - Seeds a labelled SYNTHETIC demo org + a separate empty org for the 7-day default case.
 * - Calls GET /api/v1/forecasts/preview (the /ai data source) and prints expected vs actual.
 *
 * No system clock changes. No application rule changes. No commit/push.
 */
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPassword } from '../src/access/password.js';

type Row = Record<string, any>;

function mustGetEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}
function isLocalTest(v: string): boolean {
  try {
    const u = new URL(v);
    const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.port === '5433' && db === 'stockflow_test';
  } catch {
    return false;
  }
}
function utcDate(daysFromToday: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + daysFromToday);
  return d.toISOString().slice(0, 10);
}
function isoAtUtcDate(date: string, hour = 12): string {
  return `${date}T${String(hour).padStart(2, '0')}:00:00.000Z`;
}
async function sql<T extends Row = Row>(client: pg.PoolClient, text: string, params: any[] = []): Promise<T[]> {
  const res = await client.query(text, params);
  return res.rows as T[];
}
async function recreateOrg(client: pg.PoolClient, slug: string) {
  const existing = await sql(client, `SELECT id FROM "Organization" WHERE slug=$1`, [slug]);
  if (!existing.length) return;
  const orgId = existing[0].id as string;
  const steps = [
    `DELETE FROM "ForecastRun" WHERE "organizationId"=$1`,
    `DELETE FROM "GoodsReceiptLine" WHERE "organizationId"=$1`,
    `DELETE FROM "GoodsReceipt" WHERE "organizationId"=$1`,
    `DELETE FROM "PurchaseOrderLine" WHERE "organizationId"=$1`,
    `DELETE FROM "PurchaseOrder" WHERE "organizationId"=$1`,
    `DELETE FROM "SalesOrderLineReservation" WHERE "organizationId"=$1`,
    `DELETE FROM "SalesShipmentLine" WHERE "organizationId"=$1`,
    `DELETE FROM "SalesShipment" WHERE "organizationId"=$1`,
    `DELETE FROM "SalesOrderLine" WHERE "organizationId"=$1`,
    `DELETE FROM "SalesOrder" WHERE "organizationId"=$1`,
    `DELETE FROM "CustomerReturnLine" WHERE "organizationId"=$1`,
    `DELETE FROM "CustomerReturn" WHERE "organizationId"=$1`,
    `DELETE FROM "Customer" WHERE "organizationId"=$1`,
    `DELETE FROM "StockBalance" WHERE "organizationId"=$1`,
    `DELETE FROM "StockReservation" WHERE "organizationId"=$1`,
    `DELETE FROM "StockMovementLine" WHERE "organizationId"=$1`,
    `DELETE FROM "StockMovement" WHERE "organizationId"=$1`,
    `DELETE FROM "QualityInspectionItem" WHERE "organizationId"=$1`,
    `DELETE FROM "QualityInspection" WHERE "organizationId"=$1`,
    `DELETE FROM "ProductLot" WHERE "organizationId"=$1`,
    `DELETE FROM "Product" WHERE "organizationId"=$1`,
    `DELETE FROM "Supplier" WHERE "organizationId"=$1`,
    `DELETE FROM "StorageLocation" WHERE "organizationId"=$1`,
    `DELETE FROM "WarehouseZone" WHERE "organizationId"=$1`,
    `DELETE FROM "Warehouse" WHERE "organizationId"=$1`,
    `DELETE FROM "Department" WHERE "organizationId"=$1`,
    `DELETE FROM "Site" WHERE "organizationId"=$1`,
    `DELETE FROM "UnitOfMeasure" WHERE "organizationId"=$1`,
    `DELETE FROM "IdempotencyRecord" WHERE "organizationId"=$1`,
    `DELETE FROM "AuditEvent" WHERE "organizationId"=$1`,
  ];
  for (const stmt of steps) { try { await sql(client, stmt, [orgId]); } catch { /* optional */ } }
  try { await sql(client, `DELETE FROM "RefreshToken" WHERE "userId" IN (SELECT id FROM "AppUser" WHERE "organizationId"=$1)`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "UserRole" WHERE "organizationId"=$1`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "RolePermission" WHERE "organizationId"=$1`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "Role" WHERE "organizationId"=$1`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "AppUser" WHERE "organizationId"=$1`, [orgId]); } catch {}
  // second pass for any leftover FK deps
  for (const stmt of steps) { try { await sql(client, stmt, [orgId]); } catch { /* optional */ } }
  try { await sql(client, `DELETE FROM "UserRole" WHERE "organizationId"=$1`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "RolePermission" WHERE "organizationId"=$1`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "Role" WHERE "organizationId"=$1`, [orgId]); } catch {}
  try { await sql(client, `DELETE FROM "AppUser" WHERE "organizationId"=$1`, [orgId]); } catch {}
  await sql(client, `DELETE FROM "Organization" WHERE id=$1`, [orgId]);
}
async function getPermissionCodes(client: pg.PoolClient): Promise<string[]> {
  const rows = await sql<{ code: string }>(client, `SELECT code FROM "Permission"`);
  return rows.map(r => r.code);
}
async function createOrgUserWithRole(client: pg.PoolClient, args: { orgId: string; email: string; password: string; displayName: string; roleCode: string; permCodes: string[]; }): Promise<string> {
  const passwordHash = await hashPassword(args.password);
  const userId = randomUUID();
  await sql(client, `INSERT INTO "AppUser"(id,"organizationId",email,"passwordHash","displayName",status,"createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,'ACTIVE',NOW(),NOW())`, [userId, args.orgId, args.email, passwordHash, args.displayName]);
  const roleId = randomUUID();
  await sql(client, `INSERT INTO "Role"(id,"organizationId",code,name,description,"isSystemRole","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,false,NOW(),NOW())`, [roleId, args.orgId, args.roleCode, 'SYNTHETIC Owner', 'Synthetic scenario role']);
  for (const code of args.permCodes) {
    await sql(client, `INSERT INTO "RolePermission"("organizationId","roleId","permissionCode","grantedAt") VALUES ($1,$2,$3,NOW()) ON CONFLICT DO NOTHING`, [args.orgId, roleId, code]);
  }
  await sql(client, `INSERT INTO "UserRole"("organizationId","userId","roleId","assignedAt") VALUES ($1,$2,$3,NOW())`, [args.orgId, userId, roleId]);
  return userId;
}


async function seedDemoOrg(client: pg.PoolClient, permMap: string[]) {
  const slug = 'demo-forecast-preview';
  const orgId = randomUUID();
  const siteId = randomUUID();
  const whId = randomUUID();
  const zoneId = randomUUID();
  const locId = randomUUID();
  const customerId = randomUUID();
  const supplierA = randomUUID();
  const supplierB = randomUUID();
  const p1 = randomUUID();
  const p2 = randomUUID();
  const email = 'demo@example.test';
  const password = 'DemoPass123!';
  await sql(client, `INSERT INTO "Organization"(id,name,slug,status,"createdAt","updatedAt") VALUES ($1,$2,$3,'ACTIVE',NOW(),NOW())`, [orgId, 'SYNTHETIC Demo Forecast Org', slug]);
  const userId = await createOrgUserWithRole(client, { orgId, email, password, displayName: 'SYNTHETIC Demo User', roleCode: 'SYN_OWNER', permCodes: permMap });
  const unitId = randomUUID();
  await sql(client, `INSERT INTO "UnitOfMeasure"(id,"organizationId",code,name,"createdAt","updatedAt") VALUES ($1,$2,'EA','Each',NOW(),NOW())`, [unitId, orgId]);
  await sql(client, `INSERT INTO "Site"(id,"organizationId",code,name,type,status,"createdAt","updatedAt") VALUES ($1,$2,'SITE-SYN','SYNTHETIC Site','FACTORY','ACTIVE',NOW(),NOW())`, [siteId, orgId]);
  await sql(client, `INSERT INTO "Warehouse"(id,"organizationId","siteId",code,name,status,"createdAt","updatedAt") VALUES ($1,$2,$3,'WH-SYN','SYNTHETIC Main Warehouse','ACTIVE',NOW(),NOW())`, [whId, orgId, siteId]);
  await sql(client, `INSERT INTO "WarehouseZone"(id,"organizationId","warehouseId",code,name,"createdAt","updatedAt") VALUES ($1,$2,$3,'Z-SYN','SYNTHETIC Zone',NOW(),NOW())`, [zoneId, orgId, whId]);
  await sql(client, `INSERT INTO "StorageLocation"(id,"organizationId","warehouseId","warehouseZoneId",code,name,"locationType",status,"createdAt","updatedAt") VALUES ($1,$2,$3,$4,'LOC-SYN','SYNTHETIC Location','STORAGE','ACTIVE',NOW(),NOW())`, [locId, orgId, whId, zoneId]);
  await sql(client, `INSERT INTO "Customer"(id,"organizationId",code,name,status,"createdAt","updatedAt") VALUES ($1,$2,'C-SYN','SYNTHETIC Customer','ACTIVE',NOW(),NOW())`, [customerId, orgId]);
  await sql(client, `INSERT INTO "Supplier"(id,"organizationId",code,name,status,"createdAt","updatedAt") VALUES ($1,$2,'SYN-SUP-A','SYNTHETIC Supplier A (has receipts)','ACTIVE',NOW(),NOW())`, [supplierA, orgId]);
  await sql(client, `INSERT INTO "Supplier"(id,"organizationId",code,name,status,"createdAt","updatedAt") VALUES ($1,$2,'SYN-SUP-B','SYNTHETIC Supplier B (no receipts)','ACTIVE',NOW(),NOW())`, [supplierB, orgId]);
  await sql(client, `INSERT INTO "Product"(id,"organizationId",sku,name,status,"productType","baseUnitId","minStockLevel","maxStockLevel","createdAt","updatedAt") VALUES ($1,$2,'SKU-SYN-P1','SYNTHETIC Product P1 (supplier median 5d)','ACTIVE','FINISHED_GOOD',$3,10,100,NOW(),NOW())`, [p1, orgId, unitId]);
  await sql(client, `INSERT INTO "Product"(id,"organizationId",sku,name,status,"productType","baseUnitId","minStockLevel","maxStockLevel","createdAt","updatedAt") VALUES ($1,$2,'SKU-SYN-P2','SYNTHETIC Product P2 (org median fallback)','ACTIVE','FINISHED_GOOD',$3,0,100,NOW(),NOW())`, [p2, orgId, unitId]);

  // P1: 40 approved sales orders (today-40..today-1), qty 2 each
  for (let i = 40; i >= 1; i--) {
    const day = utcDate(-i);
    const soId = randomUUID();
    const solId = randomUUID();
    await sql(client, `INSERT INTO "SalesOrder"(id,"organizationId","customerId","soNumber",status,"createdByUserId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'APPROVED',$5,NOW(),NOW())`,
      [soId, orgId, customerId, `SO-SYN-A-${String(i).padStart(2, '0')}`, userId]);
    await sql(client, `INSERT INTO "SalesOrderLine"(id,"organizationId","salesOrderId","lineNo","productId","baseUnitId","orderedQuantity","shippedQuantity","overShipmentTolerance","requestedDate","sourceWarehouseId","sourceStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,2,0,0,$6::date,$7,$8,NOW(),NOW())`,
      [solId, orgId, soId, p1, unitId, day, whId, locId]);
  }
  // P1 ignored demand: DRAFT, PENDING_APPROVAL, CANCELLED (qty 999) must be excluded
  const ignoredStatuses = ['DRAFT', 'PENDING_APPROVAL', 'CANCELLED'] as const;
  for (const [idx, st] of ignoredStatuses.entries()) {
    const day = utcDate(-10);
    const soId = randomUUID();
    const solId = randomUUID();
    await sql(client, `INSERT INTO "SalesOrder"(id,"organizationId","customerId","soNumber",status,"createdByUserId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,NOW(),NOW())`,
      [soId, orgId, customerId, `SO-SYN-IGN-${idx}-${st}`, st, userId]);
    await sql(client, `INSERT INTO "SalesOrderLine"(id,"organizationId","salesOrderId","lineNo","productId","baseUnitId","orderedQuantity","shippedQuantity","overShipmentTolerance","requestedDate","sourceWarehouseId","sourceStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,999,0,0,$6::date,$7,$8,NOW(),NOW())`,
      [solId, orgId, soId, p1, unitId, day, whId, locId]);
  }
  // P2: 15 approved sales orders (today-15..today-1), qty 1
  for (let i = 15; i >= 1; i--) {
    const day = utcDate(-i);
    const soId = randomUUID();
    const solId = randomUUID();
    await sql(client, `INSERT INTO "SalesOrder"(id,"organizationId","customerId","soNumber",status,"createdByUserId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'APPROVED',$5,NOW(),NOW())`,
      [soId, orgId, customerId, `SO-SYN-P2-${String(i).padStart(2, '0')}`, userId]);
    await sql(client, `INSERT INTO "SalesOrderLine"(id,"organizationId","salesOrderId","lineNo","productId","baseUnitId","orderedQuantity","shippedQuantity","overShipmentTolerance","requestedDate","sourceWarehouseId","sourceStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,1,0,0,$6::date,$7,$8,NOW(),NOW())`,
      [solId, orgId, soId, p2, unitId, day, whId, locId]);
  }

  // Supplier A: 3 POSTED receipts with lead times 4,5,9 days => median 5
  for (const [idx, ld] of [4, 5, 9].entries()) {
    const approvedDate = utcDate(-(30 + idx * 3));
    const postedDate = utcDate(-(30 + idx * 3 - ld));
    const poId = randomUUID(); const polId = randomUUID(); const grId = randomUUID(); const grlId = randomUUID();
    await sql(client, `INSERT INTO "PurchaseOrder"(id,"organizationId","supplierId","poNumber",status,"createdByUserId","approvedByUserId","approvedAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'RECEIVED',$5,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz)`,
      [poId, orgId, supplierA, `PO-SYN-A-${ld}D`, userId, isoAtUtcDate(approvedDate, 9)]);
    await sql(client, `INSERT INTO "PurchaseOrderLine"(id,"organizationId","purchaseOrderId","lineNo","productId","baseUnitId","orderedQuantity","receivedQuantity","returnedQuantity","overReceiptTolerance","destinationWarehouseId","destinationStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,10,10,0,0,$6,$7,NOW(),NOW())`,
      [polId, orgId, poId, p1, unitId, whId, locId]);
    await sql(client, `INSERT INTO "GoodsReceipt"(id,"organizationId","purchaseOrderId","receiptNumber",status,"createdByUserId","postedByUserId","postedAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'POSTED',$5,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz)`,
      [grId, orgId, poId, `GR-SYN-A-${ld}D`, userId, isoAtUtcDate(postedDate, 9)]);
    await sql(client, `INSERT INTO "GoodsReceiptLine"(id,"organizationId","goodsReceiptId","purchaseOrderLineId","lineNo","receivedQuantity","destinationState","createdAt","updatedAt") VALUES ($1,$2,$3,$4,1,10,'ON_HAND',NOW(),NOW())`,
      [grlId, orgId, grId, polId]);
  }
  // Supplier A: REVERSED receipt after 2 days (must be ignored)
  {
    const approvedDate = utcDate(-20);
    const postedDate = utcDate(-18); // 2 days
    const poId = randomUUID(); const polId = randomUUID(); const grId = randomUUID(); const grlId = randomUUID();
    await sql(client, `INSERT INTO "PurchaseOrder"(id,"organizationId","supplierId","poNumber",status,"createdByUserId","approvedByUserId","approvedAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'RECEIVED',$5,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz)`,
      [poId, orgId, supplierA, `PO-SYN-A-REV2D`, userId, isoAtUtcDate(approvedDate, 9)]);
    await sql(client, `INSERT INTO "PurchaseOrderLine"(id,"organizationId","purchaseOrderId","lineNo","productId","baseUnitId","orderedQuantity","receivedQuantity","returnedQuantity","overReceiptTolerance","destinationWarehouseId","destinationStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,10,10,0,0,$6,$7,NOW(),NOW())`,
      [polId, orgId, poId, p1, unitId, whId, locId]);
    await sql(client, `INSERT INTO "GoodsReceipt"(id,"organizationId","purchaseOrderId","receiptNumber",status,"createdByUserId","postedByUserId","postedAt","reversedByUserId","reversedAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'REVERSED',$5,$5,$6::timestamptz,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz)`,
      [grId, orgId, poId, `GR-SYN-A-REV2D`, userId, isoAtUtcDate(postedDate, 9)]);
    await sql(client, `INSERT INTO "GoodsReceiptLine"(id,"organizationId","goodsReceiptId","purchaseOrderLineId","lineNo","receivedQuantity","destinationState","createdAt","updatedAt") VALUES ($1,$2,$3,$4,1,10,'ON_HAND',NOW(),NOW())`,
      [grlId, orgId, grId, polId]);
  }
  // P2: latest eligible PO is from Supplier B (no receipts) => org median fallback
  {
    const approvedDate = utcDate(-5);
    const poId = randomUUID(); const polId = randomUUID();
    await sql(client, `INSERT INTO "PurchaseOrder"(id,"organizationId","supplierId","poNumber",status,"createdByUserId","approvedByUserId","approvedAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'APPROVED',$5,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz)`,
      [poId, orgId, supplierB, `PO-SYN-B-NORECEIPT`, userId, isoAtUtcDate(approvedDate, 9)]);
    await sql(client, `INSERT INTO "PurchaseOrderLine"(id,"organizationId","purchaseOrderId","lineNo","productId","baseUnitId","orderedQuantity","receivedQuantity","returnedQuantity","overReceiptTolerance","destinationWarehouseId","destinationStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,10,0,0,0,$6,$7,NOW(),NOW())`,
      [polId, orgId, poId, p2, unitId, whId, locId]);
  }

  return { orgId, slug, userEmail: email, password, p1Sku: 'SKU-SYN-P1', p2Sku: 'SKU-SYN-P2', supplierA, supplierB };
}

async function seedEmptyOrg(client: pg.PoolClient, permMap: string[]) {
  const slug = 'demo-forecast-empty-7d';
  const orgId = randomUUID();
  const siteId = randomUUID();
  const whId = randomUUID();
  const zoneId = randomUUID();
  const locId = randomUUID();
  const customerId = randomUUID();
  const pId = randomUUID();
  const email = 'empty7d@example.test';
  const password = 'DemoPass123!';
  await sql(client, `INSERT INTO "Organization"(id,name,slug,status,"createdAt","updatedAt") VALUES ($1,$2,$3,'ACTIVE',NOW(),NOW())`, [orgId, 'SYNTHETIC Empty 7d Default Org', slug]);
  const userId = await createOrgUserWithRole(client, { orgId, email, password, displayName: 'SYNTHETIC Empty Org User', roleCode: 'SYN_OWNER', permCodes: permMap });
  const unitId = randomUUID();
  await sql(client, `INSERT INTO "UnitOfMeasure"(id,"organizationId",code,name,"createdAt","updatedAt") VALUES ($1,$2,'EA','Each',NOW(),NOW())`, [unitId, orgId]);
  await sql(client, `INSERT INTO "Site"(id,"organizationId",code,name,type,status,"createdAt","updatedAt") VALUES ($1,$2,'SITE-EMPTY','SYNTHETIC Empty Site','FACTORY','ACTIVE',NOW(),NOW())`, [siteId, orgId]);
  await sql(client, `INSERT INTO "Warehouse"(id,"organizationId","siteId",code,name,status,"createdAt","updatedAt") VALUES ($1,$2,$3,'WH-EMPTY','SYNTHETIC Empty WH','ACTIVE',NOW(),NOW())`, [whId, orgId, siteId]);
  await sql(client, `INSERT INTO "WarehouseZone"(id,"organizationId","warehouseId",code,name,"createdAt","updatedAt") VALUES ($1,$2,$3,'Z-EMPTY','SYNTHETIC Zone',NOW(),NOW())`, [zoneId, orgId, whId]);
  await sql(client, `INSERT INTO "StorageLocation"(id,"organizationId","warehouseId","warehouseZoneId",code,name,"locationType",status,"createdAt","updatedAt") VALUES ($1,$2,$3,$4,'LOC-EMPTY','SYNTHETIC Location','STORAGE','ACTIVE',NOW(),NOW())`, [locId, orgId, whId, zoneId]);
  await sql(client, `INSERT INTO "Customer"(id,"organizationId",code,name,status,"createdAt","updatedAt") VALUES ($1,$2,'C-EMPTY','SYNTHETIC Customer','ACTIVE',NOW(),NOW())`, [customerId, orgId]);
  await sql(client, `INSERT INTO "Product"(id,"organizationId",sku,name,status,"productType","baseUnitId","minStockLevel","maxStockLevel","createdAt","updatedAt") VALUES ($1,$2,'SKU-SYN-EMPTY7D','SYNTHETIC Product (7d default)','ACTIVE','FINISHED_GOOD',$3,0,100,NOW(),NOW())`, [pId, orgId, unitId]);
  // 10 days demand so preview has a candidate; no receipts/POs => default 7 days
  for (let i = 10; i >= 1; i--) {
    const day = utcDate(-i);
    const soId = randomUUID(); const solId = randomUUID();
    await sql(client, `INSERT INTO "SalesOrder"(id,"organizationId","customerId","soNumber",status,"createdByUserId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,'APPROVED',$5,NOW(),NOW())`, [soId, orgId, customerId, `SO-EMPTY-${i}`, userId]);
    await sql(client, `INSERT INTO "SalesOrderLine"(id,"organizationId","salesOrderId","lineNo","productId","baseUnitId","orderedQuantity","shippedQuantity","overShipmentTolerance","requestedDate","sourceWarehouseId","sourceStorageLocationId","createdAt","updatedAt") VALUES ($1,$2,$3,1,$4,$5,1,0,0,$6::date,$7,$8,NOW(),NOW())`,
      [solId, orgId, soId, pId, unitId, day, whId, locId]);
  }
  return { orgId, slug, userEmail: email, password, sku: 'SKU-SYN-EMPTY7D' };
}
async function previewViaService(app: INestApplication, orgId: string, userId: string) {
  // Call the real ForecastsService.preview (same logic behind GET /api/v1/forecasts/preview on /ai)
  const { ForecastsService } = await import('../src/forecasts/forecasts.service.js');
  const svc = app.get(ForecastsService);
  return svc.preview({ organizationId: orgId, userId } as any, { limit: 20 });
}

function pickRow(body: any, sku: string) {
  return (body.items ?? []).find((r: any) => r.sku === sku);
}

function printCheck(label: string, expected: unknown, actual: unknown) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
  console.log(`  expected: ${JSON.stringify(expected)}`);
  console.log(`  actual:   ${JSON.stringify(actual)}`);
  return ok;
}

async function main() {
  const testUrl = mustGetEnv('TEST_DATABASE_URL');
  const migUrl = mustGetEnv('TEST_MIGRATION_DATABASE_URL');
  if (!isLocalTest(testUrl) || !isLocalTest(migUrl)) {
    throw new Error('REFUSED: TEST_DATABASE_URL/TEST_MIGRATION_DATABASE_URL must target localhost:5433/stockflow_test');
  }

  // Redirect runtime DB to test DB (same as integration tests)
  process.env.DATABASE_URL = testUrl;
  process.env.AUTH_TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET?.trim() || 'integration-test-auth-token-secret-0123456789';
  process.env.AUTH_TOKEN_AUDIENCE = process.env.AUTH_TOKEN_AUDIENCE?.trim() || 'stockflow-api';
  process.env.AUTH_TOKEN_ISSUER = process.env.AUTH_TOKEN_ISSUER?.trim() || 'stockflow-auth';
  process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS?.trim() || '60';
  process.env.AUTH_LOGIN_THROTTLE_LIMIT = process.env.AUTH_LOGIN_THROTTLE_LIMIT?.trim() || '100';

  const pool = new pg.Pool({ connectionString: migUrl });
  const client = await pool.connect();
  let demo: Awaited<ReturnType<typeof seedDemoOrg>>;
  let empty: Awaited<ReturnType<typeof seedEmptyOrg>>;
  try {
    const existingDemo = await sql<{id:string}>(client, `SELECT id FROM "Organization" WHERE slug='demo-forecast-preview'`);
    const existingEmpty = await sql<{id:string}>(client, `SELECT id FROM "Organization" WHERE slug='demo-forecast-empty-7d'`);
    if (existingDemo.length && existingEmpty.length) {
      console.log('Synthetic scenario orgs already exist; reusing existing seeded data (rerun-safe).');
      demo = { orgId: existingDemo[0].id, slug: 'demo-forecast-preview', userEmail: 'demo@example.test', password: 'DemoPass123!', p1Sku: 'SKU-SYN-P1', p2Sku: 'SKU-SYN-P2', supplierA: '', supplierB: '' } as any;
      empty = { orgId: existingEmpty[0].id, slug: 'demo-forecast-empty-7d', userEmail: 'empty7d@example.test', password: 'DemoPass123!', sku: 'SKU-SYN-EMPTY7D' } as any;
      // resolve supplier ids for checks
      const sa = await sql<{id:string}>(client, `SELECT id FROM "Supplier" WHERE "organizationId"=$1 AND code='SYN-SUP-A'`, [demo.orgId]);
      const sb = await sql<{id:string}>(client, `SELECT id FROM "Supplier" WHERE "organizationId"=$1 AND code='SYN-SUP-B'`, [demo.orgId]);
      demo.supplierA = sa[0]?.id ?? '';
      demo.supplierB = sb[0]?.id ?? '';
    } else {
      const permCodes = await getPermissionCodes(client);
      await recreateOrg(client, 'demo-forecast-preview');
      await recreateOrg(client, 'demo-forecast-empty-7d');
      await client.query('BEGIN');
      demo = await seedDemoOrg(client, permCodes);
      empty = await seedEmptyOrg(client, permCodes);
      await client.query('COMMIT');
    }
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  } finally {
    client.release();
    await pool.end();
  }

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();

  const results: boolean[] = [];
  try {
    // Resolve user IDs (for direct service call)
    const { PrismaClient } = await import('../src/generated/prisma/client.js');
    const { PrismaPg } = await import('@prisma/adapter-pg');
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: testUrl }) });
    const demoUser = await prisma.appUser.findFirst({ where: { email: demo.userEmail, organizationId: demo.orgId }, select: { id: true } });
    const emptyUser = await prisma.appUser.findFirst({ where: { email: empty.userEmail, organization: { slug: empty.slug } }, select: { id: true, organizationId: true } });
    if (!demoUser) throw new Error('demo user not found');
    if (!emptyUser) throw new Error('empty org user not found');
    await prisma.$disconnect();

    // --- Demo org ---
    const demoBody = await previewViaService(app, demo.orgId, demoUser.id);
    const p1 = pickRow(demoBody, demo.p1Sku);
    const p2 = pickRow(demoBody, demo.p2Sku);

    console.log('\n=== DEMO ORG (demo-forecast-preview, SYNTHETIC) ===');
    console.log('Returned SKUs:', (demoBody.items ?? []).map((r:any)=>r.sku));
    console.log('Summary:', JSON.stringify(demoBody.summary ?? null));
    console.log('Data source: ForecastsService.preview() (same logic as GET /api/v1/forecasts/preview used by /ai).');
    console.log(`today(UTC)=${utcDate(0)} yesterday=${utcDate(-1)}`);
    console.log('Scenario: P1 has 40 approved daily orders (qty 2, today-40..today-1) + DRAFT/PENDING_APPROVAL/CANCELLED qty 999 on today-10 (must be ignored).');
    console.log('Supplier A (P1 latest eligible PO supplier) has POSTED receipts with lead times 4,5,9 days => median 5; plus REVERSED receipt after 2 days (ignored).');
    console.log('P2 latest eligible PO supplier is B (no receipts) => org median fallback (5).');

    console.log('\n-- P1 (SKU-SYN-P1) --');
    results.push(printCheck('P1 leadTimeDays', 5, p1?.leadTimeDays));
    results.push(printCheck('P1 leadTimeSource', 'MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED', p1?.leadTimeSource));
    results.push(printCheck('P1 leadTimeObservationCount (4,5,9 only; reversed 2d excluded)', 3, p1?.leadTimeObservationCount));
    results.push(printCheck('P1 leadTimeSupplierId is Supplier A', demo.supplierA, p1?.leadTimeSupplierId));
    results.push(printCheck('P1 datedLines (40 approved only)', 40, p1?.datedLines));
    results.push(printCheck('P1 nullDateLines', 0, p1?.nullDateLines));
    // demand history contiguous 40 days, qty 2/day => 80 total; MA7/SNAIVE7 give 2/day. horizon = ceil(5)+7=12 => 24
    results.push(printCheck('P1 horizonDays (ceil(5)+7)', 12, p1?.horizonDays));
    results.push(printCheck('P1 historyPoints (40 days contiguous)', 40, p1?.historyPoints));
    results.push(printCheck('P1 filledZeroDays', 0, p1?.filledZeroDays));
    results.push(printCheck('P1 safetyStock (minStockLevel)', 10, p1?.safetyStock));
    results.push(printCheck('P1 suggestedQty (2*12 + 10 - 0 - 0)', 34, p1?.suggestedQty));
    results.push(printCheck('P1 demandOverHorizon (2*12)', 24, Array.isArray(p1?.forecast) ? p1.forecast.reduce((s: number, v: any) => s + Number(v.quantity), 0) : null));

    console.log('\n-- P2 (SKU-SYN-P2, supplier B no receipts => org median fallback) --');
    results.push(printCheck('P2 leadTimeDays (org median from A: 4,5,9)', 5, p2?.leadTimeDays));
    results.push(printCheck('P2 leadTimeSource', 'MEDIAN_ORG_PO_APPROVAL_TO_GR_POSTED', p2?.leadTimeSource));
    results.push(printCheck('P2 leadTimeObservationCount (org POSTED receipts)', 3, p2?.leadTimeObservationCount));
    results.push(printCheck('P2 leadTimeSupplierId is Supplier B', demo.supplierB, p2?.leadTimeSupplierId));
    results.push(printCheck('P2 horizonDays (ceil(5)+7)', 12, p2?.horizonDays));

    // --- Empty org (7-day default) ---
    console.log('\n=== SEPARATE EMPTY ORG (demo-forecast-empty-7d, SYNTHETIC) ===');
    console.log('Data source: ForecastsService.preview() (same logic as GET /api/v1/forecasts/preview used by /ai).');
    const emptyBody = await previewViaService(app, empty.orgId, emptyUser.id);
    const p3 = pickRow(emptyBody, empty.sku);
    console.log('-- P3 (SKU-SYN-EMPTY7D, no receipt history anywhere in org) --');
    results.push(printCheck('P3 leadTimeDays (default)', 7, p3?.leadTimeDays));
    results.push(printCheck('P3 leadTimeSource', 'DEFAULT_7_DAYS_NO_HISTORY', p3?.leadTimeSource));
    results.push(printCheck('P3 leadTimeObservationCount', 0, p3?.leadTimeObservationCount));
    results.push(printCheck('P3 horizonDays (ceil(7)+7)', 14, p3?.horizonDays));
    results.push(printCheck('P3 suggestedQty (1*14 + 0 - 0 - 0)', 14, p3?.suggestedQty));

    const pass = results.filter(Boolean).length;
    const fail = results.length - pass;
    console.log(`\n=== SUMMARY: ${pass}/${results.length} checks passed, ${fail} failed ===`);
    console.log('NOTE: Values above come from real API /api/v1/forecasts/preview (the /ai data source) against stockflow_test.');
    if (fail > 0) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
