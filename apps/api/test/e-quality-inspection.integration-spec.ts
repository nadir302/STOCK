/**
 * Slice E: goods receipt quality inspection (minimum authorized scope).
 * Covers DB function behaviour, guards, audit, idempotency, tenant isolation,
 * DTO validation and the authenticated API surface.
 */
// @ts-ignore - resolved by Jest ESM runtime
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { mapDbErrorToAppError } from '../src/common/db-error.js';
import {
  createOwnerPool,
  createRuntimePool,
} from './helpers/db.js';
import {
  addPurchaseOrderLine,
  approvePurchaseOrder,
  createActor,
  createGoodsReceipt,
  createPurchaseOrder,
  createSupplier,
  DB4_PERMISSIONS,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  postGoodsReceipt,
  recordGoodsReceiptLine,
  setupInventoryOrg,
  submitGoodsReceipt,
  submitPurchaseOrder,
} from './helpers/inventory.js';

const QUALITY_PERMISSIONS = [
  ...DB4_PERMISSIONS,
  'quality.read',
  'quality.inspect',
  'quality.approve',
] as const;

type Fixture = Awaited<ReturnType<typeof setupInventoryOrg>>;

interface SeededLine {
  lineId: string;
  purchaseOrderLineId: string;
  quantity: string;
  destinationState: 'ON_HAND' | 'QUARANTINED';
}

interface SeededReceipt {
  fx: Fixture;
  approver: { id: string; email: string; roleId: string };
  supplierId: string;
  poId: string;
  grnId: string;
  lines: SeededLine[];
}

interface InspectionItemRow {
  id: string;
  goodsReceiptLineId: string;
  lineNo: number;
  status: string;
  dispositionKind: string | null;
  movementId: string | null;
  recordedByUserId: string;
  note: string | null;
}

interface InspectionRow {
  id: string;
  status: string;
  inspectedByUserId: string;
  approvedByUserId: string | null;
  approvedAt: string | null;
  goodsReceiptId: string;
}

interface MovementRow {
  id: string;
  movementType: string;
  quantity: string;
  sourceState: string;
  destinationState: string;
  sourceWarehouseId: string | null;
  sourceLocationId: string | null;
  sourceLotId: string | null;
  destinationWarehouseId: string | null;
  destinationLocationId: string | null;
  destinationLotId: string | null;
  businessReferenceType: string | null;
  businessReferenceId: string | null;
  operation: string;
  idempotencyKey: string;
  legNo: number;
}

interface AuditRow {
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
}

const password = 'TestPassword123!';
const rand = (): string => randomUUID().replace(/-/g, '').slice(0, 10);

describe('Slice E: goods receipt quality inspection', () => {
  let owner: Pool;
  let runtime: Pool;
  let app: INestApplication;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const idem = () => ({ 'Idempotency-Key': randomUUID() });

  beforeAll(async () => {
    owner = createOwnerPool();
    runtime = createRuntimePool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await runtime?.end();
    await owner?.end();
  });

  async function seedReceipt(options: {
    lines?: Array<{
      quantity: string;
      destinationState?: 'ON_HAND' | 'QUARANTINED';
      lotId?: string | null;
    }>;
    post?: boolean;
    trackLots?: boolean;
    trackSerials?: boolean;
  } = {}): Promise<SeededReceipt> {
    const fx = await setupInventoryOrg(owner, {
      permissions: QUALITY_PERMISSIONS,
      trackLots: options.trackLots,
      trackSerials: options.trackSerials,
    });
    const approver = await createActor(owner, fx.org.id, QUALITY_PERMISSIONS);
    const supplierId = await createSupplier(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      ...keyAndHash('supplier', { nonce: rand() }),
      code: `SUP-${rand()}`,
      name: 'Quality Supplier',
    });
    const poId = await createPurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      ...keyAndHash('po', { nonce: rand() }),
      supplierId,
      poNumber: `PO-${rand()}`,
    });
    const requestedLines = options.lines ?? [{ quantity: '5', destinationState: 'QUARANTINED' as const }];
    const purchaseOrderLineIds: string[] = [];
    for (let i = 0; i < requestedLines.length; i += 1) {
      const line = requestedLines[i];
      const purchaseOrderLineId = await addPurchaseOrderLine(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        ...keyAndHash('pol', { nonce: rand(), lineNo: i + 1 }),
        poId,
        lineNo: i + 1,
        productId: fx.product.id,
        orderedQuantity: line.quantity,
        overReceiptTolerance: '0',
        warehouseId: fx.warehouse.id,
        locationId: fx.location.id,
      });
      purchaseOrderLineIds.push(purchaseOrderLineId);
    }
    await submitPurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      ...keyAndHash('po-submit', { nonce: rand() }),
      poId,
    });
    await approvePurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: approver.id,
      ...keyAndHash('po-approve', { nonce: rand() }),
      poId,
    });
    const grnId = await createGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      ...keyAndHash('grn', { nonce: rand() }),
      purchaseOrderId: poId,
      receiptNumber: `GRN-${rand()}`,
    });
    const lines: SeededLine[] = [];
    for (let i = 0; i < requestedLines.length; i += 1) {
      const line = requestedLines[i];
      const destinationState = line.destinationState ?? 'QUARANTINED';
      const lineId = await recordGoodsReceiptLine(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        ...keyAndHash('grn-line', { nonce: rand(), lineNo: i + 1 }),
        goodsReceiptId: grnId,
        purchaseOrderLineId: purchaseOrderLineIds[i],
        lineNo: i + 1,
        receivedQuantity: line.quantity,
        destinationState,
        lotId: line.lotId ?? null,
      });
      lines.push({
        lineId,
        purchaseOrderLineId: purchaseOrderLineIds[i],
        quantity: line.quantity,
        destinationState,
      });
    }
    await submitGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      ...keyAndHash('grn-submit', { nonce: rand() }),
      goodsReceiptId: grnId,
    });
    if (options.post !== false) {
      await postGoodsReceipt(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        ...keyAndHash('grn-post', { nonce: rand() }),
        goodsReceiptId: grnId,
      });
    }
    return { fx, approver, supplierId, poId, grnId, lines };
  }

  function keyAndHash(prefix: string, payload: Record<string, unknown>): { key: string; hash: string } {
    return { key: key(prefix), hash: hashPayload(payload) };
  }

  async function createInspection(
    orgId: string,
    actorId: string,
    goodsReceiptId: string,
    options: { idemKey?: string; note?: string | null; payloadHash?: string } = {},
  ): Promise<string> {
    const note = options.note ?? null;
    const payloadHash = options.payloadHash ?? hashPayload({ goodsReceiptId, note });
    const result = await runtime.query<{ id: string }>(
      `SELECT public."create_quality_inspection"($1::uuid,$2::uuid,'quality_inspection.create',$3::text,$4::text,$5::uuid,$6::text) AS id`,
      [orgId, actorId, options.idemKey ?? key('qi'), payloadHash, goodsReceiptId, note],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error('create_quality_inspection returned no id');
    return id;
  }

  async function recordItem(
    orgId: string,
    actorId: string,
    inspectionItemId: string,
    status: 'PASSED' | 'FAILED' | 'QUARANTINED',
    dispositionKind: 'SCRAP' | 'RETURN_TO_SUPPLIER' | null = null,
    options: { idemKey?: string; note?: string | null; payloadHash?: string } = {},
  ): Promise<string> {
    const note = options.note ?? null;
    const payloadHash = options.payloadHash ?? hashPayload({ inspectionItemId, status, dispositionKind, note });
    const result = await runtime.query<{ id: string }>(
      `SELECT public."record_inspection_item"($1::uuid,$2::uuid,'quality_inspection.record_item',$3::text,$4::text,$5::uuid,$6::text,$7::text,$8::text) AS id`,
      [orgId, actorId, options.idemKey ?? key('qii'), payloadHash, inspectionItemId, status, dispositionKind, note],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error('record_inspection_item returned no id');
    return id;
  }

  async function approveInspection(
    orgId: string,
    actorId: string,
    qualityInspectionId: string,
    options: { idemKey?: string; payloadHash?: string } = {},
  ): Promise<string> {
    const payloadHash = options.payloadHash ?? hashPayload({ qualityInspectionId });
    const result = await runtime.query<{ id: string }>(
      `SELECT public."approve_quality_inspection"($1::uuid,$2::uuid,'quality_inspection.approve',$3::text,$4::text,$5::uuid) AS id`,
      [orgId, actorId, options.idemKey ?? key('qia'), payloadHash, qualityInspectionId],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error('approve_quality_inspection returned no id');
    return id;
  }

  async function getInspection(orgId: string, inspectionId: string): Promise<InspectionRow> {
    const result = await owner.query<InspectionRow>(
      `SELECT "id", "status"::text AS "status", "inspectedByUserId", "approvedByUserId",
              "approvedAt"::text AS "approvedAt", "goodsReceiptId"
       FROM public."QualityInspection"
       WHERE "organizationId"=$1 AND "id"=$2`,
      [orgId, inspectionId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('quality inspection not found');
    return row;
  }

  async function getItems(orgId: string, inspectionId: string): Promise<InspectionItemRow[]> {
    const result = await owner.query<InspectionItemRow>(
      `SELECT ii."id", ii."goodsReceiptLineId", grl."lineNo", ii."status"::text AS "status",
              ii."dispositionKind"::text AS "dispositionKind", ii."movementId",
              ii."recordedByUserId", ii."note"
       FROM public."InspectionItem" ii
       JOIN public."GoodsReceiptLine" grl ON grl."id" = ii."goodsReceiptLineId"
       WHERE ii."organizationId"=$1 AND ii."qualityInspectionId"=$2
       ORDER BY grl."lineNo" ASC`,
      [orgId, inspectionId],
    );
    return result.rows;
  }

  async function getMovement(movementId: string): Promise<MovementRow> {
    const result = await owner.query<MovementRow>(
      `SELECT "id", "movementType"::text AS "movementType", "quantity"::text AS "quantity",
              "sourceState"::text AS "sourceState", "destinationState"::text AS "destinationState",
              "sourceWarehouseId", "sourceLocationId", "sourceLotId",
              "destinationWarehouseId", "destinationLocationId", "destinationLotId",
              "businessReferenceType", "businessReferenceId", "operation", "idempotencyKey", "legNo"
       FROM public."StockMovement"
       WHERE "id"=$1`,
      [movementId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('stock movement not found');
    return row;
  }

  async function getAuditRows(orgId: string, entityId: string): Promise<AuditRow[]> {
    const result = await owner.query<AuditRow>(
      `SELECT "action", "targetType" AS "entityType", "targetId" AS "entityId", "metadata"
       FROM public."AuditLog"
       WHERE "organizationId"=$1 AND "targetId"=$2
       ORDER BY "occurredAt" ASC, "id" ASC`,
      [orgId, entityId],
    );
    return result.rows;
  }

  async function setPassword(userId: string): Promise<void> {
    await owner.query('UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id"=$2', [
      await hashPassword(password),
      userId,
    ]);
  }

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  it('PASSED approval releases quarantine via QUARANTINE_RELEASE only after approver decision, with audit and idempotent replay', async () => {
    const seeded = await seedReceipt({ lines: [{ quantity: '5', destinationState: 'QUARANTINED' }] });
    const { fx, approver, grnId } = seeded;
    const before = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(before?.onHandQuantity ?? 0)).toBeCloseTo(5, 6);
    expect(Number(before?.quarantinedQuantity ?? 0)).toBeCloseTo(5, 6);
    expect(Number(before?.availableQuantity ?? 0)).toBeCloseTo(0, 6);

    const createKey = `qi-${randomUUID()}`;
    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId, {
      idemKey: createKey,
      note: 'incoming inspection',
    });
    const replayCreate = await createInspection(fx.org.id, fx.actor.id, grnId, {
      idemKey: createKey,
      note: 'incoming inspection',
    });
    expect(replayCreate).toBe(inspectionId);
    await expect(
      createInspection(fx.org.id, fx.actor.id, grnId, {
        idemKey: createKey,
        payloadHash: hashPayload({ goodsReceiptId: grnId, note: 'different' }),
      }),
    ).rejects.toThrow(/different payload/i);

    const inspection = await getInspection(fx.org.id, inspectionId);
    expect(inspection.status).toBe('PENDING');
    expect(inspection.inspectedByUserId).toBe(fx.actor.id);
    expect(inspection.approvedByUserId).toBeNull();
    expect(inspection.approvedAt).toBeNull();

    const items = await getItems(fx.org.id, inspectionId);
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('PENDING');
    expect(items[0].recordedByUserId).toBe(fx.actor.id);
    expect(items[0].goodsReceiptLineId).toBe(seeded.lines[0].lineId);

    const createdAudit = await getAuditRows(fx.org.id, inspectionId);
    expect(createdAudit.filter((row) => row.action === 'quality.inspection.created')).toHaveLength(1);
    expect(createdAudit.find((row) => row.action === 'quality.inspection.created')?.metadata).toMatchObject({
      operation: 'quality_inspection.create',
      qualityInspectionId: inspectionId,
      goodsReceiptId: grnId,
      status: 'PENDING',
      inspectedByUserId: fx.actor.id,
    });

    const itemId = items[0].id;
    const recordKey = `qii-${randomUUID()}`;
    const recorded = await recordItem(fx.org.id, fx.actor.id, itemId, 'PASSED', null, {
      idemKey: recordKey,
      note: 'visual check ok',
    });
    expect(recorded).toBe(itemId);
    expect(
      await recordItem(fx.org.id, fx.actor.id, itemId, 'PASSED', null, {
        idemKey: recordKey,
        note: 'visual check ok',
      }),
    ).toBe(itemId);

    // Recording PASSED must not move stock before authorized approval.
    const afterRecordItems = await getItems(fx.org.id, inspectionId);
    expect(afterRecordItems[0].status).toBe('PASSED');
    expect(afterRecordItems[0].movementId).toBeNull();
    expect((await getInspection(fx.org.id, inspectionId)).status).toBe('PENDING');
    const midBalance = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(midBalance?.quarantinedQuantity ?? 0)).toBeCloseTo(5, 6);
    expect(Number(midBalance?.availableQuantity ?? 0)).toBeCloseTo(0, 6);

    const itemAudit = await getAuditRows(fx.org.id, itemId);
    expect(itemAudit.filter((row) => row.action === 'quality.inspection.item_recorded')).toHaveLength(1);
    expect(itemAudit.find((row) => row.action === 'quality.inspection.item_recorded')?.metadata).toMatchObject({
      operation: 'quality_inspection.record_item',
      qualityInspectionId: inspectionId,
      inspectionItemId: itemId,
      goodsReceiptId: grnId,
      goodsReceiptLineId: seeded.lines[0].lineId,
      status: 'PASSED',
      previousStatus: 'PENDING',
      dispositionKind: null,
      recordedByUserId: fx.actor.id,
    });

    const approveKey = `qia-${randomUUID()}`;
    const approved = await approveInspection(fx.org.id, approver.id, inspectionId, { idemKey: approveKey });
    expect(approved).toBe(inspectionId);
    expect(await approveInspection(fx.org.id, approver.id, inspectionId, { idemKey: approveKey })).toBe(inspectionId);

    const finalInspection = await getInspection(fx.org.id, inspectionId);
    expect(finalInspection.status).toBe('PASSED');
    expect(finalInspection.approvedByUserId).toBe(approver.id);
    expect(finalInspection.approvedAt).not.toBeNull();

    const approvedItems = await getItems(fx.org.id, inspectionId);
    expect(approvedItems[0].movementId).toBeTruthy();
    const movement = await getMovement(approvedItems[0].movementId as string);
    expect(movement.movementType).toBe('QUARANTINE_RELEASE');
    expect(movement.quantity).toBe('5.000000');
    expect(movement.sourceState).toBe('QUARANTINED');
    expect(movement.destinationState).toBe('ON_HAND');
    expect(movement.sourceWarehouseId).toBe(fx.warehouse.id);
    expect(movement.sourceLocationId).toBe(fx.location.id);
    expect(movement.destinationWarehouseId).toBe(fx.warehouse.id);
    expect(movement.destinationLocationId).toBe(fx.location.id);
    expect(movement.businessReferenceType).toBe('QUALITY_INSPECTION_PASS');
    expect(movement.businessReferenceId).toBe(itemId);
    expect(movement.operation).toBe('quality_inspection.approve');
    expect(movement.idempotencyKey).toBe(approveKey);
    expect(movement.legNo).toBe(1);

    const after = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(after?.onHandQuantity ?? 0)).toBeCloseTo(5, 6);
    expect(Number(after?.quarantinedQuantity ?? 0)).toBeCloseTo(0, 6);
    expect(Number(after?.availableQuantity ?? 0)).toBeCloseTo(5, 6);

    const itemAuditAfter = await getAuditRows(fx.org.id, itemId);
    const executed = itemAuditAfter.filter((row) => row.action === 'quality.inspection.item_executed');
    expect(executed).toHaveLength(1);
    expect(executed[0].metadata).toMatchObject({
      qualityInspectionId: inspectionId,
      inspectionItemId: itemId,
      status: 'PASSED',
      movementId: movement.id,
      movementType: 'QUARANTINE_RELEASE',
      approvedByUserId: approver.id,
    });
    const inspectionAuditAfter = await getAuditRows(fx.org.id, inspectionId);
    const approvedAudit = inspectionAuditAfter.filter((row) => row.action === 'quality.inspection.approved');
    expect(approvedAudit).toHaveLength(1);
    expect(approvedAudit[0].metadata).toMatchObject({
      qualityInspectionId: inspectionId,
      goodsReceiptId: grnId,
      status: 'PASSED',
      previousStatus: 'PENDING',
      inspectedByUserId: fx.actor.id,
      approvedByUserId: approver.id,
    });
    // Replay must not create extra movements or audit rows.
    const movementCount = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public."StockMovement" WHERE "organizationId"=$1 AND "businessReferenceId"=$2`,
      [fx.org.id, itemId],
    );
    expect(movementCount.rows[0]?.count).toBe('1');
    expect(itemAuditAfter.filter((row) => row.action === 'quality.inspection.item_executed')).toHaveLength(1);
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('dispositions and final status precedence: PASSED releases, FAILED SCRAP/RETURN_TO_SUPPLIER moves, QUARANTINED stays put', async () => {
    const seeded = await seedReceipt({
      lines: [
        { quantity: '2', destinationState: 'QUARANTINED' },
        { quantity: '3', destinationState: 'QUARANTINED' },
        { quantity: '4', destinationState: 'QUARANTINED' },
        { quantity: '5', destinationState: 'QUARANTINED' },
      ],
    });
    const { fx, approver, grnId } = seeded;
    const initial = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(initial?.quarantinedQuantity ?? 0)).toBeCloseTo(14, 6);
    expect(Number(initial?.availableQuantity ?? 0)).toBeCloseTo(0, 6);

    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId);
    const items = await getItems(fx.org.id, inspectionId);
    expect(items.map((item) => item.lineNo)).toEqual([1, 2, 3, 4]);

    await recordItem(fx.org.id, fx.actor.id, items[0].id, 'PASSED');
    await recordItem(fx.org.id, fx.actor.id, items[1].id, 'FAILED', 'SCRAP');
    await recordItem(fx.org.id, fx.actor.id, items[2].id, 'FAILED', 'RETURN_TO_SUPPLIER');
    await recordItem(fx.org.id, fx.actor.id, items[3].id, 'QUARANTINED');
    await approveInspection(fx.org.id, approver.id, inspectionId);

    const inspection = await getInspection(fx.org.id, inspectionId);
    expect(inspection.status).toBe('FAILED');

    const finalItems = await getItems(fx.org.id, inspectionId);
    expect(finalItems.map((item) => [item.status, item.dispositionKind])).toEqual([
      ['PASSED', null],
      ['FAILED', 'SCRAP'],
      ['FAILED', 'RETURN_TO_SUPPLIER'],
      ['QUARANTINED', null],
    ]);
    expect(finalItems[3].movementId).toBeNull();
    const passedMovement = await getMovement(finalItems[0].movementId as string);
    expect(passedMovement.movementType).toBe('QUARANTINE_RELEASE');
    expect(passedMovement.quantity).toBe('2.000000');
    const scrapMovement = await getMovement(finalItems[1].movementId as string);
    expect(scrapMovement.movementType).toBe('SCRAP');
    expect(scrapMovement.quantity).toBe('3.000000');
    expect(scrapMovement.sourceState).toBe('QUARANTINED');
    const returnMovement = await getMovement(finalItems[2].movementId as string);
    expect(returnMovement.movementType).toBe('SUPPLIER_RETURN');
    expect(returnMovement.quantity).toBe('4.000000');
    expect(returnMovement.sourceState).toBe('QUARANTINED');
    expect(returnMovement.destinationWarehouseId).toBeNull();
    expect(returnMovement.destinationLocationId).toBeNull();

    const after = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(after?.availableQuantity ?? 0)).toBeCloseTo(2, 6);
    expect(Number(after?.quarantinedQuantity ?? 0)).toBeCloseTo(5, 6);
    expect(Number(after?.onHandQuantity ?? 0)).toBeCloseTo(7, 6);

    const executedByItem = await Promise.all(finalItems.map((item) => getAuditRows(fx.org.id, item.id)));
    expect(executedByItem.map((rows) => rows.filter((r) => r.action === 'quality.inspection.item_executed').length)).toEqual([1, 1, 1, 0]);
    expect(executedByItem[1].find((r) => r.action === 'quality.inspection.item_executed')?.metadata).toMatchObject({
      status: 'FAILED',
      dispositionKind: 'SCRAP',
      movementType: 'SCRAP',
    });
    expect(executedByItem[2].find((r) => r.action === 'quality.inspection.item_executed')?.metadata).toMatchObject({
      status: 'FAILED',
      dispositionKind: 'RETURN_TO_SUPPLIER',
      movementType: 'SUPPLIER_RETURN',
    });
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('PASSED + QUARANTINED items finalize as QUARANTINED while releasing only the passed line', async () => {
    const seeded = await seedReceipt({
      lines: [
        { quantity: '1', destinationState: 'QUARANTINED' },
        { quantity: '2', destinationState: 'QUARANTINED' },
      ],
    });
    const { fx, approver, grnId } = seeded;
    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId);
    const items = await getItems(fx.org.id, inspectionId);
    await recordItem(fx.org.id, fx.actor.id, items[0].id, 'PASSED');
    await recordItem(fx.org.id, fx.actor.id, items[1].id, 'QUARANTINED');
    await approveInspection(fx.org.id, approver.id, inspectionId);

    expect((await getInspection(fx.org.id, inspectionId)).status).toBe('QUARANTINED');
    const finalItems = await getItems(fx.org.id, inspectionId);
    expect(finalItems[0].movementId).toBeTruthy();
    expect((await getMovement(finalItems[0].movementId as string)).movementType).toBe('QUARANTINE_RELEASE');
    expect(finalItems[1].movementId).toBeNull();
    const after = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(after?.availableQuantity ?? 0)).toBeCloseTo(1, 6);
    expect(Number(after?.quarantinedQuantity ?? 0)).toBeCloseTo(2, 6);
    expect(Number(after?.onHandQuantity ?? 0)).toBeCloseTo(3, 6);
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('enforces receipt eligibility, unique inspection, item transitions, disposition rules, completeness and SoD', async () => {
    const draft = await seedReceipt({ post: false });
    await expect(createInspection(draft.fx.org.id, draft.fx.actor.id, draft.grnId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_receipt_not_posted' });

    const onHandOnly = await seedReceipt({ lines: [{ quantity: '2', destinationState: 'ON_HAND' }] });
    await expect(createInspection(onHandOnly.fx.org.id, onHandOnly.fx.actor.id, onHandOnly.grnId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_no_quarantined_lines' });

    const seeded = await seedReceipt({
      lines: [
        { quantity: '2', destinationState: 'QUARANTINED' },
        { quantity: '3', destinationState: 'QUARANTINED' },
      ],
    });
    const { fx, approver, grnId } = seeded;
    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId);
    await expect(createInspection(fx.org.id, fx.actor.id, grnId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_exists' });

    const items = await getItems(fx.org.id, inspectionId);
    const [item1, item2] = items;
    await expect(recordItem(fx.org.id, fx.actor.id, item1.id, 'PASSED', 'SCRAP'))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_disposition_invalid' });
    await expect(recordItem(fx.org.id, fx.actor.id, item1.id, 'FAILED', null))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_disposition_invalid' });
    await expect(runtime.query(
      `SELECT public."record_inspection_item"($1::uuid,$2::uuid,'quality_inspection.record_item',$3::text,$4::text,$5::uuid,$6::text,$7::text,$8::text) AS id`,
      [fx.org.id, fx.actor.id, key('bad-status'), hashPayload({ bad: 1 }), item1.id, 'BOGUS', null, null],
    )).rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_item_invalid' });

    await recordItem(fx.org.id, fx.actor.id, item1.id, 'FAILED', 'SCRAP');
    await expect(recordItem(fx.org.id, fx.actor.id, item1.id, 'PASSED'))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_item_already_recorded' });

    // Incomplete approval is blocked.
    await expect(approveInspection(fx.org.id, approver.id, inspectionId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_incomplete' });

    // Creator cannot approve (SoD), before any state change.
    await expect(approveInspection(fx.org.id, fx.actor.id, inspectionId, { idemKey: key('self-approve') }))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_sod_violation' });

    // A recorder other than the creator also cannot approve.
    await recordItem(fx.org.id, approver.id, item2.id, 'PASSED');
    await expect(approveInspection(fx.org.id, approver.id, inspectionId, { idemKey: key('recorder-approve') }))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_sod_violation' });

    // Third actor approves successfully, and a second approval is rejected.
    const third = await createActor(owner, fx.org.id, QUALITY_PERMISSIONS);
    await approveInspection(fx.org.id, third.id, inspectionId);
    expect((await getInspection(fx.org.id, inspectionId)).status).toBe('FAILED');
    await expect(approveInspection(fx.org.id, third.id, inspectionId, { idemKey: key('second-approve') }))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_status_invalid' });
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('enforces permissions, protected-table privileges and cross-tenant denial at the DB layer', async () => {
    const seeded = await seedReceipt();
    const other = await seedReceipt();
    const { fx, approver, grnId } = seeded;

    const readOnly = await createActor(owner, fx.org.id, ['quality.read']);
    await expect(createInspection(fx.org.id, readOnly.id, grnId))
      .rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    // Create a real pending item for permission/cross-tenant checks.
    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId);
    const items = await getItems(fx.org.id, inspectionId);
    const itemId = items[0].id;
    await expect(recordItem(fx.org.id, readOnly.id, itemId, 'PASSED'))
      .rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });
    await expect(approveInspection(fx.org.id, readOnly.id, inspectionId))
      .rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    await expect(createInspection(fx.org.id, fx.actor.id, other.grnId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_goods_receipt_not_found' });
    const otherInspectionId = await createInspection(other.fx.org.id, other.fx.actor.id, other.grnId);
    const otherItems = await getItems(other.fx.org.id, otherInspectionId);
    await expect(recordItem(fx.org.id, fx.actor.id, otherItems[0].id, 'PASSED'))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_item_not_found' });
    await expect(approveInspection(fx.org.id, approver.id, otherInspectionId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_not_found' });
    // Cross-tenant attempts must not create any movement or state change.
    const otherAfter = await getInspection(other.fx.org.id, otherInspectionId);
    expect(otherAfter.status).toBe('PENDING');

    // Runtime cannot write protected quality tables directly.
    await expect(runtime.query('UPDATE "QualityInspection" SET note=$1 WHERE id=$2', ['x', inspectionId]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('DELETE FROM "InspectionItem" WHERE id=$1', [itemId]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query(
      'INSERT INTO "QualityInspection"("organizationId","goodsReceiptId","inspectedByUserId") VALUES ($1,$2,$3)',
      [fx.org.id, grnId, fx.actor.id],
    )).rejects.toMatchObject({ code: '42501' });
  });

  it('insufficient quarantined stock maps deterministically to 409 CONFLICT via quality-specific DB error markers', async () => {
    const seeded = await seedReceipt({ lines: [{ quantity: '3', destinationState: 'QUARANTINED' }] });
    const { fx, approver, grnId } = seeded;
    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId);
    const items = await getItems(fx.org.id, inspectionId);
    await recordItem(fx.org.id, fx.actor.id, items[0].id, 'PASSED');

    // Simulate another operation having consumed the quarantined stock first.
    await owner.query(
      `UPDATE public."StockBalance" SET "quarantinedQuantity"=0
       WHERE "organizationId"=$1 AND "productId"=$2 AND "warehouseId"=$3
         AND "storageLocationId"=$4 AND "lotId" IS NULL`,
      [fx.org.id, fx.product.id, fx.warehouse.id, fx.location.id],
    );

    await expect(approveInspection(fx.org.id, approver.id, inspectionId))
      .rejects.toMatchObject({ code: '23514', constraint: 'quality_inspection_insufficient_stock' });
    expect((await getInspection(fx.org.id, inspectionId)).status).toBe('PENDING');
    const movementCount = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public."StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType" LIKE 'QUALITY_INSPECTION_%'`,
      [fx.org.id],
    );
    expect(movementCount.rows[0]?.count).toBe('0');

    // The PG adapter may drop the CONSTRAINT field: deterministic message
    // fallback must still map the quality guard to CONFLICT.
    expect(mapDbErrorToAppError({
      code: '23514',
      message: 'Insufficient quarantined stock for quality inspection',
    })?.code).toBe('CONFLICT');
    expect(mapDbErrorToAppError({
      code: '23514',
      message: 'Stock balance delta would violate invariants for key (1, 2, 3, 4, 5)',
    })?.code).toBe('BAD_REQUEST');

    await setPassword(approver.id);
    const tokenApprover = await login(fx.org.slug, approver.email);
    const res = await api()
      .post('/api/v1/quality-inspections/approve')
      .set(auth(tokenApprover))
      .set(idem())
      .send({ qualityInspectionId: inspectionId });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect((await getInspection(fx.org.id, inspectionId)).status).toBe('PENDING');
  });

  it('lot/serial-tracked quarantine release preserves lot linkage and serial movement records', async () => {
    const seeded = await seedReceipt({
      lines: [{ quantity: '2', destinationState: 'QUARANTINED' }],
      trackLots: true,
      trackSerials: true,
    });
    const { fx, approver, grnId } = seeded;
    const line = await owner.query<{ lotId: string | null }>(
      'SELECT "lotId" FROM "GoodsReceiptLine" WHERE "id"=$1',
      [seeded.lines[0].lineId],
    );
    const lotId = line.rows[0]?.lotId ?? null;
    expect(lotId).toBeTruthy();

    const inspectionId = await createInspection(fx.org.id, fx.actor.id, grnId);
    const items = await getItems(fx.org.id, inspectionId);
    await recordItem(fx.org.id, fx.actor.id, items[0].id, 'PASSED');
    await approveInspection(fx.org.id, approver.id, inspectionId);

    const finalItems = await getItems(fx.org.id, inspectionId);
    const movement = await getMovement(finalItems[0].movementId as string);
    expect(movement.movementType).toBe('QUARANTINE_RELEASE');
    expect(movement.sourceLotId).toBe(lotId);
    expect(movement.destinationLotId).toBe(lotId);
    expect(movement.quantity).toBe('2.000000');

    const serialLinks = await owner.query<{ serialStatusAfter: string }>(
      `SELECT "serialStatusAfter"::text AS "serialStatusAfter"
       FROM public."StockMovementSerial"
       WHERE "movementId"=$1`,
      [movement.id],
    );
    expect(serialLinks.rows).toHaveLength(2);
    expect(serialLinks.rows.every((row) => row.serialStatusAfter === 'IN_STOCK')).toBe(true);
    const balance = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
      lotId,
    });
    expect(Number(balance?.quarantinedQuantity ?? 0)).toBeCloseTo(0, 6);
    expect(Number(balance?.availableQuantity ?? 0)).toBeCloseTo(2, 6);
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('API: validates DTOs, enforces idempotency, permissions, SoD, tenant isolation and lists tenant-scoped inspections', async () => {
    const seeded = await seedReceipt({ lines: [{ quantity: '4', destinationState: 'QUARANTINED' }] });
    const { fx, approver, grnId } = seeded;
    await setPassword(fx.actor.id);
    await setPassword(approver.id);
    const tokenInspector = await login(fx.org.slug, fx.actor.email);
    const tokenApprover = await login(fx.org.slug, approver.email);
    const readOnly = await createActor(owner, fx.org.id, ['quality.read']);
    await setPassword(readOnly.id);
    const tokenReadOnly = await login(fx.org.slug, readOnly.email);

    const missingIdem = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .send({ goodsReceiptId: grnId });
    expect(missingIdem.status).toBe(400);
    expect(missingIdem.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const badUuid = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .set(idem())
      .send({ goodsReceiptId: 'not-a-uuid' });
    expect(badUuid.status).toBe(400);
    expect(badUuid.body.error.code).toBe('VALIDATION_FAILED');

    const extraField = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .set(idem())
      .send({ goodsReceiptId: grnId, unexpected: true });
    expect(extraField.status).toBe(400);
    expect(extraField.body.error.code).toBe('VALIDATION_FAILED');

    const forbiddenCreate = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenReadOnly))
      .set(idem())
      .send({ goodsReceiptId: grnId });
    expect(forbiddenCreate.status).toBe(403);

    const createKey = randomUUID();
    const created = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .set('Idempotency-Key', createKey)
      .send({ goodsReceiptId: grnId, note: 'api inspection' });
    expect(created.status).toBe(201);
    const inspectionId = created.body.id as string;
    const replayed = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .set('Idempotency-Key', createKey)
      .send({ goodsReceiptId: grnId, note: 'api inspection' });
    expect(replayed.status).toBe(201);
    expect(replayed.body.id).toBe(inspectionId);
    const conflict = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .set('Idempotency-Key', createKey)
      .send({ goodsReceiptId: randomUUID(), note: 'api inspection' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const list = await api().get('/api/v1/quality-inspections').set(auth(tokenInspector));
    expect(list.status).toBe(200);
    const listItems = (Array.isArray(list.body) ? list.body : list.body.items) as Array<{
      id: string;
      status: string;
      items: Array<{ id: string; status: string; movementId: string | null }>;
    }>;
    const listed = listItems.find((entry) => entry.id === inspectionId);
    expect(listed).toBeTruthy();
    expect(listed?.status).toBe('PENDING');
    expect(listed?.items).toHaveLength(1);
    const itemId = listed?.items[0].id as string;
    expect(listed?.items[0].status).toBe('PENDING');

    const listReadOnly = await api().get('/api/v1/quality-inspections').set(auth(tokenReadOnly));
    expect(listReadOnly.status).toBe(200);

    const checkItemValidation = async (body: Record<string, unknown>) => {
      const res = await api()
        .post('/api/v1/quality-inspections/items')
        .set(auth(tokenInspector))
        .set(idem())
        .send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    };
    await checkItemValidation({ inspectionItemId: itemId, status: 'BOGUS' });
    await checkItemValidation({ inspectionItemId: itemId, status: 'FAILED' });
    await checkItemValidation({ inspectionItemId: itemId, status: 'PASSED', dispositionKind: 'SCRAP' });
    await checkItemValidation({ inspectionItemId: itemId, status: 'FAILED', dispositionKind: 'RESTOCK' });
    await checkItemValidation({ inspectionItemId: itemId, status: 'PASSED', extra: 1 });

    const itemKey = randomUUID();
    const recorded = await api()
      .post('/api/v1/quality-inspections/items')
      .set(auth(tokenInspector))
      .set('Idempotency-Key', itemKey)
      .send({ inspectionItemId: itemId, status: 'PASSED', note: 'api pass' });
    expect(recorded.status).toBe(201);
    expect(recorded.body.id).toBe(itemId);
    const itemReplay = await api()
      .post('/api/v1/quality-inspections/items')
      .set(auth(tokenInspector))
      .set('Idempotency-Key', itemKey)
      .send({ inspectionItemId: itemId, status: 'PASSED', note: 'api pass' });
    expect(itemReplay.status).toBe(201);
    expect(itemReplay.body.id).toBe(itemId);
    const itemConflict = await api()
      .post('/api/v1/quality-inspections/items')
      .set(auth(tokenInspector))
      .set('Idempotency-Key', itemKey)
      .send({ inspectionItemId: itemId, status: 'PASSED', note: 'changed' });
    expect(itemConflict.status).toBe(409);
    expect(itemConflict.body.error.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const forbiddenRecord = await api()
      .post('/api/v1/quality-inspections/items')
      .set(auth(tokenReadOnly))
      .set(idem())
      .send({ inspectionItemId: itemId, status: 'PASSED' });
    expect(forbiddenRecord.status).toBe(403);

    const forbiddenApprove = await api()
      .post('/api/v1/quality-inspections/approve')
      .set(auth(tokenReadOnly))
      .set(idem())
      .send({ qualityInspectionId: inspectionId });
    expect(forbiddenApprove.status).toBe(403);

    const selfApprove = await api()
      .post('/api/v1/quality-inspections/approve')
      .set(auth(tokenInspector))
      .set(idem())
      .send({ qualityInspectionId: inspectionId });
    expect(selfApprove.status).toBe(409);
    expect(selfApprove.body.error.code).toBe('CONFLICT');

    const approveKey = randomUUID();
    const approved = await api()
      .post('/api/v1/quality-inspections/approve')
      .set(auth(tokenApprover))
      .set('Idempotency-Key', approveKey)
      .send({ qualityInspectionId: inspectionId });
    expect(approved.status).toBe(201);
    expect(approved.body.id).toBe(inspectionId);
    const approveReplay = await api()
      .post('/api/v1/quality-inspections/approve')
      .set(auth(tokenApprover))
      .set('Idempotency-Key', approveKey)
      .send({ qualityInspectionId: inspectionId });
    expect(approveReplay.status).toBe(201);
    expect(approveReplay.body.id).toBe(inspectionId);

    const listAfter = await api().get('/api/v1/quality-inspections').set(auth(tokenInspector));
    expect(listAfter.status).toBe(200);
    const listAfterItems = (Array.isArray(listAfter.body) ? listAfter.body : listAfter.body.items) as Array<{
      id: string;
      status: string;
      items: Array<{ id: string; status: string; movementId: string | null }>;
    }>;
    const listedAfter = listAfterItems.find((entry) => entry.id === inspectionId);
    expect(listedAfter?.status).toBe('PASSED');
    expect(listedAfter?.items[0].status).toBe('PASSED');
    expect(listedAfter?.items[0].movementId).toBeTruthy();

    const balance = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(Number(balance?.quarantinedQuantity ?? 0)).toBeCloseTo(0, 6);
    expect(Number(balance?.availableQuantity ?? 0)).toBeCloseTo(4, 6);

    // Tenant isolation through the API: uniform 404 for cross-tenant writes and isolated lists.
    const other = await seedReceipt({ lines: [{ quantity: '1', destinationState: 'QUARANTINED' }] });
    await setPassword(other.fx.actor.id);
    const tokenOtherInspector = await login(other.fx.org.slug, other.fx.actor.email);
    const otherCreated = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenOtherInspector))
      .set(idem())
      .send({ goodsReceiptId: other.grnId });
    expect(otherCreated.status).toBe(201);
    const otherInspectionId = otherCreated.body.id as string;
    const otherItems = await getItems(other.fx.org.id, otherInspectionId);
    const otherItemId = otherItems[0].id;

    const crossCreate = await api()
      .post('/api/v1/quality-inspections')
      .set(auth(tokenInspector))
      .set(idem())
      .send({ goodsReceiptId: other.grnId });
    expect(crossCreate.status).toBe(404);
    expect(crossCreate.body.error.code).toBe('RESOURCE_NOT_FOUND');

    const crossRecord = await api()
      .post('/api/v1/quality-inspections/items')
      .set(auth(tokenInspector))
      .set(idem())
      .send({ inspectionItemId: otherItemId, status: 'PASSED' });
    expect(crossRecord.status).toBe(404);
    expect(crossRecord.body.error.code).toBe('RESOURCE_NOT_FOUND');

    const crossApprove = await api()
      .post('/api/v1/quality-inspections/approve')
      .set(auth(tokenInspector))
      .set(idem())
      .send({ qualityInspectionId: otherInspectionId });
    expect(crossApprove.status).toBe(404);
    expect(crossApprove.body.error.code).toBe('RESOURCE_NOT_FOUND');

    const isolatedList = await api().get('/api/v1/quality-inspections').set(auth(tokenInspector));
    expect(isolatedList.status).toBe(200);
    const isolatedItems = (Array.isArray(isolatedList.body) ? isolatedList.body : isolatedList.body.items) as Array<{ id: string }>;
    expect(isolatedItems.map((entry) => entry.id)).not.toContain(otherInspectionId);
    expect((await getInspection(other.fx.org.id, otherInspectionId)).status).toBe('PENDING');
    await expectZeroReconciliation(runtime, fx.org.id);
    await expectZeroReconciliation(runtime, other.fx.org.id);
  });
});
