/**
 * Slice A: Exhaustive runtime security matrix.
 * Derives registered routes from Nest controller metadata and asserts, for every route:
 * - 401 unauthenticated (except public allowlist)
 * - 403 missing permission (except public/self routes)
 * - cross-tenant 404 / tenant isolation where a tenant-owned resource is referenced
 * Separation-of-duties checks are included for approval/reject endpoints.
 *
 * Route count and assertion counts are recorded in the test output.
 *
 * Diagnosis (2026-12-22): default 5000ms Jest timeout killed the cross-tenant
 * loop mid-flight; in-flight requests then logged INTERNAL_ERROR during app
 * teardown. Verified with adequate timeout: 5/5 PASS, 29.8s, INTERNAL_ERROR
 * count 0 (no real 500 responses). Fix: explicit evidence-based timeout +
 * per-route it.each for diagnosability, plus INTERNAL_ERROR count reporting.
 */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createStorageLocation, createUser, createWarehouse, getWarehouseZoneByCode } from './helpers/db.js';
import type { Pool } from 'pg';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PERMISSIONS_KEY } from '../src/auth/permissions.decorator.js';
import { AuthController } from '../src/auth/auth.controller.js';
import { HealthController } from '../src/health/health.controller.js';
import { CatalogController } from '../src/catalog/catalog.controller.js';
import { WarehousesController } from '../src/warehouses/warehouses.controller.js';
import { InventoryController } from '../src/inventory/inventory.controller.js';
import { ManufacturingController } from '../src/operations/manufacturing.controller.js';
import { SupplyChainController } from '../src/operations/supply-chain.controller.js';
import { ReportsController } from '../src/reports/reports.controller.js';
import { TransfersController } from '../src/transfers/transfers.controller.js';
import { AdminController } from '../src/admin/admin.controller.js';
import { InvitationAcceptController } from '../src/admin/invitation-accept.controller.js';
import { TransportationController } from '../src/transportation/transportation.controller.js';

type RouteMeta = { method: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE'; path: string; key: string; permissions: string[]; public: boolean; self: boolean };
const PUBLIC = new Set(['GET /api/v1/health', 'POST /api/v1/auth/login', 'POST /api/v1/auth/register', 'POST /api/v1/admin/invitations/accept']);
const SELF = new Set(['GET /api/v1/auth/me', 'POST /api/v1/auth/logout']);

function collectRoutes(): RouteMeta[] {
  const controllers = [AuthController, HealthController, CatalogController, WarehousesController, InventoryController, ManufacturingController, SupplyChainController, ReportsController, TransfersController, AdminController, InvitationAcceptController, TransportationController];
  const routes: RouteMeta[] = [];
  for (const ctrl of controllers) {
    const ctor = ctrl as unknown as { prototype: Record<string, unknown> };
    const prefix = Reflect.getMetadata(PATH_METADATA, ctrl) ?? '';
    const classPermissions = (Reflect.getMetadata(PERMISSIONS_KEY, ctrl) ?? []) as string[];
    for (const name of Object.getOwnPropertyNames(ctor.prototype)) {
      if (name === 'constructor') continue;
      const handler = ctor.prototype[name];
      if (typeof handler !== 'function') continue;
      const methodPath = Reflect.getMetadata(PATH_METADATA, handler);
      const methodCode = Reflect.getMetadata(METHOD_METADATA, handler);
      if (methodPath === undefined || methodCode === undefined) continue;
      const fullPath = '/' + ['api/v1', String(prefix), String(methodPath)].flatMap((part) => part.split('/')).filter(Boolean).join('/');
      const method = String(RequestMethod[methodCode as number]).toUpperCase() as RouteMeta['method'];
      const handlerPermissions = (Reflect.getMetadata(PERMISSIONS_KEY, handler) ?? []) as string[];
      const permissions = handlerPermissions.length ? handlerPermissions : classPermissions;
      const key = `${method} ${fullPath}`;
      routes.push({ method, path: fullPath, key, permissions, public: PUBLIC.has(key), self: SELF.has(key) });
    }
  }
  return routes.sort((a, b) => a.key.localeCompare(b.key));
}

const ALL_PERMS = [
  'products.read','products.manage','warehouses.read','warehouses.manage','inventory.read','inventory.create_movement','inventory.manage_reservations','inventory.adjust','inventory.approve_adjustment','inventory.count','reports.read',
  'purchasing.read','purchasing.manage_supplier','purchasing.create_po','purchasing.approve_po','purchasing.receive_po','purchasing.cancel_po',
  'sales.read','sales.manage_customer','sales.create_order','sales.approve_order','sales.ship','sales.cancel_order',
  'manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production',
  'returns.read','returns.manage_customer_return','returns.manage_supplier_return',
  'quality.read','quality.inspect','quality.approve',
  'transportation.read','transportation.manage_fleet','transportation.manage_shipment','transportation.confirm_delivery',
  'users.read','users.manage','roles.read','roles.manage','audit.read',
];

jest.setTimeout(30_000); // evidence-based: sequential 147-route matrix completed in ~30s on stockflow_test (5/5 PASS, 0 INTERNAL_ERROR)

describe('Slice A exhaustive runtime security matrix', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  const routes = collectRoutes();

  // Tenant A (attacker context for cross-tenant calls / holder of resources)
  let orgA: { id: string; slug: string };
  let tokenA = '';
  let tokenANoPerms = '';
  let userAId = '';
  // Tenant B (victim / owns resources)
  let orgB: { id: string; slug: string };
  let tokenB = '';
  let tokenBApprover = '';
  let userBId = '';
  let approverBId = '';

  // Tenant B resources (IDs used by tenant A in cross-tenant checks)
  const b: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const idem = () => ({ 'Idempotency-Key': randomUUID() });

  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgId, role.id, p]);
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    return { id: user.id as string, email };
  }
  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    if (res.status !== 201) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body.accessToken as string;
  }
  async function post(path: string, token: string, body: Record<string, unknown>) {
    const res = await api().post(path).set(auth(token)).set(idem()).send(body);
    if (res.status >= 400) throw new Error(`SETUP POST ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res;
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    orgA = await createOrganization(owner);
    orgB = await createOrganization(owner);
    const userA = await makeUser(orgA.id, ALL_PERMS);
    const userANo = await makeUser(orgA.id, []);
    const userB = await makeUser(orgB.id, ALL_PERMS);
    const approverB = await makeUser(orgB.id, ALL_PERMS);
    userAId = userA.id; userBId = userB.id; approverBId = approverB.id;
    tokenA = await login(orgA.slug, userA.email);
    tokenANoPerms = await login(orgA.slug, userANo.email);
    tokenB = await login(orgB.slug, userB.email);
    tokenBApprover = await login(orgB.slug, approverB.email);

    // Seed tenant B resources
    const site = await createSite(owner, orgB.id);
    const wh = await createWarehouse(owner, { organizationId: orgB.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, orgB.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    b.warehouseId = wh.id; b.locationId = loc.id; b.zoneId = zone.id; b.siteId = site.id;
    const unit = (await post('/api/v1/units', tokenB, { code: `SU${Date.now().toString().slice(-6)}`, name: 'Sec Unit' })).body;
    b.unitId = unit.id;
    const cat = (await post('/api/v1/categories', tokenB, { code: `SCAT-${Date.now().toString().slice(-5)}`, name: 'Sec Cat' })).body;
    b.categoryId = cat.id;
    const prod = (await post('/api/v1/products', tokenB, { sku: `SSKU-${Date.now().toString().slice(-6)}`, name: 'Sec Prod', productType: 'FINISHED_GOOD', baseUnitId: b.unitId, trackLots: false, trackSerials: false })).body;
    b.productId = prod.id;
    const supplier = (await post('/api/v1/suppliers', tokenB, { code: `SSUP-${Date.now().toString().slice(-5)}`, name: 'Supplier B' })).body;
    b.supplierId = supplier.id;
    const customer = (await post('/api/v1/customers', tokenB, { code: `SCUS-${Date.now().toString().slice(-5)}`, name: 'Customer B' })).body;
    b.customerId = customer.id;

    // PO + line + GRN (GRN requires approved PO)
    const po = (await post('/api/v1/purchase-orders', tokenB, { supplierId: b.supplierId, poNumber: `PO-${Date.now().toString().slice(-6)}` })).body;
    b.poId = po.id;
    const pol = (await post('/api/v1/purchase-orders/lines', tokenB, { purchaseOrderId: b.poId, lineNo: 1, productId: b.productId, orderedQuantity: '10', overReceiptTolerance: '0', warehouseId: b.warehouseId, locationId: b.locationId })).body;
    b.poLineId = pol.id;
    await post('/api/v1/purchase-orders/submit', tokenB, { purchaseOrderId: b.poId });
    await post('/api/v1/purchase-orders/approve', tokenBApprover, { purchaseOrderId: b.poId });
    const grn = (await post('/api/v1/goods-receipts', tokenB, { purchaseOrderId: b.poId, receiptNumber: `GRN-${Date.now().toString().slice(-6)}` })).body;
    b.grnId = grn.id;
    const grnLineRes = await post('/api/v1/goods-receipts/lines', tokenB, { goodsReceiptId: b.grnId, purchaseOrderLineId: b.poLineId, lineNo: 1, receivedQuantity: '2', destinationState: 'QUARANTINED' });
    b.grnLineId = (grnLineRes.body?.id as string | undefined) ?? b.poLineId;

    // SO (nested lines)
    const so = (await post('/api/v1/sales-orders', tokenB, { customerId: b.customerId, soNumber: `SO-${Date.now().toString().slice(-6)}`, lines: [{ productId: b.productId, orderedQuantity: '1', sourceWarehouseId: b.warehouseId, sourceStorageLocationId: b.locationId }] })).body;
    b.soId = so.id;
    const soLines = (await owner.query(`SELECT id FROM "SalesOrderLine" WHERE "salesOrderId"=$1 AND "organizationId"=$2 ORDER BY "lineNo" LIMIT 1`, [b.soId, orgB.id])).rows;
    b.soLineId = (soLines[0] as { id: string } | undefined)?.id ?? b.productId;
    await post('/api/v1/sales-orders/submit', tokenB, { salesOrderId: b.soId });
    await post('/api/v1/sales-orders/approve', tokenBApprover, { salesOrderId: b.soId });

    // Shipment
    const ship = (await post('/api/v1/sales-shipments', tokenB, { salesOrderId: b.soId, shipmentNumber: `SHP-${Date.now().toString().slice(-6)}` })).body;
    b.shipmentId = ship.id;
    b.shipmentLineId = b.soLineId; // may not exist as real shipment line; cross-tenant should still be 404 by parent/resource ownership checks

    // Customer return
    const cr = (await post('/api/v1/customer-returns', tokenB, { salesOrderId: b.soId, returnNumber: `CR-${Date.now().toString().slice(-6)}` })).body;
    b.customerReturnId = cr.id;
    // B-owned IDs for disposition cross-tenant cases (no full disposition setup needed; tenant-scoped lookup yields 404).
    b.customerReturnLineId = b.customerReturnId;
    b.customerReturnDispositionId = b.customerReturnId;

    // Supplier return
    const sr = (await post('/api/v1/supplier-returns', tokenB, { purchaseOrderId: b.poId, returnNumber: `SR-${Date.now().toString().slice(-6)}` })).body;
    b.supplierReturnId = sr.id;

    // Movement + reservation
    const mv = (await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'RECEIPT', quantity: '5', productId: b.productId, destinationWarehouseId: b.warehouseId, destinationLocationId: b.locationId, destinationState: 'ON_HAND' })).body;
    b.movementId = mv.id;
    const resv = (await post('/api/v1/inventory/reservations', tokenB, { productId: b.productId, warehouseId: b.warehouseId, locationId: b.locationId, quantity: '1' })).body;
    b.reservationId = resv.id;

    // BOM + production order
    const comp = (await post('/api/v1/products', tokenB, { sku: `SCMP-${Date.now().toString().slice(-6)}`, name: 'Comp B', productType: 'RAW_MATERIAL', baseUnitId: b.unitId, trackLots: false, trackSerials: false })).body;
    b.componentProductId = comp.id;
    const bom = (await post('/api/v1/manufacturing/boms', tokenB, { bomNumber: `BOM-${Date.now().toString().slice(-6)}`, productId: b.productId, outputQuantity: '1' })).body;
    b.bomId = bom.id;
    await post('/api/v1/manufacturing/boms/lines', tokenB, { bomId: b.bomId, lineNo: 1, componentProductId: b.componentProductId, quantity: '1' });
    // transfer group for reverse test: create a real group
    b.transferGroupId = randomUUID();
    await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'TRANSFER_OUT', quantity: '1', productId: b.productId, sourceWarehouseId: b.warehouseId, sourceLocationId: b.locationId, sourceState: 'ON_HAND', transferGroupId: b.transferGroupId });
    await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'TRANSFER_IN', quantity: '1', productId: b.productId, destinationWarehouseId: b.warehouseId, destinationLocationId: b.locationId, destinationState: 'ON_HAND', transferGroupId: b.transferGroupId });

    // DB-3b adjustment/count/discrepancy resources
    const adj = (await post('/api/v1/inventory/adjustments', tokenB, { productId: b.productId, warehouseId: b.warehouseId, locationId: b.locationId, quantityDelta: '1', reasonCode: 'COUNT' })).body;
    b.adjustmentId = adj.id;
    const cnt = (await post('/api/v1/inventory/counts', tokenB, { warehouseId: b.warehouseId })).body;
    b.countId = cnt.id;
    const cntLine = (await post('/api/v1/inventory/counts/lines', tokenB, { countId: b.countId, productId: b.productId, locationId: b.locationId, expectedQuantity: '0' })).body;
    b.countLineId = cntLine.id;
    // discrepancy needs transfer residue: create a separate OUT-only group
    b.discrepancyGroupId = randomUUID();
    await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'TRANSFER_OUT', quantity: '1', productId: b.productId, sourceWarehouseId: b.warehouseId, sourceLocationId: b.locationId, sourceState: 'ON_HAND', transferGroupId: b.discrepancyGroupId });
    const disc = (await post('/api/v1/inventory/transfer-discrepancies', tokenB, { transferGroupId: b.discrepancyGroupId, productId: b.productId, quantity: '1' })).body;
    b.discrepancyId = disc.id;

    // Transfer order (Slice F)
    const wh2 = await createWarehouse(owner, { organizationId: orgB.id, siteId: b.siteId });
    const zone2 = await getWarehouseZoneByCode(owner, orgB.id, wh2.id, 'DEFAULT');
    const loc2 = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: wh2.id, warehouseZoneId: zone2.id });
    b.warehouse2Id = wh2.id; b.location2Id = loc2.id;
    const to = (await post('/api/v1/transfer-orders', tokenB, { transferNumber: `TO-${Date.now().toString().slice(-6)}`, sourceWarehouseId: b.warehouseId, destinationWarehouseId: b.warehouse2Id })).body;
    b.transferOrderId = to.id;
    const tol = (await post(`/api/v1/transfer-orders/${b.transferOrderId}/lines`, tokenB, { lineNo: 1, productId: b.productId, sourceLocationId: b.locationId, destinationLocationId: b.location2Id, quantity: '1' })).body;
    b.transferOrderLineId = tol.id;

    // Admin fixtures (Slice G)
    const inv = (await post('/api/v1/admin/users/invite', tokenB, { email: `matrix-inv-${Date.now()}@example.test`, displayName: 'Matrix Inv' })).body;
    b.invitationId = inv.id;
    const role = (await post('/api/v1/admin/roles', tokenB, { code: `MROLE_${Date.now().toString().slice(-5)}`, name: 'Matrix Role' })).body;
    b.roleId = role.id;
    b.targetUserId = userBId;

    // Quality inspection fixture (Slice E) for tenant B
    await post('/api/v1/goods-receipts/submit', tokenB, { goodsReceiptId: b.grnId });
    await post('/api/v1/goods-receipts/post', tokenB, { goodsReceiptId: b.grnId });
    const qi = (await post('/api/v1/quality-inspections', tokenB, { goodsReceiptId: b.grnId })).body;
    b.qualityInspectionId = qi.id as string;
    const qiItems = await owner.query(
      'SELECT id FROM "InspectionItem" WHERE "organizationId"=$1 AND "qualityInspectionId"=$2 ORDER BY "id" LIMIT 1',
      [orgB.id, b.qualityInspectionId],
    );
    b.qualityInspectionItemId = qiItems.rows[0]?.id as string;

    // Transportation fixtures (Slice H) for tenant B
    const veh = (await post('/api/v1/transportation/vehicles', tokenB, { code: `VEH-${Date.now().toString().slice(-6)}`, name: 'Truck B', plateNumber: `PL-${Date.now().toString().slice(-5)}`, status: 'ACTIVE' })).body;
    b.vehicleId = veh.id as string;
    const drv = (await post('/api/v1/transportation/drivers', tokenB, { code: `DRV-${Date.now().toString().slice(-6)}`, fullName: 'Driver B', status: 'ACTIVE' })).body;
    b.driverId = drv.id as string;

    const soH = (await post('/api/v1/sales-orders', tokenB, { customerId: b.customerId, soNumber: `SOH-${Date.now().toString().slice(-6)}`, lines: [{ productId: b.productId, orderedQuantity: '1', sourceWarehouseId: b.warehouseId, sourceStorageLocationId: b.locationId }] })).body;
    b.salesOrderHId = soH.id as string;
    const soHLines = (await owner.query(`SELECT id FROM "SalesOrderLine" WHERE "salesOrderId"=$1 AND "organizationId"=$2 ORDER BY "lineNo" LIMIT 1`, [b.salesOrderHId, orgB.id])).rows;
    b.soLineHId = (soHLines[0] as { id: string } | undefined)?.id as string;
    await post('/api/v1/sales-orders/submit', tokenB, { salesOrderId: b.salesOrderHId });
    await post('/api/v1/sales-orders/approve', tokenBApprover, { salesOrderId: b.salesOrderHId });
    const ssH = (await post('/api/v1/sales-shipments', tokenB, { salesOrderId: b.salesOrderHId, shipmentNumber: `SSH-${Date.now().toString().slice(-6)}` })).body;
    b.postedSalesShipmentId = ssH.id as string;
    await post('/api/v1/sales-shipments/lines', tokenB, { shipmentId: b.postedSalesShipmentId, salesOrderLineId: b.soLineHId, lineNo: 1, shippedQuantity: '1', sourceState: 'ON_HAND' });
    await post('/api/v1/sales-shipments/submit', tokenB, { shipmentId: b.postedSalesShipmentId });
    await post('/api/v1/sales-shipments/post', tokenB, { shipmentId: b.postedSalesShipmentId });

    const ds = (await post('/api/v1/transportation/shipments', tokenB, { salesShipmentId: b.postedSalesShipmentId, vehicleId: b.vehicleId, driverId: b.driverId, note: 'matrix' })).body;
    b.deliveryShipmentId = ds.id as string;
  });

  type Case = {
    key: string;
    make: (ids: Record<string,string>) => { method: 'GET'|'POST'; path: string; body?: Record<string, unknown>; idempotent?: boolean };
    crossTenant: 'public' | 'self' | 'list' | 'path-resource' | 'body-resource' | 'no-resource';
    tenantResourceId?: (ids: Record<string,string>) => string; // for list isolation check
  };

  function cases(): Case[] {
    const c: Case[] = [];
    const post = (key: string, path: string | ((ids: Record<string,string>) => string), body: (ids: Record<string,string>) => Record<string, unknown>, crossTenant: Case['crossTenant'] = 'body-resource'): Case => ({
      key, crossTenant,
      make: (ids) => ({ method: 'POST', path: typeof path === 'function' ? path(ids) : path, body: body(ids), idempotent: true }),
    });
    const get = (key: string, path: (ids: Record<string,string>) => string, crossTenant: Case['crossTenant'] = 'list'): Case => ({
      key, crossTenant,
      make: (ids) => ({ method: 'GET', path: path(ids) }),
    });

    // Auth / health
    c.push({ key: 'GET /api/v1/health', crossTenant: 'public', make: () => ({ method: 'GET', path: '/api/v1/health' }) });
    c.push({ key: 'POST /api/v1/auth/login', crossTenant: 'public', make: () => ({ method: 'POST', path: '/api/v1/auth/login', body: { organizationSlug: 'x', email: 'x@example.test', password: 'x' } }) });
    c.push({ key: 'POST /api/v1/auth/register', crossTenant: 'public', make: () => ({ method: 'POST', path: '/api/v1/auth/register', body: { organizationName: '', organizationSlug: 'x', displayName: '', email: 'not-an-email', password: 'short' } }) });
    c.push({ key: 'GET /api/v1/auth/me', crossTenant: 'self', make: () => ({ method: 'GET', path: '/api/v1/auth/me' }) });
    c.push({ key: 'POST /api/v1/auth/logout', crossTenant: 'self', make: () => ({ method: 'POST', path: '/api/v1/auth/logout', body: {}, idempotent: false }) });

    // Catalog
    c.push(get('GET /api/v1/units', () => '/api/v1/units'));
    c.push(post('POST /api/v1/units', '/api/v1/units', (ids) => ({ code: `U${Date.now().toString().slice(-7)}`, name: 'X' }), 'no-resource'));
    c.push(get('GET /api/v1/categories', () => '/api/v1/categories'));
    c.push(post('POST /api/v1/categories', '/api/v1/categories', () => ({ name: `C${Date.now()}` }), 'no-resource'));
    c.push(get('GET /api/v1/products', () => '/api/v1/products'));
    c.push(post('POST /api/v1/products', '/api/v1/products', (ids) => ({ sku: `SKU${Date.now().toString().slice(-8)}`, name: 'P', productType: 'FINISHED_GOOD', baseUnitId: ids.unitId, trackLots: false, trackSerials: false }), 'body-resource'));
    c.push({ key: 'POST /api/v1/units/:id/update', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/units/${ids.unitId}/update`, body: { name: 'Unit Updated' }, idempotent: true }) });
    c.push({ key: 'POST /api/v1/categories/:id/update', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/categories/${ids.categoryId}/update`, body: { name: 'Cat Updated' }, idempotent: true }) });
    c.push({ key: 'POST /api/v1/products/:id/update', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/products/${ids.productId}/update`, body: { name: 'Product Updated' }, idempotent: true }) });
    c.push({ key: 'POST /api/v1/warehouses/:id/update', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/warehouses/${ids.warehouseId}/update`, body: { name: 'WH Updated' }, idempotent: true }) });
    c.push({ key: 'POST /api/v1/locations/:id/update', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/locations/${ids.locationId}/update`, body: { name: 'Loc Updated' }, idempotent: true }) });
    c.push({ key: 'POST /api/v1/products/:id/archive', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/products/${ids.productId}/archive`, body: {}, idempotent: true }) });
    c.push({ key: 'POST /api/v1/warehouses/:id/archive', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/warehouses/${ids.warehouseId}/archive`, body: {}, idempotent: true }) });
    c.push({ key: 'POST /api/v1/locations/:id/archive', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/locations/${ids.locationId}/archive`, body: {}, idempotent: true }) });
    c.push({ key: 'GET /api/v1/warehouse-zones', crossTenant: 'body-resource', make: (ids) => ({ method: 'GET', path: '/api/v1/warehouse-zones?warehouseId=' + ids.warehouseId }) });
    c.push({ key: 'POST /api/v1/warehouse-zones', crossTenant: 'body-resource', make: (ids) => ({ method: 'POST', path: '/api/v1/warehouse-zones', body: { warehouseId: ids.warehouseId, code: 'Z' + Date.now().toString().slice(-7), name: 'Zone' }, idempotent: true }) });
    c.push({ key: 'POST /api/v1/warehouse-zones/:id/update', crossTenant: 'path-resource', make: (ids) => ({ method: 'POST', path: `/api/v1/warehouse-zones/${ids.zoneId}/update`, body: { name: 'Zone Updated' }, idempotent: true }) });
    c.push(get('GET /api/v1/products/:id', (ids) => `/api/v1/products/${ids.productId}`, 'path-resource'));

    // Warehouses
    c.push(get('GET /api/v1/warehouses', () => '/api/v1/warehouses'));
    c.push(post('POST /api/v1/warehouses', '/api/v1/warehouses', (ids) => ({ siteId: ids.siteId, code: `W${Date.now().toString().slice(-6)}`, name: 'W' }), 'body-resource'));
    c.push(get('GET /api/v1/warehouses/:id', (ids) => `/api/v1/warehouses/${ids.warehouseId}`, 'path-resource'));
    c.push(get('GET /api/v1/locations', (ids) => `/api/v1/locations?warehouseId=${ids.warehouseId}`, 'body-resource'));
    c.push(post('POST /api/v1/locations', '/api/v1/locations', (ids) => ({ warehouseId: ids.warehouseId, warehouseZoneId: ids.zoneId, code: `L${Date.now().toString().slice(-6)}`, name: 'L', locationType: 'STORAGE' }), 'body-resource'));

    // Inventory
    c.push(get('GET /api/v1/inventory/balances', () => '/api/v1/inventory/balances'));
    c.push(get('GET /api/v1/inventory/movements', () => '/api/v1/inventory/movements'));
    c.push(get('GET /api/v1/inventory/reservations', () => '/api/v1/inventory/reservations'));
    c.push(get('GET /api/v1/inventory/reconciliation', () => '/api/v1/inventory/reconciliation', 'no-resource'));
    c.push(get('GET /api/v1/inventory/lots/:lotId/genealogy', (ids) => `/api/v1/inventory/lots/${ids.productId}/genealogy`, 'path-resource'));
    c.push(get('GET /api/v1/inventory/serials/:serialId/genealogy', (ids) => `/api/v1/inventory/serials/${ids.productId}/genealogy`, 'path-resource'));
    c.push(get('GET /api/v1/inventory/traceability/:documentType/:documentId', (ids) => `/api/v1/inventory/traceability/goods-receipt/${ids.grnId}`, 'path-resource'));
    c.push(post('POST /api/v1/inventory/movements/post', '/api/v1/inventory/movements/post', (ids) => ({ movementType: 'RECEIPT', quantity: '1', productId: ids.productId, destinationWarehouseId: ids.warehouseId, destinationLocationId: ids.locationId, destinationState: 'ON_HAND' })));
    c.push(post('POST /api/v1/inventory/movements/reverse', '/api/v1/inventory/movements/reverse', (ids) => ({ movementId: ids.movementId })));
    c.push(post('POST /api/v1/inventory/transfer-groups/reverse', '/api/v1/inventory/transfer-groups/reverse', (ids) => ({ transferGroupId: ids.transferGroupId })));
    c.push(post('POST /api/v1/inventory/reservations', '/api/v1/inventory/reservations', (ids) => ({ productId: ids.productId, warehouseId: ids.warehouseId, locationId: ids.locationId, quantity: '1' })));
    c.push(post('POST /api/v1/inventory/reservations/consume', '/api/v1/inventory/reservations/consume', (ids) => ({ reservationId: ids.reservationId, quantity: '1' })));
    c.push(post('POST /api/v1/inventory/reservations/release', '/api/v1/inventory/reservations/release', (ids) => ({ reservationId: ids.reservationId })));
    c.push({ key: 'POST /api/v1/inventory/reservations/expire', crossTenant: 'no-resource', make: () => ({ method: 'POST', path: '/api/v1/inventory/reservations/expire', body: {}, idempotent: true }) });

    // DB-3b adjustments/counts/discrepancies
    c.push(post('POST /api/v1/inventory/adjustments', '/api/v1/inventory/adjustments', (ids) => ({ productId: ids.productId, warehouseId: ids.warehouseId, locationId: ids.locationId, quantityDelta: '1', reasonCode: 'COUNT' })));
    c.push(post('POST /api/v1/inventory/adjustments/submit', '/api/v1/inventory/adjustments/submit', (ids) => ({ adjustmentId: ids.adjustmentId })));
    c.push(post('POST /api/v1/inventory/adjustments/approve', '/api/v1/inventory/adjustments/approve', (ids) => ({ adjustmentId: ids.adjustmentId })));
    c.push(post('POST /api/v1/inventory/adjustments/reject', '/api/v1/inventory/adjustments/reject', (ids) => ({ adjustmentId: ids.adjustmentId })));
    c.push(post('POST /api/v1/inventory/adjustments/post', '/api/v1/inventory/adjustments/post', (ids) => ({ adjustmentId: ids.adjustmentId })));
    c.push(post('POST /api/v1/inventory/counts', '/api/v1/inventory/counts', (ids) => ({ warehouseId: ids.warehouseId })));
    c.push(post('POST /api/v1/inventory/counts/lines', '/api/v1/inventory/counts/lines', (ids) => ({ countId: ids.countId, productId: ids.productId, locationId: ids.locationId, expectedQuantity: '0' })));
    c.push(post('POST /api/v1/inventory/counts/lines/record', '/api/v1/inventory/counts/lines/record', (ids) => ({ countLineId: ids.countLineId, countedQuantity: '1' })));
    c.push(post('POST /api/v1/inventory/counts/submit', '/api/v1/inventory/counts/submit', (ids) => ({ countId: ids.countId })));
    c.push(post('POST /api/v1/inventory/counts/approve', '/api/v1/inventory/counts/approve', (ids) => ({ countId: ids.countId })));
    c.push(post('POST /api/v1/inventory/counts/post', '/api/v1/inventory/counts/post', (ids) => ({ countId: ids.countId })));
    c.push(post('POST /api/v1/inventory/transfer-discrepancies', '/api/v1/inventory/transfer-discrepancies', (ids) => ({ transferGroupId: ids.transferGroupId, productId: ids.productId, quantity: '1' })));
    c.push(post('POST /api/v1/inventory/transfer-discrepancies/approve', '/api/v1/inventory/transfer-discrepancies/approve', (ids) => ({ discrepancyId: ids.discrepancyId })));
    c.push(post('POST /api/v1/inventory/transfer-discrepancies/cancel', '/api/v1/inventory/transfer-discrepancies/cancel', (ids) => ({ discrepancyId: ids.discrepancyId })));
    c.push(post('POST /api/v1/inventory/transfer-discrepancies/resolve', '/api/v1/inventory/transfer-discrepancies/resolve', (ids) => ({ discrepancyId: ids.discrepancyId, resolutionKind: 'WRITE_OFF', quantity: '1' })));

    // Manufacturing
    c.push(get('GET /api/v1/manufacturing/boms', () => '/api/v1/manufacturing/boms'));
    c.push(get('GET /api/v1/manufacturing/orders', () => '/api/v1/manufacturing/orders'));
    c.push(post('POST /api/v1/manufacturing/boms', '/api/v1/manufacturing/boms', (ids) => ({ bomNumber: `B${Date.now().toString().slice(-7)}`, productId: ids.productId, outputQuantity: '1' })));
    c.push(post('POST /api/v1/manufacturing/boms/lines', '/api/v1/manufacturing/boms/lines', (ids) => ({ bomId: ids.bomId, lineNo: 99, componentProductId: ids.componentProductId, quantity: '1' })));
    c.push(post('POST /api/v1/manufacturing/boms/activate', '/api/v1/manufacturing/boms/activate', (ids) => ({ bomId: ids.bomId })));
    c.push(post('POST /api/v1/manufacturing/boms/archive', '/api/v1/manufacturing/boms/archive', (ids) => ({ bomId: ids.bomId })));
    c.push(post('POST /api/v1/manufacturing/orders', '/api/v1/manufacturing/orders', (ids) => ({ orderNumber: `MO${Date.now().toString().slice(-7)}`, bomId: ids.bomId, destinationWarehouseId: ids.warehouseId, destinationLocationId: ids.locationId })));
    c.push(post('POST /api/v1/manufacturing/orders/components', '/api/v1/manufacturing/orders/components', (ids) => ({ orderId: ids.bomId, lineNo: 1, componentProductId: ids.componentProductId, sourceWarehouseId: ids.warehouseId, sourceLocationId: ids.locationId, quantity: '1' })));
    c.push(post('POST /api/v1/manufacturing/orders/post', '/api/v1/manufacturing/orders/post', (ids) => ({ orderId: ids.bomId })));
    c.push(post('POST /api/v1/manufacturing/orders/reverse', '/api/v1/manufacturing/orders/reverse', (ids) => ({ orderId: ids.bomId })));

    // Supply chain
    c.push(get('GET /api/v1/suppliers', () => '/api/v1/suppliers'));
    c.push(post('POST /api/v1/suppliers', '/api/v1/suppliers', () => ({ code: `SUP${Date.now().toString().slice(-7)}`, name: 'S' }), 'no-resource'));
    c.push(get('GET /api/v1/purchase-orders', () => '/api/v1/purchase-orders'));
    c.push(post('POST /api/v1/purchase-orders', '/api/v1/purchase-orders', (ids) => ({ supplierId: ids.supplierId, poNumber: `PO${Date.now().toString().slice(-7)}` })));
    c.push(post('POST /api/v1/purchase-orders/submit', '/api/v1/purchase-orders/submit', (ids) => ({ purchaseOrderId: ids.poId })));
    c.push(post('POST /api/v1/purchase-orders/approve', '/api/v1/purchase-orders/approve', (ids) => ({ purchaseOrderId: ids.poId })));
    c.push(post('POST /api/v1/purchase-orders/reject', '/api/v1/purchase-orders/reject', (ids) => ({ purchaseOrderId: ids.poId })));
    c.push(post('POST /api/v1/purchase-orders/cancel', '/api/v1/purchase-orders/cancel', (ids) => ({ purchaseOrderId: ids.poId })));
    c.push(post('POST /api/v1/purchase-orders/lines', '/api/v1/purchase-orders/lines', (ids) => ({ purchaseOrderId: ids.poId, lineNo: 99, productId: ids.productId, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: ids.warehouseId, locationId: ids.locationId })));

    c.push(get('GET /api/v1/goods-receipts', () => '/api/v1/goods-receipts'));
    c.push(post('POST /api/v1/goods-receipts', '/api/v1/goods-receipts', (ids) => ({ purchaseOrderId: ids.poId, receiptNumber: `GRN${Date.now().toString().slice(-7)}` })));
    c.push(post('POST /api/v1/goods-receipts/lines', '/api/v1/goods-receipts/lines', (ids) => ({ goodsReceiptId: ids.grnId, purchaseOrderLineId: ids.poLineId, lineNo: 99, receivedQuantity: '1' })));
    c.push(post('POST /api/v1/goods-receipts/submit', '/api/v1/goods-receipts/submit', (ids) => ({ goodsReceiptId: ids.grnId })));
    c.push(post('POST /api/v1/goods-receipts/post', '/api/v1/goods-receipts/post', (ids) => ({ goodsReceiptId: ids.grnId })));
    c.push(post('POST /api/v1/goods-receipts/reverse', '/api/v1/goods-receipts/reverse', (ids) => ({ goodsReceiptId: ids.grnId })));

    // Quality inspection (Slice E)
    c.push(get('GET /api/v1/quality-inspections', () => '/api/v1/quality-inspections'));
    c.push(post('POST /api/v1/quality-inspections', '/api/v1/quality-inspections', (ids) => ({ goodsReceiptId: ids.grnId })));
    c.push(post('POST /api/v1/quality-inspections/items', '/api/v1/quality-inspections/items', (ids) => ({ inspectionItemId: ids.qualityInspectionItemId, status: 'PASSED' })));
    c.push(post('POST /api/v1/quality-inspections/approve', '/api/v1/quality-inspections/approve', (ids) => ({ qualityInspectionId: ids.qualityInspectionId })));

    c.push(get('GET /api/v1/customers', () => '/api/v1/customers'));
    c.push(post('POST /api/v1/customers', '/api/v1/customers', () => ({ code: `CUS${Date.now().toString().slice(-7)}`, name: 'C' }), 'no-resource'));
    c.push(get('GET /api/v1/sales-orders', () => '/api/v1/sales-orders'));
    c.push(post('POST /api/v1/sales-orders', '/api/v1/sales-orders', (ids) => ({ customerId: ids.customerId, soNumber: `SO${Date.now().toString().slice(-7)}`, lines: [{ productId: ids.productId, orderedQuantity: '1', sourceWarehouseId: ids.warehouseId, sourceStorageLocationId: ids.locationId }] })));
    c.push(post('POST /api/v1/sales-orders/lines', '/api/v1/sales-orders/lines', (ids) => ({ salesOrderId: ids.soId, lineNo: 99, productId: ids.productId, orderedQuantity: '1', overShipmentTolerance: '0', sourceWarehouseId: ids.warehouseId, sourceStorageLocationId: ids.locationId })));
    c.push(post('POST /api/v1/sales-orders/submit', '/api/v1/sales-orders/submit', (ids) => ({ salesOrderId: ids.soId })));
    c.push(post('POST /api/v1/sales-orders/approve', '/api/v1/sales-orders/approve', (ids) => ({ salesOrderId: ids.soId })));
    c.push(post('POST /api/v1/sales-orders/reject', '/api/v1/sales-orders/reject', (ids) => ({ salesOrderId: ids.soId })));
    c.push(post('POST /api/v1/sales-orders/cancel', '/api/v1/sales-orders/cancel', (ids) => ({ salesOrderId: ids.soId })));

    c.push(get('GET /api/v1/sales-shipments', () => '/api/v1/sales-shipments'));
    c.push(post('POST /api/v1/sales-shipments', '/api/v1/sales-shipments', (ids) => ({ salesOrderId: ids.soId, shipmentNumber: `SHP${Date.now().toString().slice(-7)}` })));
    c.push(post('POST /api/v1/sales-shipments/lines', '/api/v1/sales-shipments/lines', (ids) => ({ shipmentId: ids.shipmentId, salesOrderLineId: ids.soLineId, lineNo: 1, shippedQuantity: '1' })));
    c.push(post('POST /api/v1/sales-shipments/submit', '/api/v1/sales-shipments/submit', (ids) => ({ shipmentId: ids.shipmentId })));
    c.push(post('POST /api/v1/sales-shipments/post', '/api/v1/sales-shipments/post', (ids) => ({ shipmentId: ids.shipmentId })));
    c.push(post('POST /api/v1/sales-shipments/reverse', '/api/v1/sales-shipments/reverse', (ids) => ({ shipmentId: ids.shipmentId })));

    c.push(get('GET /api/v1/customer-returns', () => '/api/v1/customer-returns'));
    c.push(post('POST /api/v1/customer-returns', '/api/v1/customer-returns', (ids) => ({ salesOrderId: ids.soId, returnNumber: `CR${Date.now().toString().slice(-7)}` })));
    c.push(post('POST /api/v1/customer-returns/lines', '/api/v1/customer-returns/lines', (ids) => ({ customerReturnId: ids.customerReturnId, salesShipmentLineId: ids.shipmentLineId, lineNo: 1, returnedQuantity: '1' })));
    c.push(post('POST /api/v1/customer-returns/submit', '/api/v1/customer-returns/submit', (ids) => ({ customerReturnId: ids.customerReturnId })));
    c.push(post('POST /api/v1/customer-returns/post', '/api/v1/customer-returns/post', (ids) => ({ customerReturnId: ids.customerReturnId })));
    c.push(post('POST /api/v1/customer-returns/reverse', '/api/v1/customer-returns/reverse', (ids) => ({ customerReturnId: ids.customerReturnId })));
    c.push(post('POST /api/v1/customer-returns/dispositions', '/api/v1/customer-returns/dispositions', (ids) => ({ customerReturnLineId: ids.customerReturnLineId, dispositionKind: 'RESTOCK' })));
    c.push(post('POST /api/v1/customer-returns/dispositions/approve', '/api/v1/customer-returns/dispositions/approve', (ids) => ({ dispositionId: ids.customerReturnDispositionId })));

    c.push(get('GET /api/v1/supplier-returns', () => '/api/v1/supplier-returns'));
    c.push(post('POST /api/v1/supplier-returns', '/api/v1/supplier-returns', (ids) => ({ purchaseOrderId: ids.poId, returnNumber: `SR${Date.now().toString().slice(-7)}` })));
    c.push(post('POST /api/v1/supplier-returns/lines', '/api/v1/supplier-returns/lines', (ids) => ({ supplierReturnId: ids.supplierReturnId, purchaseOrderLineId: ids.poLineId, lineNo: 1, returnedQuantity: '1' })));
    c.push(post('POST /api/v1/supplier-returns/submit', '/api/v1/supplier-returns/submit', (ids) => ({ supplierReturnId: ids.supplierReturnId })));
    c.push(post('POST /api/v1/supplier-returns/post', '/api/v1/supplier-returns/post', (ids) => ({ supplierReturnId: ids.supplierReturnId })));
    c.push(post('POST /api/v1/supplier-returns/reverse', '/api/v1/supplier-returns/reverse', (ids) => ({ supplierReturnId: ids.supplierReturnId })));

    c.push(get('GET /api/v1/transfer-orders', () => '/api/v1/transfer-orders', 'list'));
    c.push(get('GET /api/v1/transfer-orders/:id', (ids) => `/api/v1/transfer-orders/${ids.transferOrderId}`, 'path-resource'));
    c.push(post('POST /api/v1/transfer-orders', '/api/v1/transfer-orders', (ids) => ({ transferNumber: `TO${Date.now().toString().slice(-7)}`, sourceWarehouseId: ids.warehouseId, destinationWarehouseId: ids.warehouse2Id }), 'no-resource'));
    c.push(post('POST /api/v1/transfer-orders/:id/lines', (ids) => `/api/v1/transfer-orders/${ids.transferOrderId}/lines`, (ids) => ({ lineNo: 99, productId: ids.productId, sourceLocationId: ids.locationId, destinationLocationId: ids.location2Id, quantity: '1' }), 'path-resource'));
    c.push(post('POST /api/v1/transfer-orders/:id/approve', (ids) => `/api/v1/transfer-orders/${ids.transferOrderId}/approve`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/transfer-orders/:id/dispatch', (ids) => `/api/v1/transfer-orders/${ids.transferOrderId}/dispatch`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/transfer-orders/:id/receive', (ids) => `/api/v1/transfer-orders/${ids.transferOrderId}/receive`, (ids) => ({ lineId: ids.transferOrderLineId, receivedQuantity: '1' }), 'path-resource'));
    c.push(post('POST /api/v1/transfer-orders/:id/cancel', (ids) => `/api/v1/transfer-orders/${ids.transferOrderId}/cancel`, () => ({ reason: 'test' }), 'path-resource'));

    c.push(get('GET /api/v1/reports/low-stock', () => '/api/v1/reports/low-stock', 'list'));
    c.push(get('GET /api/v1/reports/stock-by-warehouse-lot', () => '/api/v1/reports/stock-by-warehouse-lot', 'list'));
    c.push(get('GET /api/v1/reports/movement-history', () => '/api/v1/reports/movement-history', 'list'));
    c.push(get('GET /api/v1/reports/supplier-performance', () => '/api/v1/reports/supplier-performance', 'list'));
    c.push(get('GET /api/v1/reports/production-consumption-variance', () => '/api/v1/reports/production-consumption-variance', 'list'));
    c.push(get('GET /api/v1/reports/transfer-discrepancies', () => '/api/v1/reports/transfer-discrepancies', 'list'));
    c.push(get('GET /api/v1/reports/returns-summary', () => '/api/v1/reports/returns-summary', 'list'));
    c.push(get('GET /api/v1/reports/expiring-lots', () => '/api/v1/reports/expiring-lots', 'list'));
    c.push(get('GET /api/v1/reports/inventory-valuation', () => '/api/v1/reports/inventory-valuation', 'list'));
    // Slice G admin
    c.push(get('GET /api/v1/admin/users', () => '/api/v1/admin/users', 'list'));
    c.push(get('GET /api/v1/admin/users/:id', (ids) => `/api/v1/admin/users/${ids.targetUserId}`, 'path-resource'));
    c.push(post('POST /api/v1/admin/users/invite', '/api/v1/admin/users/invite', () => ({ email: `mx-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`, displayName: 'MX' }), 'no-resource'));
    c.push(get('GET /api/v1/admin/invitations', () => '/api/v1/admin/invitations', 'list'));
    c.push(post('POST /api/v1/admin/invitations/:id/revoke', (ids) => `/api/v1/admin/invitations/${ids.invitationId}/revoke`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/admin/users/:id/deactivate', (ids) => `/api/v1/admin/users/${ids.targetUserId}/deactivate`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/admin/users/:id/reactivate', (ids) => `/api/v1/admin/users/${ids.targetUserId}/reactivate`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/admin/users/:id/roles/assign', (ids) => `/api/v1/admin/users/${ids.targetUserId}/roles/assign`, (ids) => ({ roleId: ids.roleId }), 'path-resource'));
    c.push(post('POST /api/v1/admin/users/:id/roles/remove', (ids) => `/api/v1/admin/users/${ids.targetUserId}/roles/remove`, (ids) => ({ roleId: ids.roleId }), 'path-resource'));
    c.push(get('GET /api/v1/admin/roles', () => '/api/v1/admin/roles', 'list'));
    c.push(post('POST /api/v1/admin/roles', '/api/v1/admin/roles', () => ({ code: `MR${Date.now().toString().slice(-6)}`, name: 'MR' }), 'no-resource'));
    c.push(post('POST /api/v1/admin/roles/:id/update', (ids) => `/api/v1/admin/roles/${ids.roleId}/update`, () => ({ name: 'Updated' }), 'path-resource'));
    c.push(post('POST /api/v1/admin/roles/:id/delete', (ids) => `/api/v1/admin/roles/${ids.roleId}/delete`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/admin/roles/:id/permissions/grant', (ids) => `/api/v1/admin/roles/${ids.roleId}/permissions/grant`, () => ({ permissionCode: 'products.read' }), 'path-resource'));
    c.push(post('POST /api/v1/admin/roles/:id/permissions/revoke', (ids) => `/api/v1/admin/roles/${ids.roleId}/permissions/revoke`, () => ({ permissionCode: 'products.read' }), 'path-resource'));
    c.push(get('GET /api/v1/admin/audit-logs', () => '/api/v1/admin/audit-logs', 'list'));
    c.push({ key: 'POST /api/v1/admin/invitations/accept', crossTenant: 'public', make: (_ids) => ({ method: 'POST', path: '/api/v1/admin/invitations/accept', body: { organizationSlug: 'nope', token: 'nope', password: 'TestPassword123!' }, idempotent: true }) });

    // Slice H: Transportation and Delivery
    c.push(get('GET /api/v1/transportation/vehicles', () => '/api/v1/transportation/vehicles', 'list'));
    c.push(post('POST /api/v1/transportation/vehicles', '/api/v1/transportation/vehicles', () => ({ code: `V${Date.now().toString().slice(-7)}`, name: 'Vehicle', status: 'ACTIVE' }), 'no-resource'));
    c.push(get('GET /api/v1/transportation/vehicles/:id', (ids) => `/api/v1/transportation/vehicles/${ids.vehicleId}`, 'path-resource'));
    c.push(post('POST /api/v1/transportation/vehicles/:id/update', (ids) => `/api/v1/transportation/vehicles/${ids.vehicleId}/update`, () => ({ code: `VU${Date.now().toString().slice(-6)}`, name: 'Vehicle Updated', status: 'ACTIVE' }), 'path-resource'));
    c.push(get('GET /api/v1/transportation/drivers', () => '/api/v1/transportation/drivers', 'list'));
    c.push(post('POST /api/v1/transportation/drivers', '/api/v1/transportation/drivers', () => ({ code: `D${Date.now().toString().slice(-7)}`, fullName: 'Driver', status: 'ACTIVE' }), 'no-resource'));
    c.push(get('GET /api/v1/transportation/drivers/:id', (ids) => `/api/v1/transportation/drivers/${ids.driverId}`, 'path-resource'));
    c.push(post('POST /api/v1/transportation/drivers/:id/update', (ids) => `/api/v1/transportation/drivers/${ids.driverId}/update`, () => ({ code: `DU${Date.now().toString().slice(-6)}`, fullName: 'Driver Updated', status: 'ACTIVE' }), 'path-resource'));
    c.push(get('GET /api/v1/transportation/shipments', () => '/api/v1/transportation/shipments', 'list'));
    c.push(post('POST /api/v1/transportation/shipments', '/api/v1/transportation/shipments', (ids) => ({ salesShipmentId: ids.postedSalesShipmentId, vehicleId: ids.vehicleId, driverId: ids.driverId }), 'body-resource'));
    c.push(get('GET /api/v1/transportation/shipments/:id', (ids) => `/api/v1/transportation/shipments/${ids.deliveryShipmentId}`, 'path-resource'));
    c.push(post('POST /api/v1/transportation/shipments/:id/dispatch', (ids) => `/api/v1/transportation/shipments/${ids.deliveryShipmentId}/dispatch`, () => ({}), 'path-resource'));
    c.push(post('POST /api/v1/transportation/shipments/:id/report-exception', (ids) => `/api/v1/transportation/shipments/${ids.deliveryShipmentId}/report-exception`, () => ({ reason: 'Delay' }), 'path-resource'));
    c.push(post('POST /api/v1/transportation/shipments/:id/resolve-exception', (ids) => `/api/v1/transportation/shipments/${ids.deliveryShipmentId}/resolve-exception`, () => ({ resolutionNote: 'Resolved' }), 'path-resource'));
    c.push(post('POST /api/v1/transportation/shipments/:id/confirm-delivery', (ids) => `/api/v1/transportation/shipments/${ids.deliveryShipmentId}/confirm-delivery`, () => ({ recipientName: 'Receiver', deliveredAt: new Date().toISOString(), proofReference: 'POD-MX' }), 'path-resource'));
    c.push(post('POST /api/v1/transportation/shipments/:id/cancel', (ids) => `/api/v1/transportation/shipments/${ids.deliveryShipmentId}/cancel`, () => ({ reason: 'Cancel' }), 'path-resource'));
    return c;
  }
  const allCases = cases();

  const caseByKey = new Map(allCases.map((c) => [c.key, c]));
  const route401 = routes.filter((r) => !r.public);
  const route403 = routes.filter((r) => !r.public && !r.self);
  const routeCrossTenant = routes.filter((r) => !r.public && !r.self);
  let internalErrorCount = 0;

  it('covers every registered route exactly once', () => {
    const caseKeys = allCases.map((c) => c.key).sort();
    const routeKeys = routes.map((r) => r.key).sort();
    const missing = routeKeys.filter((k) => !caseKeys.includes(k));
    const extra = caseKeys.filter((k) => !routeKeys.includes(k));
    expect({ missing, extra, routeCount: routes.length, caseCount: allCases.length }).toEqual({
      missing: [], extra: [], routeCount: routes.length, caseCount: routes.length,
    });
  });

  it('prints route/test count summary', () => {
    const summary = { routes: routes.length, cases: allCases.length, tests401: route401.length, tests403: route403.length, testsCrossTenant: routeCrossTenant.length };
    console.log('SECURITY_MATRIX_COUNTS ' + JSON.stringify(summary));
    expect(summary.routes).toBe(summary.cases);
  });

  it.each(route401.map((r) => [r.key]))('401 unauthenticated: %s', async (key: string) => {
    const c = caseByKey.get(key);
    if (!c) throw new Error(`missing case for ${key}`);
    const req = c.make(b);
    let r = api()[req.method.toLowerCase() as 'get' | 'post'](req.path);
    if (req.idempotent) r = r.set('Idempotency-Key', randomUUID());
    if (req.body) r = r.send(req.body);
    const res = await r;
    if (res.status >= 500) { internalErrorCount += 1; console.error('INTERNAL_ERROR_ROUTE_401', key, res.status, JSON.stringify(res.body).slice(0, 200)); }
    expect(res.status).toBe(401);
  });

  it.each(route403.map((r) => [r.key]))('403 missing permission: %s', async (key: string) => {
    const c = caseByKey.get(key);
    if (!c) throw new Error(`missing case for ${key}`);
    const req = c.make(b);
    let r = api()[req.method.toLowerCase() as 'get' | 'post'](req.path).set(auth(tokenANoPerms));
    if (req.idempotent) r = r.set('Idempotency-Key', randomUUID());
    if (req.body) r = r.send(req.body);
    const res = await r;
    if (res.status >= 500) { internalErrorCount += 1; console.error('INTERNAL_ERROR_ROUTE_403', key, res.status, JSON.stringify(res.body).slice(0, 200)); }
    expect(res.status).toBe(403);
  });

  it('separation-of-duties: approver cannot be creator for PO/SO approval and reject', async () => {
    const sup = (await post('/api/v1/suppliers', tokenA, { code: `SODS-${Date.now().toString().slice(-7)}`, name: 'S' })).body;
    const site = await createSite(owner, orgA.id);
    const wh = await createWarehouse(owner, { organizationId: orgA.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, orgA.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: orgA.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = (await post('/api/v1/units', tokenA, { code: `SODU${Date.now().toString().slice(-5)}`, name: 'U' })).body;
    const prod = (await post('/api/v1/products', tokenA, { sku: `SODP${Date.now().toString().slice(-6)}`, name: 'P', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false })).body;
    const poRes = await post('/api/v1/purchase-orders', tokenA, { supplierId: sup.id, poNumber: `SODPO${Date.now().toString().slice(-5)}` });
    expect(poRes.status).toBe(201);
    await post('/api/v1/purchase-orders/lines', tokenA, { purchaseOrderId: poRes.body.id, lineNo: 1, productId: prod.id, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: wh.id, locationId: loc.id });
    await post('/api/v1/purchase-orders/submit', tokenA, { purchaseOrderId: poRes.body.id });
    const selfApprove = await api().post('/api/v1/purchase-orders/approve').set(auth(tokenA)).set(idem()).send({ purchaseOrderId: poRes.body.id });
    expect([400, 403, 409]).toContain(selfApprove.status);
    const selfReject = await api().post('/api/v1/purchase-orders/reject').set(auth(tokenA)).set(idem()).send({ purchaseOrderId: poRes.body.id });
    expect([400, 403, 409]).toContain(selfReject.status);

    const cust = (await post('/api/v1/customers', tokenA, { code: `SODC${Date.now().toString().slice(-5)}`, name: 'C' })).body;
    const soRes = await post('/api/v1/sales-orders', tokenA, { customerId: cust.id, soNumber: `SODSO${Date.now().toString().slice(-5)}`, lines: [{ productId: prod.id, orderedQuantity: '1', sourceWarehouseId: wh.id, sourceStorageLocationId: loc.id }] });
    expect(soRes.status).toBe(201);
    await post('/api/v1/sales-orders/submit', tokenA, { salesOrderId: soRes.body.id });
    const selfApproveSo = await api().post('/api/v1/sales-orders/approve').set(auth(tokenA)).set(idem()).send({ salesOrderId: soRes.body.id });
    expect([400, 403, 409]).toContain(selfApproveSo.status);
    const selfRejectSo = await api().post('/api/v1/sales-orders/reject').set(auth(tokenA)).set(idem()).send({ salesOrderId: soRes.body.id });
    expect([400, 403, 409]).toContain(selfRejectSo.status);
  });

  it.each(routeCrossTenant.map((r) => [r.key]))('cross-tenant: %s', async (key: string) => {
    const c = caseByKey.get(key);
    if (!c) throw new Error(`missing case for ${key}`);
    const req = c.make(b); // uses tenant B resource IDs
    let r = api()[req.method.toLowerCase() as 'get' | 'post'](req.path).set(auth(tokenA)); // caller is tenant A
    if (req.idempotent) r = r.set('Idempotency-Key', randomUUID());
    if (req.body) r = r.send(req.body);
    const res = await r;
    if (res.status >= 500) {
      internalErrorCount += 1;
      console.error('INTERNAL_ERROR_ROUTE', key, res.status, JSON.stringify(res.body).slice(0, 300));
    }

    if (c.crossTenant === 'list' || c.crossTenant === 'no-resource') {
      // List endpoints: must not leak tenant B data. For no-resource commands (create), caller tenant owns created resource; 404 is not applicable.
      if (c.crossTenant === 'list') {
        expect(res.status).toBe(200);
        const items = Array.isArray(res.body) ? res.body : res.body?.items;
        const ids = Array.isArray(items) ? (items as Array<{ id?: string }>).map((x) => x?.id).filter((v): v is string => typeof v === 'string') : [];
        const leaked = Object.values(b).filter((id) => ids.includes(id));
        expect(leaked).toEqual([]);
      } else {
        // no-resource create: should not 500; may succeed (creates in A tenant) or 400 validation. Not a cross-tenant leak.
        expect(res.status).toBeLessThan(500);
      }
      return;
    }

    // crossTenant: path-resource or body-resource
    expect(res.status).toBe(404);
    expect(res.body?.error?.code).toBe('RESOURCE_NOT_FOUND');
  });

  afterAll(async () => {
    console.log('INTERNAL_ERROR count: ' + internalErrorCount);
    expect(internalErrorCount).toBe(0);
    await app?.close();
    await owner?.end();
  });
});















