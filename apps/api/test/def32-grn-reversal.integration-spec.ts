// @ts-ignore
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createRole,
  createRuntimePool,
  createSite,
  createStorageLocation,
  createUser,
  createWarehouse,
  getWarehouseZoneByCode,
} from './helpers/db.js';
import {
  DB5B_PERMISSIONS,
  addPurchaseOrderLine,
  approvePurchaseOrder,
  createActor,
  createGoodsReceipt,
  createPurchaseOrder,
  createSupplier,
  createSupplierReturn,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postGoodsReceipt,
  postMovement,
  postSupplierReturn,
  recordGoodsReceiptLine,
  recordSupplierReturnLine,
  reverseGoodsReceipt,
  reverseSupplierReturn,
  setupInventoryOrg,
  submitGoodsReceipt,
  submitPurchaseOrder,
} from './helpers/inventory.js';

jest.setTimeout(180000);

describe('DEF-32 GRN reversal rejection (runtime)', () => {
  let owner: Pool;
  let runtime: Pool;

  beforeAll(() => {
    owner = createOwnerPool();
    runtime = createRuntimePool();
  });

  afterAll(async () => {
    await runtime.end();
    await owner.end();
  });

  const rand = () => Math.random().toString(16).slice(2, 8);

  async function seedStock(fx: any, qty: string): Promise<string> {
    const mk = movementKey('seed');
    return postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: mk.key,
      hash: mk.hash,
      movementType: 'RECEIPT',
      quantity: qty,
      productId: fx.product.id,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationState: 'ON_HAND',
    });
  }

  async function createApprovedPo(
    fx: any,
    opts: { ordered?: string } = {},
  ): Promise<{ poId: string; lineId: string }> {
    const supplierId = await createSupplier(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sup'),
      hash: hashPayload({ s: 1 }),
      code: `SUP-${rand()}`,
      name: 'Supplier A',
    });
    const poId = await createPurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('po'),
      hash: hashPayload({ p: 1 }),
      supplierId,
      poNumber: `PO-${rand()}`,
    });
    const lineId = await addPurchaseOrderLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('pol'),
      hash: hashPayload({ l: 1 }),
      poId,
      lineNo: 1,
      productId: fx.product.id,
      orderedQuantity: opts.ordered ?? '10',
      overReceiptTolerance: '0',
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    await submitPurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('pos'),
      hash: hashPayload({ s: 2 }),
      poId,
    });
    const approver = await createActor(owner, fx.org.id, DB5B_PERMISSIONS);
    await approvePurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: approver.id,
      key: key('poa'),
      hash: hashPayload({ a: 1 }),
      poId,
    });
    return { poId, lineId };
  }

  async function makeReceipt(
    fx: any,
    args: { poId: string; lineId: string; qty: string },
  ): Promise<{ grId: string; grLineId: string; movementId: string }> {
    const grId = await createGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('gr'),
      hash: hashPayload({ g: 1 }),
      purchaseOrderId: args.poId,
      receiptNumber: `GR-${rand()}`,
    });
    const grLineId = await recordGoodsReceiptLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grl'),
      hash: hashPayload({ gl: 1 }),
      goodsReceiptId: grId,
      purchaseOrderLineId: args.lineId,
      lineNo: 1,
      receivedQuantity: args.qty,
    });
    await submitGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grs'),
      hash: hashPayload({ gs: 1 }),
      goodsReceiptId: grId,
    });
    await postGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grp'),
      hash: hashPayload({ gp: 1 }),
      goodsReceiptId: grId,
    });
    const movement = await owner.query<{ movementId: string }>(
      `SELECT "movementId" FROM "GoodsReceiptLine" WHERE "organizationId"=$1 AND "id"=$2`,
      [fx.org.id, grLineId],
    );
    return { grId, grLineId, movementId: movement.rows[0]!.movementId };
  }

  async function makeSupplierReturn(fx: any, poId: string): Promise<string> {
    return createSupplierReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sr'),
      hash: hashPayload({ sr: 1 }),
      purchaseOrderId: poId,
      returnNumber: `SR-${rand()}`,
    });
  }

  async function postSupplierReturnWithLine(
    fx: any,
    args: { poId: string; lineId: string; qty: string },
  ): Promise<string> {
    const srId = await makeSupplierReturn(fx, args.poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('srl'),
      hash: hashPayload({ srl: 1 }),
      supplierReturnId: srId,
      purchaseOrderLineId: args.lineId,
      lineNo: 1,
      returnedQuantity: args.qty,
    });
    await postSupplierReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('srp'),
      hash: hashPayload({ srp: 1 }),
      supplierReturnId: srId,
    });
    return srId;
  }

  async function getPoLineState(orgId: string, lineId: string) {
    const r = await owner.query<{ received: string; returned: string }>(
      `SELECT "receivedQuantity"::text AS received, "returnedQuantity"::text AS returned
         FROM "PurchaseOrderLine"
        WHERE "organizationId"=$1 AND "id"=$2`,
      [orgId, lineId],
    );
    return r.rows[0]!;
  }

  async function getGrState(orgId: string, grId: string) {
    const r = await owner.query<{
      status: string;
      reversedAt: Date | null;
      reversedByUserId: string | null;
    }>(
      `SELECT "status"::text AS status, "reversedAt", "reversedByUserId"
         FROM "GoodsReceipt"
        WHERE "organizationId"=$1 AND "id"=$2`,
      [orgId, grId],
    );
    return r.rows[0]!;
  }

  async function getPoStatus(orgId: string, poId: string): Promise<string> {
    const r = await owner.query<{ status: string }>(
      `SELECT "status"::text AS status FROM "PurchaseOrder"
        WHERE "organizationId"=$1 AND "id"=$2`,
      [orgId, poId],
    );
    return r.rows[0]!.status;
  }

  async function countReversals(orgId: string, movementId: string): Promise<number> {
    const r = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "StockMovement"
        WHERE "organizationId"=$1 AND "reversalOfMovementId"=$2`,
      [orgId, movementId],
    );
    return Number(r.rows[0]!.n);
  }

  it('rejects GRN reversal after supplier return with grn_reversal_exceeded and leaves state unchanged', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '6');
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
    const gr = await makeReceipt(fx, { poId, lineId, qty: '6' });

    // 6 seed + 6 receipt = 12, then supplier return 2 -> 10.
    const srId = await postSupplierReturnWithLine(fx, { poId, lineId, qty: '2' });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000');
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '6.000000',
      returned: '2.000000',
    });
    expect(await getPoStatus(fx.org.id, poId)).toBe('PARTIALLY_RECEIVED');

    // Reversal would set receivedQuantity to 0 while returnedQuantity is 2.
    await expect(
      reverseGoodsReceipt(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('grr'),
        hash: hashPayload({ g: 1 }),
        goodsReceiptId: gr.grId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'grn_reversal_exceeded' });

    // No state change on the rejected reversal.
    expect(await getGrState(fx.org.id, gr.grId)).toEqual({
      status: 'POSTED',
      reversedAt: null,
      reversedByUserId: null,
    });
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '6.000000',
      returned: '2.000000',
    });
    expect(await getPoStatus(fx.org.id, poId)).toBe('PARTIALLY_RECEIVED');
    bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000');
    expect(await countReversals(fx.org.id, gr.movementId)).toBe(0);

    // Rejected transaction rolled back its idempotency claim and audit record.
    const idem = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "IdempotencyRecord"
        WHERE "organizationId"=$1 AND "operation"='reverse_goods_receipt'`,
      [fx.org.id],
    );
    expect(Number(idem.rows[0]!.n)).toBe(0);
    const audit = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "AuditLog"
        WHERE "organizationId"=$1 AND "targetType"='GoodsReceipt' AND "targetId"=$2
          AND "action"='purchasing.receipt.reversed'`,
      [fx.org.id, gr.grId],
    );
    expect(Number(audit.rows[0]!.n)).toBe(0);

    // Sanity: the supplier return is still POSTED and the invariant holds.
    const srStatus = await owner.query<{ status: string }>(
      `SELECT "status"::text AS status FROM "SupplierReturn" WHERE "organizationId"=$1 AND "id"=$2`,
      [fx.org.id, srId],
    );
    expect(srStatus.rows[0]!.status).toBe('POSTED');
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('reversing the supplier return first frees the guard and the GRN reversal succeeds', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '6');
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
    const gr = await makeReceipt(fx, { poId, lineId, qty: '6' });
    const srId = await postSupplierReturnWithLine(fx, { poId, lineId, qty: '2' });

    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('srr'),
      hash: hashPayload({ r: 1 }),
      supplierReturnId: srId,
    });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('12.000000'); // 6 seed + 6 receipt
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '6.000000',
      returned: '0.000000',
    });

    await reverseGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grr'),
      hash: hashPayload({ g: 1 }),
      goodsReceiptId: gr.grId,
    });
    expect(await getGrState(fx.org.id, gr.grId)).toMatchObject({
      status: 'REVERSED',
      reversedByUserId: fx.actor.id,
    });
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '0.000000',
      returned: '0.000000',
    });
    expect(await getPoStatus(fx.org.id, poId)).toBe('APPROVED');
    expect(await countReversals(fx.org.id, gr.movementId)).toBe(1);
    bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('6.000000'); // seed stock remains
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('boundary: allows reversal when returnedQuantity equals post-reversal receivedQuantity', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
    const gr4 = await makeReceipt(fx, { poId, lineId, qty: '4' });
    const gr2 = await makeReceipt(fx, { poId, lineId, qty: '2' });
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '6.000000',
      returned: '0.000000',
    });

    // Return 2 of the 6 received: stock 6 -> 4.
    await postSupplierReturnWithLine(fx, { poId, lineId, qty: '2' });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('4.000000');

    // Reversing the 4-unit receipt leaves received=2 and returned=2: boundary allowed.
    await reverseGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grr4'),
      hash: hashPayload({ g: 4 }),
      goodsReceiptId: gr4.grId,
    });
    expect(await getGrState(fx.org.id, gr4.grId)).toMatchObject({ status: 'REVERSED' });
    expect(await getGrState(fx.org.id, gr2.grId)).toEqual({
      status: 'POSTED',
      reversedAt: null,
      reversedByUserId: null,
    });
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '2.000000',
      returned: '2.000000',
    });
    expect(await getPoStatus(fx.org.id, poId)).toBe('PARTIALLY_RECEIVED');
    bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('0.000000'); // 6 - 2 - 4
    expect(await countReversals(fx.org.id, gr4.movementId)).toBe(1);

    // Reversing the remaining 2-unit receipt would leave received=0 < returned=2.
    await expect(
      reverseGoodsReceipt(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('grr2'),
        hash: hashPayload({ g: 2 }),
        goodsReceiptId: gr2.grId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'grn_reversal_exceeded' });
    expect(await getGrState(fx.org.id, gr2.grId)).toEqual({
      status: 'POSTED',
      reversedAt: null,
      reversedByUserId: null,
    });
    expect(await getPoLineState(fx.org.id, lineId)).toEqual({
      received: '2.000000',
      returned: '2.000000',
    });
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('concurrent GRN reversal vs supplier return posting: exactly one wins and invariant holds', async () => {
    for (let i = 0; i < 3; i++) {
      const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
      // Extra stock makes both operations stock-feasible in either order, so
      // only the PO-line guards can reject the loser.
      await seedStock(fx, '6');
      const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
      const gr = await makeReceipt(fx, { poId, lineId, qty: '6' });
      const srId = await makeSupplierReturn(fx, poId);
      await recordSupplierReturnLine(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('srl'),
        hash: hashPayload({ srl: 1 }),
        supplierReturnId: srId,
        purchaseOrderLineId: lineId,
        lineNo: 1,
        returnedQuantity: '2',
      });

      const results = await Promise.allSettled([
        reverseGoodsReceipt(runtime, {
          orgId: fx.org.id,
          actorId: fx.actor.id,
          key: key('race-rev'),
          hash: hashPayload({ race: 'rev' }),
          goodsReceiptId: gr.grId,
        }),
        postSupplierReturn(runtime, {
          orgId: fx.org.id,
          actorId: fx.actor.id,
          key: key('race-ret'),
          hash: hashPayload({ race: 'ret' }),
          supplierReturnId: srId,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected') as Array<PromiseRejectedResult>;
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const reason = rejected[0]!.reason as { code?: string; constraint?: string };
      expect(reason.code).toBe('23514');
      expect(['grn_reversal_exceeded', 'return_exceeds_received']).toContain(reason.constraint);

      const grState = await getGrState(fx.org.id, gr.grId);
      const srState = await owner.query<{ status: string }>(
        `SELECT "status"::text AS status FROM "SupplierReturn"
          WHERE "organizationId"=$1 AND "id"=$2`,
        [fx.org.id, srId],
      );
      const pol = await getPoLineState(fx.org.id, lineId);
      const poStatus = await getPoStatus(fx.org.id, poId);
      const bal = await getBalance(runtime, {
        orgId: fx.org.id,
        productId: fx.product.id,
        warehouseId: fx.warehouse.id,
        locationId: fx.location.id,
      });
      const reversals = await countReversals(fx.org.id, gr.movementId);

      // Invariant holds regardless of who won.
      expect(Number(pol.returned)).toBeLessThanOrEqual(Number(pol.received));

      if (grState.status === 'REVERSED') {
        // Reversal won first -> supplier return hit return_exceeds_received.
        expect(srState.rows[0]!.status).toBe('DRAFT');
        expect(pol).toEqual({ received: '0.000000', returned: '0.000000' });
        expect(poStatus).toBe('APPROVED');
        expect(bal?.onHandQuantity).toBe('6.000000'); // 12 - 6
        expect(reversals).toBe(1);
        expect(reason.constraint).toBe('return_exceeds_received');
      } else {
        // Supplier return won first -> reversal hit grn_reversal_exceeded.
        expect(grState.status).toBe('POSTED');
        expect(srState.rows[0]!.status).toBe('POSTED');
        expect(pol).toEqual({ received: '6.000000', returned: '2.000000' });
        expect(poStatus).toBe('PARTIALLY_RECEIVED');
        expect(bal?.onHandQuantity).toBe('10.000000'); // 12 - 2
        expect(reversals).toBe(0);
        expect(reason.constraint).toBe('grn_reversal_exceeded');
      }
      await expectZeroReconciliation(owner, fx.org.id);
    }
  });
});

describe('DEF-32 GRN reversal rejection HTTP envelope (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let seq = 0;
  const uniq = (p: string) =>
    `${p}-${(++seq).toString(36).toUpperCase()}${Date.now().toString(36).slice(-4).toUpperCase()}`;

  const ALL_PERMS = [
    'products.read', 'products.manage',
    'warehouses.read', 'warehouses.manage',
    'inventory.read', 'inventory.create_movement', 'inventory.manage_reservations',
    'purchasing.read', 'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.receive_po',
    'sales.read', 'sales.manage_customer', 'sales.create_order', 'sales.approve_order', 'sales.ship',
    'returns.read', 'returns.manage_customer_return', 'returns.manage_supplier_return',
  ];

  const previousThrottleLimit = process.env.AUTH_LOGIN_THROTTLE_LIMIT;
  if (!previousThrottleLimit || Number(previousThrottleLimit) < 10000) {
    process.env.AUTH_LOGIN_THROTTLE_LIMIT = '100000';
  }

  const api = () => request(app.getHttpServer());
  const POST = (path: string, body: any, token?: string) => {
    const r = api().post('/api/v1' + path).send(body);
    if (token) r.set('Authorization', `Bearer ${token}`);
    if (!path.startsWith('/auth/login') && !path.startsWith('/auth/logout')) {
      r.set('Idempotency-Key', randomUUID());
    }
    return r;
  };

  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) {
      await owner.query(
        `INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`,
        [orgId, role.id, p],
      );
    }
    const user = await createUser(owner, {
      organizationId: orgId,
      passwordHash: await hashPassword(password),
      status: 'ACTIVE',
    });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (
      await owner.query<{ email: string }>(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])
    ).rows[0]!.email;
    return { id: user.id, email };
  }

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({
      organizationSlug: slug,
      email,
      password,
    });
    if (res.status !== 201) {
      throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body.accessToken as string;
  }

  async function makeOrg() {
    const org = await createOrganization(owner);
    const creator = await makeUser(org.id, ALL_PERMS);
    const approver = await makeUser(org.id, ALL_PERMS);
    const token = await login(org.slug, creator.email);
    const tokenA = await login(org.slug, approver.email);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, {
      organizationId: org.id,
      warehouseId: wh.id,
      warehouseZoneId: zone.id,
    });
    const unit = await POST('/units', { code: uniq('U'), name: 'Unit' }, token).expect(201);
    const product = await POST(
      '/products',
      {
        sku: uniq('SKU'),
        name: 'Widget',
        productType: 'FINISHED_GOOD',
        baseUnitId: unit.body.id,
        trackLots: false,
        trackSerials: false,
      },
      token,
    ).expect(201);
    const sup = await POST('/suppliers', { code: uniq('SUP'), name: 'Supplier' }, token).expect(201);
    return {
      org,
      token,
      tokenA,
      wh: wh.id as string,
      loc: loc.id as string,
      productId: product.body.id as string,
      supplierId: sup.body.id as string,
    };
  }

  type Ctx = Awaited<ReturnType<typeof makeOrg>>;

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    if (previousThrottleLimit === undefined) {
      delete process.env.AUTH_LOGIN_THROTTLE_LIMIT;
    } else {
      process.env.AUTH_LOGIN_THROTTLE_LIMIT = previousThrottleLimit;
    }
  });

  async function bal(c: Ctx): Promise<number> {
    const r = await owner.query<{ q: string }>(
      `SELECT COALESCE(SUM("onHandQuantity"), 0)::text AS q FROM "StockBalance"
        WHERE "organizationId"=$1 AND "productId"=$2`,
      [c.org.id, c.productId],
    );
    return Number(r.rows[0]!.q);
  }

  it('returns 409 INVALID_STATE_TRANSITION with standard envelope and no DB internals leaked', async () => {
    const c = await makeOrg();

    const po = await POST(
      '/purchase-orders',
      { supplierId: c.supplierId, poNumber: uniq('PO') },
      c.token,
    ).expect(201);
    const poId = po.body.id as string;
    const pol = await POST(
      '/purchase-orders/lines',
      {
        purchaseOrderId: poId,
        lineNo: 1,
        productId: c.productId,
        orderedQuantity: '10',
        overReceiptTolerance: '0',
        warehouseId: c.wh,
        locationId: c.loc,
      },
      c.token,
    ).expect(201);
    const poLineId = pol.body.id as string;
    await POST('/purchase-orders/submit', { purchaseOrderId: poId }, c.token).expect(201);
    await POST('/purchase-orders/approve', { purchaseOrderId: poId }, c.tokenA).expect(201);

    // Post a 6-unit receipt, then return 2 to the supplier.
    const grn = await POST(
      '/goods-receipts',
      { purchaseOrderId: poId, receiptNumber: uniq('GRN') },
      c.token,
    ).expect(201);
    const grnId = grn.body.id as string;
    const grnLine = await POST(
      '/goods-receipts/lines',
      { goodsReceiptId: grnId, purchaseOrderLineId: poLineId, lineNo: 1, receivedQuantity: '6' },
      c.token,
    ).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token).expect(201);
    await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token).expect(201);

    const sr = await POST(
      '/supplier-returns',
      { purchaseOrderId: poId, returnNumber: uniq('SR') },
      c.token,
    ).expect(201);
    const srId = sr.body.id as string;
    await POST(
      '/supplier-returns/lines',
      {
        supplierReturnId: srId,
        purchaseOrderLineId: poLineId,
        goodsReceiptLineId: grnLine.body.id,
        lineNo: 1,
        returnedQuantity: '2',
      },
      c.token,
    ).expect(201);
    await POST('/supplier-returns/submit', { supplierReturnId: srId }, c.token).expect(201);
    await POST('/supplier-returns/post', { supplierReturnId: srId }, c.token).expect(201);

    expect(await bal(c)).toBe(4);

    const res = await POST('/goods-receipts/reverse', { goodsReceiptId: grnId }, c.token);

    expect(res.status).toBe(409);
    const body = res.body as {
      error?: { code?: string; message?: string; requestId?: string; details?: unknown };
    };
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error?.code).toBe('INVALID_STATE_TRANSITION');
    expect(body.error?.message).toBe('Invalid state transition');
    expect(typeof body.error?.requestId).toBe('string');
    expect(body.error?.requestId).toBeTruthy();
    expect(body.error?.requestId).toBe(res.headers['x-request-id']);
    expect(Object.keys(body.error ?? {}).sort()).toEqual(['code', 'message', 'requestId']);

    // No constraint name, SQLSTATE, or SQL text leaks in the response body.
    const raw = String(res.text ?? JSON.stringify(res.body)).toLowerCase();
    for (const forbidden of [
      'grn_reversal_exceeded',
      '23514',
      'constraint',
      'purchaseorderline',
      'postgres',
      'sql',
    ]) {
      expect(raw).not.toContain(forbidden);
    }

    // No state change due to the rejected reversal.
    const polRow = await owner.query<{ received: string; returned: string }>(
      `SELECT "receivedQuantity"::text AS received, "returnedQuantity"::text AS returned
         FROM "PurchaseOrderLine" WHERE "organizationId"=$1 AND "id"=$2`,
      [c.org.id, poLineId],
    );
    expect(polRow.rows[0]).toEqual({ received: '6.000000', returned: '2.000000' });
    const grRow = await owner.query<{ status: string; reversedAt: Date | null }>(
      `SELECT "status"::text AS status, "reversedAt"
         FROM "GoodsReceipt" WHERE "organizationId"=$1 AND "id"=$2`,
      [c.org.id, grnId],
    );
    expect(grRow.rows[0]).toEqual({ status: 'POSTED', reversedAt: null });
    const poRow = await owner.query<{ status: string }>(
      `SELECT "status"::text AS status FROM "PurchaseOrder" WHERE "organizationId"=$1 AND "id"=$2`,
      [c.org.id, poId],
    );
    expect(poRow.rows[0]!.status).toBe('PARTIALLY_RECEIVED');
    expect(await bal(c)).toBe(4);
    await expectZeroReconciliation(owner, c.org.id);
  });
});
