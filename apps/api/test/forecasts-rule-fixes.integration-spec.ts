/**
 * Forecast preview rule fixes (integration):
 * 1. REVERSED goods receipts are excluded from lead-time medians.
 * 2. PENDING_APPROVAL sales orders are excluded from demand.
 * 3. Per-supplier lead time: product supplier (latest eligible PO)
 *    -> organization median -> 7 days.
 */
import.meta.jest.setTimeout(60_000);
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPassword } from '../src/access/password.js';
import { createOwnerPool, createProduct } from './helpers/db.js';
import {
  DB5_PERMISSIONS,
  setupInventoryOrg,
  type InventoryOrgFixture,
} from './helpers/inventory.js';

type PurchaseStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';
type ReceiptStatus = 'DRAFT' | 'POSTED' | 'REVERSED';
type SalesStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'PARTIALLY_SHIPPED'
  | 'SHIPPED'
  | 'CLOSED'
  | 'CANCELLED';

describe('Forecast preview rule fixes (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';

  let fx: InventoryOrgFixture;
  let fxDefault: InventoryOrgFixture;
  let token = '';
  let tokenDefault = '';
  let customerId = '';
  let customerIdDefault = '';
  const todayUtc = new Date().toISOString().slice(0, 10);

  const api = () => request(app.getHttpServer());
  const auth = (value: string) => ({ Authorization: `Bearer ${value}` });
  const suffix = () => randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
  const day = (offset: number) => {
    const d = new Date(`${todayUtc}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const stamp = (offsetDays: number) => new Date(Date.UTC(2026, 10, 1 + offsetDays, 0, 0, 0));

  // Fixture handles populated in beforeAll.
  let p1: { id: string };
  let p2: { id: string };
  let p3: { id: string };
  let p4: { id: string };
  let p5: { id: string };
  let p6: { id: string };
  let p7: { id: string };
  let s1 = '';
  let s2 = '';
  let s5 = '';
  let s7a = '';
  let s7b = '';
  let s7c = '';
  let s7d = '';
  let s7e = '';

  async function login(slug: string, email: string): Promise<string> {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  async function insertSupplier(orgId: string, label: string): Promise<string> {
    const code = `SUP-${label}-${suffix()}`;
    const r = await owner.query<{ id: string }>(
      `INSERT INTO "Supplier" ("organizationId","code","name","status")
       VALUES ($1,$2,$3,'ACTIVE') RETURNING id`,
      [orgId, code, `Supplier ${label}`],
    );
    return r.rows[0]!.id;
  }

  async function createPoWithReceipt(input: {
    fx: InventoryOrgFixture;
    supplierId: string;
    productId: string;
    poStatus: PurchaseStatus;
    createdAt: Date;
    approvedAt: Date | null;
    receiptStatus?: ReceiptStatus;
    postedAt?: Date | null;
  }): Promise<{ poId: string; receiptId: string | null }> {
    const label = suffix();
    const po = await owner.query<{ id: string }>(
      `INSERT INTO "PurchaseOrder"
         ("organizationId","supplierId","poNumber","status","createdByUserId","approvedAt","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4::"PurchaseOrderStatus",$5,$6,$7,$7)
       RETURNING id`,
      [
        input.fx.org.id,
        input.supplierId,
        `PO-${label}`,
        input.poStatus,
        input.fx.actor.id,
        input.approvedAt,
        input.createdAt,
      ],
    );
    const poId = po.rows[0]!.id;
    await owner.query(
      `INSERT INTO "PurchaseOrderLine"
         ("organizationId","purchaseOrderId","lineNo","productId","baseUnitId","orderedQuantity",
          "destinationWarehouseId","destinationStorageLocationId")
       VALUES ($1,$2,1,$3,$4,1,$5,$6)`,
      [
        input.fx.org.id,
        poId,
        input.productId,
        input.fx.unit.id,
        input.fx.warehouse.id,
        input.fx.location.id,
      ],
    );
    if (!input.receiptStatus) return { poId, receiptId: null };

    const reversed = input.receiptStatus === 'REVERSED';
    const postedAt = input.postedAt ?? null;
    const gr = await owner.query<{ id: string }>(
      `INSERT INTO "GoodsReceipt"
         ("organizationId","purchaseOrderId","receiptNumber","status","createdByUserId",
          "postedByUserId","postedAt","reversedAt","reversedByUserId","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4::"GoodsReceiptStatus",$5,$6,$7,$8,$9,$10,$10)
       RETURNING id`,
      [
        input.fx.org.id,
        poId,
        `GR-${label}`,
        input.receiptStatus,
        input.fx.actor.id,
        postedAt ? input.fx.actor.id : null,
        postedAt,
        reversed && postedAt ? new Date(postedAt.getTime() + 86_400_000) : null,
        reversed ? input.fx.actor.id : null,
        input.createdAt,
      ],
    );
    return { poId, receiptId: gr.rows[0]!.id };
  }

  async function createSalesOrderWithLines(input: {
    fx: InventoryOrgFixture;
    status: SalesStatus;
    lines: Array<{
      productId: string;
      quantity: number;
      requestedDate: string;
    }>;
  }): Promise<string> {
    const label = suffix();
    const customer = input.fx.org.id === fx.org.id ? customerId : customerIdDefault;
    const so = await owner.query<{ id: string }>(
      `INSERT INTO "SalesOrder"
         ("organizationId","customerId","soNumber","status","createdByUserId","approvedAt")
       VALUES ($1,$2,$3,$4::"SalesOrderStatus",$5,$6)
       RETURNING id`,
      [
        input.fx.org.id,
        customer,
        `SO-${label}`,
        input.status,
        input.fx.actor.id,
        input.status === 'APPROVED' ? new Date() : null,
      ],
    );
    const soId = so.rows[0]!.id;
    for (let i = 0; i < input.lines.length; i += 1) {
      const line = input.lines[i]!;
      await owner.query(
        `INSERT INTO "SalesOrderLine"
           ("organizationId","salesOrderId","lineNo","productId","baseUnitId","orderedQuantity",
            "requestedDate","sourceWarehouseId","sourceStorageLocationId")
         VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9)`,
        [
          input.fx.org.id,
          soId,
          i + 1,
          line.productId,
          input.fx.unit.id,
          line.quantity,
          line.requestedDate,
          input.fx.warehouse.id,
          input.fx.location.id,
        ],
      );
    }
    return soId;
  }

  async function makeProduct(orgFixture: InventoryOrgFixture): Promise<{ id: string }> {
    return createProduct(owner, {
      organizationId: orgFixture.org.id,
      baseUnitId: orgFixture.unit.id,
      sku: `SKU-${suffix()}`,
    });
  }

  async function previewItem(productId: string, authToken: string): Promise<any | undefined> {
    const res = await api()
      .get(`/api/v1/forecasts/preview?productId=${productId}`)
      .set(auth(authToken));
    expect(res.status).toBe(200);
    return res.body.items.find((item: any) => item.productId === productId);
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    fx = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read'] });
    fxDefault = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read'] });
    await owner.query(`UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id" IN ($2,$3)`, [
      await hashPassword(password),
      fx.actor.id,
      fxDefault.actor.id,
    ]);
    token = await login(fx.org.slug, fx.actor.email);
    tokenDefault = await login(fxDefault.org.slug, fxDefault.actor.email);

    const customer = await owner.query<{ id: string }>(
      `INSERT INTO "Customer" ("organizationId","code","name","status")
       VALUES ($1,$2,$3,'ACTIVE') RETURNING id`,
      [fx.org.id, `CUST-${suffix()}`, 'Forecast Rule Test Customer'],
    );
    customerId = customer.rows[0]!.id;
    const defaultCustomer = await owner.query<{ id: string }>(
      `INSERT INTO "Customer" ("organizationId","code","name","status")
       VALUES ($1,$2,$3,'ACTIVE') RETURNING id`,
      [fxDefault.org.id, `CUST-${suffix()}`, 'Forecast Rule Default Customer'],
    );
    customerIdDefault = defaultCustomer.rows[0]!.id;

    p1 = await makeProduct(fx);
    p2 = await makeProduct(fx);
    p3 = await makeProduct(fx);
    p4 = await makeProduct(fx);
    p5 = await makeProduct(fx);
    p6 = await makeProduct(fx);
    p7 = await makeProduct(fx);

    s1 = await insertSupplier(fx.org.id, 'S1');
    s2 = await insertSupplier(fx.org.id, 'S2');
    s5 = await insertSupplier(fx.org.id, 'S5');
    s7a = await insertSupplier(fx.org.id, 'S7A');
    s7b = await insertSupplier(fx.org.id, 'S7B');
    s7c = await insertSupplier(fx.org.id, 'S7C');
    s7d = await insertSupplier(fx.org.id, 'S7D');
    s7e = await insertSupplier(fx.org.id, 'S7E');

    // P1/S1: one POSTED receipt (10d) and one REVERSED receipt (100d).
    // Only the POSTED 10d observation may count.
    await createPoWithReceipt({
      fx,
      supplierId: s1,
      productId: p1.id,
      poStatus: 'RECEIVED',
      createdAt: stamp(1),
      approvedAt: stamp(1),
      receiptStatus: 'POSTED',
      postedAt: stamp(11),
    });
    await createPoWithReceipt({
      fx,
      supplierId: s1,
      productId: p1.id,
      poStatus: 'RECEIVED',
      createdAt: stamp(2),
      approvedAt: stamp(2),
      receiptStatus: 'REVERSED',
      postedAt: stamp(102),
    });

    // P2/S2: only a REVERSED receipt (50d); product supplier exists but has no
    // POSTED receipt history, so it must fall back to the org median (10d).
    await createPoWithReceipt({
      fx,
      supplierId: s2,
      productId: p2.id,
      poStatus: 'RECEIVED',
      createdAt: stamp(3),
      approvedAt: stamp(3),
      receiptStatus: 'REVERSED',
      postedAt: stamp(53),
    });

    // P5/S5: supplier S5 has POSTED receipts on two different products (P5 2d,
    // P6 16d). Supplier median = 9d across all receipts of S5.
    await createPoWithReceipt({
      fx,
      supplierId: s5,
      productId: p5.id,
      poStatus: 'RECEIVED',
      createdAt: stamp(4),
      approvedAt: stamp(4),
      receiptStatus: 'POSTED',
      postedAt: stamp(6),
    });
    await createPoWithReceipt({
      fx,
      supplierId: s5,
      productId: p6.id,
      poStatus: 'RECEIVED',
      createdAt: stamp(5),
      approvedAt: stamp(5),
      receiptStatus: 'POSTED',
      postedAt: stamp(21),
    });

    // P7: supplier selection = latest eligible PO for the product.
    // S7A approved older (3d), S7B approved newer (12d), S7C draft, S7D cancelled,
    // S7E pending approval newest (all ineligible and ignored).
    await createPoWithReceipt({
      fx,
      supplierId: s7a,
      productId: p7.id,
      poStatus: 'APPROVED',
      createdAt: stamp(6),
      approvedAt: stamp(6),
      receiptStatus: 'POSTED',
      postedAt: stamp(9),
    });
    await createPoWithReceipt({
      fx,
      supplierId: s7b,
      productId: p7.id,
      poStatus: 'PARTIALLY_RECEIVED',
      createdAt: stamp(7),
      approvedAt: stamp(7),
      receiptStatus: 'POSTED',
      postedAt: stamp(19),
    });
    await createPoWithReceipt({
      fx,
      supplierId: s7c,
      productId: p7.id,
      poStatus: 'DRAFT',
      createdAt: stamp(20),
      approvedAt: null,
    });
    await createPoWithReceipt({
      fx,
      supplierId: s7d,
      productId: p7.id,
      poStatus: 'CANCELLED',
      createdAt: stamp(21),
      approvedAt: null,
    });
    await createPoWithReceipt({
      fx,
      supplierId: s7e,
      productId: p7.id,
      poStatus: 'PENDING_APPROVAL',
      createdAt: stamp(22),
      approvedAt: null,
    });

    // Org POSTED lead-time observations now: P1=10, P5=2, P6=16, P7a=3, P7b=12
    // => sorted [2,3,10,12,16], org median = 10 days (5 observations).

    // Approved demand so each candidate appears in preview.
    for (const product of [p1, p2, p5, p7]) {
      await createSalesOrderWithLines({
        fx,
        status: 'APPROVED',
        lines: [{ productId: product.id, quantity: 1, requestedDate: day(-1) }],
      });
    }

    // P3: 10 days of APPROVED demand (qty 1/day) plus a PENDING_APPROVAL line
    // of 999 on yesterday. Pending approval must be excluded from the series.
    await createSalesOrderWithLines({
      fx,
      status: 'APPROVED',
      lines: Array.from({ length: 10 }, (_, i) => ({
        productId: p3.id,
        quantity: 1,
        requestedDate: day(-10 + i),
      })),
    });
    await createSalesOrderWithLines({
      fx,
      status: 'PENDING_APPROVAL',
      lines: [{ productId: p3.id, quantity: 999, requestedDate: day(-1) }],
    });

    // P4: only PENDING_APPROVAL demand => not a demand candidate at all.
    await createSalesOrderWithLines({
      fx,
      status: 'PENDING_APPROVAL',
      lines: [{ productId: p4.id, quantity: 999, requestedDate: day(-1) }],
    });

    // Default org: product has a supplier PO but zero POSTED receipts anywhere in
    // the organization => fallback to 7 days.
    const s8 = await insertSupplier(fxDefault.org.id, 'S8');
    await createPoWithReceipt({
      fx: fxDefault,
      supplierId: s8,
      productId: fxDefault.product.id,
      poStatus: 'APPROVED',
      createdAt: stamp(10),
      approvedAt: stamp(10),
    });
    await createSalesOrderWithLines({
      fx: fxDefault,
      status: 'APPROVED',
      lines: [{ productId: fxDefault.product.id, quantity: 1, requestedDate: day(-1) }],
    });
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('excludes REVERSED goods receipts from supplier and organization lead-time medians', async () => {
    const itemP1 = await previewItem(p1.id, token);
    expect(itemP1).toBeTruthy();
    expect(itemP1.leadTimeDays).toBe(10);
    expect(itemP1.leadTimeSource).toBe('MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED');
    expect(itemP1.leadTimeObservationCount).toBe(1);
    expect(itemP1.leadTimeSupplierId).toBe(s1);

    const itemP2 = await previewItem(p2.id, token);
    expect(itemP2).toBeTruthy();
    expect(itemP2.leadTimeDays).toBe(10);
    expect(itemP2.leadTimeSource).toBe('MEDIAN_ORG_PO_APPROVAL_TO_GR_POSTED');
    expect(itemP2.leadTimeObservationCount).toBe(5);
    expect(itemP2.leadTimeSupplierId).toBe(s2);
  });

  it('excludes PENDING_APPROVAL sales orders from demand', async () => {
    const itemP3 = await previewItem(p3.id, token);
    expect(itemP3).toBeTruthy();
    expect(Array.isArray(itemP3.forecast)).toBe(true);
    expect(itemP3.forecast.length).toBeGreaterThan(0);
    expect(itemP3.forecast.every((point: any) => Number(point.quantity) === 1)).toBe(true);

    const resP4 = await api()
      .get(`/api/v1/forecasts/preview?productId=${p4.id}`)
      .set(auth(token));
    expect(resP4.status).toBe(200);
    expect(resP4.body.items).toEqual([]);
  });

  it('uses the product supplier median across all supplier receipts and ignores draft/pending/cancelled POs', async () => {
    const itemP5 = await previewItem(p5.id, token);
    expect(itemP5).toBeTruthy();
    expect(itemP5.leadTimeDays).toBe(9);
    expect(itemP5.leadTimeSource).toBe('MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED');
    expect(itemP5.leadTimeObservationCount).toBe(2);
    expect(itemP5.leadTimeSupplierId).toBe(s5);

    const itemP7 = await previewItem(p7.id, token);
    expect(itemP7).toBeTruthy();
    expect(itemP7.leadTimeDays).toBe(12);
    expect(itemP7.leadTimeSource).toBe('MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED');
    expect(itemP7.leadTimeObservationCount).toBe(1);
    expect(itemP7.leadTimeSupplierId).toBe(s7b);
  });

  it('falls back to organization median then 7 days when supplier/org history is missing', async () => {
    const itemDefault = await previewItem(fxDefault.product.id, tokenDefault);
    expect(itemDefault).toBeTruthy();
    expect(itemDefault.leadTimeDays).toBe(7);
    expect(itemDefault.leadTimeSource).toBe('DEFAULT_7_DAYS_NO_HISTORY');
    expect(itemDefault.leadTimeObservationCount).toBe(0);
    expect(itemDefault.warnings).toContain(
      'No PO approval->goods receipt history; lead time defaulted to 7 days.',
    );
  });

  it('reports organization fallback source and horizon from per-product lead time', async () => {
    const itemP2 = await previewItem(p2.id, token);
    expect(itemP2).toBeTruthy();
    expect(itemP2.leadTimeDays).toBe(10);
    expect(itemP2.leadTimeSource).toBe('MEDIAN_ORG_PO_APPROVAL_TO_GR_POSTED');
    expect(itemP2.horizonDays).toBe(17);
  });
});
