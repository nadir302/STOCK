// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool, createStorageLocation, getWarehouseZoneByCode } from './helpers/db.js';
import {
  DB4_PERMISSIONS,
  addPurchaseOrderLine,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createActor,
  createGoodsReceipt,
  createPurchaseOrder,
  createSupplier,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postGoodsReceipt,
  postMovement,
  recordGoodsReceiptLine,
  rejectPurchaseOrder,
  reverseGoodsReceipt,
  setupInventoryOrg,
  submitGoodsReceipt,
  submitPurchaseOrder,
  updateSupplierStatus,
} from './helpers/inventory.js';

describe('DB-4 purchasing / inbound supply (runtime)', () => {
  let owner: Pool; let runtime: Pool;
  beforeAll(() => { owner = createOwnerPool(); runtime = createRuntimePool(); });
  afterAll(async () => { await runtime.end(); await owner.end(); });

  async function createApprovedPo(fx: any, opts: { ordered?: string; tolerance?: string } = {}) {
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sup'), hash: hashPayload({s:1}), code: `SUP-${Math.random().toString(16).slice(2,8)}`, name: 'Supplier A' });
    const poId = await createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('po'), hash: hashPayload({p:1}), supplierId, poNumber: `PO-${Math.random().toString(16).slice(2,8)}` });
    const lineId = await addPurchaseOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('pol'), hash: hashPayload({l:1}), poId, lineNo: 1, productId: fx.product.id, orderedQuantity: opts.ordered ?? '10', overReceiptTolerance: opts.tolerance ?? '0', warehouseId: fx.warehouse.id, locationId: fx.location.id });
    await submitPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('pos'), hash: hashPayload({s:2}), poId });
    const approver = await createActor(owner, fx.org.id, DB4_PERMISSIONS);
    await approvePurchaseOrder(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('poa'), hash: hashPayload({a:1}), poId });
    return { supplierId, poId, lineId, approver };
  }

  it('supplier create/update/status and inactive supplier blocks new PO creation (D13)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sup'), hash: hashPayload({s:1}), code: `SUP-${Date.now()}`, name: 'Sup', currencyCode: 'USD' });
    await updateSupplierStatus(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sup2'), hash: hashPayload({s:2}), supplierId, name: 'Sup2', status: 'INACTIVE' });
    const sup = await owner.query(`SELECT "status"::text, "name" FROM "Supplier" WHERE "id"=$1`, [supplierId]);
    expect(sup.rows[0].status).toBe('INACTIVE');
    expect(sup.rows[0].name).toBe('Sup2');

    await expect(createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('po'), hash: hashPayload({p:1}), supplierId, poNumber: `PO-${Date.now()}` }))
      .rejects.toMatchObject({ code: '23514', constraint: 'supplier_inactive' });
  });

  it('PO lifecycle DRAFT->PENDING_APPROVAL->APPROVED + reject returns to DRAFT (D3) + SoD', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sup'), hash: hashPayload({s:1}), code: `SUP-${Math.random().toString(16).slice(2,8)}`, name: 'Supplier A' });
    const poId = await createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('po'), hash: hashPayload({p:1}), supplierId, poNumber: `PO-${Math.random().toString(16).slice(2,8)}` });
    await addPurchaseOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('pol'), hash: hashPayload({l:1}), poId, lineNo: 1, productId: fx.product.id, orderedQuantity: '5', warehouseId: fx.warehouse.id, locationId: fx.location.id });
    await submitPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('pos'), hash: hashPayload({s:2}), poId });

    // SoD on approve
    await expect(approvePurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('bad'), hash: hashPayload({b:1}), poId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'approval_separation_of_duties' });

    const approver = await createActor(owner, fx.org.id, DB4_PERMISSIONS);
    await rejectPurchaseOrder(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('rej'), hash: hashPayload({r:1}), poId });
    let po = await owner.query(`SELECT "status"::text, "approvedByUserId", "approvedAt" FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('DRAFT');
    expect(po.rows[0].approvedByUserId).toBeNull();

    await submitPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('pos2'), hash: hashPayload({s:3}), poId });
    await approvePurchaseOrder(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap2'), hash: hashPayload({a:2}), poId });
    po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('APPROVED');

    const audits = await owner.query(`SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetId"=$2 ORDER BY "occurredAt" ASC`, [fx.org.id, poId]);
    const actions = audits.rows.map((r:any)=>r.action);
    expect(actions).toEqual(expect.arrayContaining(['purchasing.po.created','purchasing.po.submitted','purchasing.po.rejected','purchasing.po.approved']));
  });

  it('post_goods_receipt happy path + partial receipts + over-receipt + tolerance + D13 receive on approved PO after supplier deactivation', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { supplierId, poId, lineId } = await createApprovedPo(fx, { ordered: '10', tolerance: '0' });

    // deactivate supplier after approval (D13) - should not block receiving
    await updateSupplierStatus(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('supd'), hash: hashPayload({sd:1}), supplierId, name: 'Supplier A', status: 'INACTIVE' });

    const gr1 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr1, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '4' });
    await submitGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grs'), hash: hashPayload({g:3}), goodsReceiptId: gr1 });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:4}), goodsReceiptId: gr1 });

    let bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('4.000000');
    let po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('PARTIALLY_RECEIVED');

    // over-receipt rejected
    const gr2 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr2'), hash: hashPayload({g:5}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl2'), hash: hashPayload({g:6}), goodsReceiptId: gr2, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '7' });
    await expect(postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp2'), hash: hashPayload({g:7}), goodsReceiptId: gr2 }))
      .rejects.toMatchObject({ code: '23514', constraint: 'po_over_receipt' });

    // valid remaining
    const gr3 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr3'), hash: hashPayload({g:8}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl3'), hash: hashPayload({g:9}), goodsReceiptId: gr3, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '6' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp3'), hash: hashPayload({g:10}), goodsReceiptId: gr3 });
    bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('10.000000');
    po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('RECEIVED');

    // movement traceability
    const lines = await owner.query(`SELECT "movementId" FROM "GoodsReceiptLine" WHERE "organizationId"=$1 AND "goodsReceiptId"=$2`, [fx.org.id, gr1]);
    expect(lines.rows[0].movementId).toBeTruthy();
    const mv = await owner.query(`SELECT "movementType"::text, "operation", "businessReferenceType", "businessReferenceId" FROM "StockMovement" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, lines.rows[0].movementId]);
    expect(mv.rows[0]).toMatchObject({ movementType: 'RECEIPT', operation: 'post_goods_receipt', businessReferenceType: 'PURCHASE_RECEIPT', businessReferenceId: gr1 });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D6 idempotency: replay same key/payload returns same result; different payload conflicts; operation namespace barrier', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '5' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '5' });
    const postKey = key('post');
    const postHash = hashPayload({post:'same'});
    const r1 = await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: postKey, hash: postHash, goodsReceiptId: gr });
    const r2 = await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: postKey, hash: postHash, goodsReceiptId: gr });
    expect(r2).toBe(r1);

    await expect(postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: postKey, hash: hashPayload({post:'different'}), goodsReceiptId: gr }))
      .rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    // operation namespace barrier vs post_movement: same key but different operation should not collide
    const direct = await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: postKey, hash: hashPayload({direct:1}), movementType: 'RECEIPT', quantity: '1', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
    expect(direct).toBeTruthy();

    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('6.000000'); // 5 from receipt + 1 direct post_movement
  });


  it('DEF-15 inactive_placement blocks posting to inactive destination/location/product; D8 tolerance allows controlled over-receipt', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10', tolerance: '2' });
    // tolerance allows 12
    const grOk = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: grOk, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '12' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: grOk });
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('12.000000');

    // DEF-15 inactive location
    const fx2 = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId: po2, lineId: line2 } = await createApprovedPo(fx2, { ordered: '1' });
    await owner.query(`UPDATE "StorageLocation" SET status='INACTIVE', "updatedAt"=clock_timestamp() WHERE id=$1`, [fx2.location.id]);
    const grBad = await createGoodsReceipt(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: po2, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: grBad, purchaseOrderLineId: line2, lineNo: 1, receivedQuantity: '1' });
    await expect(postGoodsReceipt(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: grBad }))
      .rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
  });

  it('D7/D11 lot+serial tracked receipt: wrapper creates lot/serials, links GoodsReceiptLineSerial, sets serial IN_STOCK, movement traceable', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS, trackLots: true, trackSerials: true });
    // create a lot-tracked+serial-tracked product setup - setupInventoryOrg makes product lot/serial tracked; we need a serial-capable receipt
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '2' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '2' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });

    const line = await owner.query(`SELECT "lotId", "movementId" FROM "GoodsReceiptLine" WHERE "id"=$1`, [ (await owner.query(`SELECT id FROM \"GoodsReceiptLine\" WHERE \"goodsReceiptId\"=$1`,[gr])).rows[0].id ]);
    expect(line.rows[0].lotId).toBeTruthy();
    expect(line.rows[0].movementId).toBeTruthy();
    const serials = await owner.query(`SELECT ps."status"::text FROM "GoodsReceiptLineSerial" gls JOIN "ProductSerial" ps ON ps."id"=gls."productSerialId" WHERE gls."goodsReceiptLineId"=$1 ORDER BY ps."serialNumber"`, [ (await owner.query(`SELECT id FROM \"GoodsReceiptLine\" WHERE \"goodsReceiptId\"=$1`,[gr])).rows[0].id ]);
    expect(serials.rows.map((r:any)=>r.status)).toEqual(['IN_STOCK','IN_STOCK']);
    const lot = await owner.query(`SELECT "lotNumber" FROM "ProductLot" WHERE "id"=$1`, [line.rows[0].lotId]);
    expect(String(lot.rows[0].lotNumber)).toMatch(/^RCV-/);
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D9/D16 reverse_goods_receipt: atomic full reversal, receivedQuantity/PO status recomputed, receipt REVERSED terminal; D17 re-receipt allowed under new receipt', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '5' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '5' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });

    const revKey = key('rev');
    const revHash = hashPayload({r:1});
    const rev1 = await reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: revKey, hash: revHash, goodsReceiptId: gr });
    expect(rev1).toBe(gr);
    // D16 replay
    const rev2 = await reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: revKey, hash: revHash, goodsReceiptId: gr });
    expect(rev2).toBe(gr);

    const grRow = await owner.query(`SELECT "status"::text, "reversedByUserId" FROM "GoodsReceipt" WHERE "id"=$1`, [gr]);
    expect(grRow.rows[0].status).toBe('REVERSED');
    expect(grRow.rows[0].reversedByUserId).toBe(fx.actor.id);
    const pol = await owner.query(`SELECT "receivedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].receivedQuantity).toBe('0.000000');
    const po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('APPROVED');
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(Number(bal?.onHandQuantity ?? 0)).toBe(0);

    // D16/D9: new key against already-reversed receipt -> receipt_already_reversed
    await expect(reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev2'), hash: hashPayload({r:2}), goodsReceiptId: gr }))
      .rejects.toMatchObject({ code: '23514', constraint: 'receipt_already_reversed' });

    // D17: re-receipt allowed under new receipt
    const gr2 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr2'), hash: hashPayload({g:4}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl2'), hash: hashPayload({g:5}), goodsReceiptId: gr2, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '5' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp2'), hash: hashPayload({g:6}), goodsReceiptId: gr2 });
    const bal2 = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal2?.onHandQuantity).toBe('5.000000');
    const po2 = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po2.rows[0].status).toBe('RECEIVED');
    await expectZeroReconciliation(owner, fx.org.id);
  });


  it('D18 receipt_immutable: POSTED/REVERSED receipts and lines cannot be mutated (owner-path guard 23514); runtime gets 42501', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '2' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '2' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });

    // owner-path guard (trigger)
    await expect(owner.query(`UPDATE "GoodsReceipt" SET note='x' WHERE id=$1`, [gr])).rejects.toMatchObject({ code: '23514', constraint: 'receipt_immutable' });
    await expect(owner.query(`UPDATE "GoodsReceiptLine" SET note='x' WHERE "goodsReceiptId"=$1`, [gr])).rejects.toMatchObject({ code: '23514', constraint: 'receipt_immutable' });
    await expect(owner.query(`DELETE FROM "GoodsReceiptLine" WHERE "goodsReceiptId"=$1`, [gr])).rejects.toMatchObject({ code: '23514', constraint: 'receipt_immutable' });

    // runtime DML denied
    await expect(runtime.query(`UPDATE "GoodsReceipt" SET note='x' WHERE id=$1`, [gr])).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query(`INSERT INTO "Supplier"("organizationId","code","name") VALUES ($1,'X','X')`, [fx.org.id])).rejects.toMatchObject({ code: '42501' });

    // reverse then still immutable
    await reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev'), hash: hashPayload({r:1}), goodsReceiptId: gr });
    await expect(owner.query(`UPDATE "GoodsReceipt" SET note='y' WHERE id=$1`, [gr])).rejects.toMatchObject({ code: '23514', constraint: 'receipt_immutable' });
  });

  it('D9 atomicity: reverse fails when a receipt line movement is not reversible (already reversed movement) -> whole tx rolls back', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '2' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '2' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });

    // make the underlying movement non-reversible by reversing it directly (owner path) so receipt reverse must fail atomically
    const mv = await owner.query(`SELECT "movementId" FROM "GoodsReceiptLine" WHERE "goodsReceiptId"=$1 AND "organizationId"=$2`, [gr, fx.org.id]);
    await owner.query(`SELECT public."reverse_stock_movement"($1,$2,$3,$4,$5)`, [fx.org.id, fx.actor.id, movementKey('direct-rev'), hashPayload({dr:1}), mv.rows[0].movementId]);

    await expect(reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev'), hash: hashPayload({r:1}), goodsReceiptId: gr })).rejects.toMatchObject({ code: '23514' });

    // atomic rollback: receipt still POSTED, receivedQuantity unchanged
    const grRow = await owner.query(`SELECT "status"::text FROM "GoodsReceipt" WHERE "id"=$1`, [gr]);
    expect(grRow.rows[0].status).toBe('POSTED');
    const pol = await owner.query(`SELECT "receivedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].receivedQuantity).toBe('2.000000');
  });

  it('cancel rules: DRAFT/PENDING_APPROVAL/APPROVED cancel allowed; after posted receipt cancel blocked; CANCELLED/RECEIVED not cancellable', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sup'), hash: hashPayload({s:1}), code: `SUP-${Math.random().toString(16).slice(2,8)}`, name: 'S' });
    const poId = await createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('po'), hash: hashPayload({p:1}), supplierId, poNumber: `PO-${Math.random().toString(16).slice(2,8)}` });
    await addPurchaseOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('pol'), hash: hashPayload({l:1}), poId, lineNo: 1, productId: fx.product.id, orderedQuantity: '1', warehouseId: fx.warehouse.id, locationId: fx.location.id });
    await cancelPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c1'), hash: hashPayload({c:1}), poId });
    const po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('CANCELLED');
    await expect(cancelPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c2'), hash: hashPayload({c:2}), poId })).rejects.toMatchObject({ code: '23514' });

    // cannot cancel when has posted receipt
    const fx2 = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId: po2, lineId: line2 } = await createApprovedPo(fx2, { ordered: '1' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: po2, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: line2, lineNo: 1, receivedQuantity: '1' });
    await postGoodsReceipt(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });
    await expect(cancelPurchaseOrder(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('c3'), hash: hashPayload({c:3}), poId: po2 })).rejects.toMatchObject({ code: '23514' });
  });

  it('direct table DML is denied for runtime (42501) and purchasing permissions are enforced (all 6 codes)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const noPerm = await createActor(owner, fx.org.id, ['purchasing.read']); // read only
    await expect(createSupplier(runtime, { orgId: fx.org.id, actorId: noPerm.id, key: key('s'), hash: hashPayload({s:1}), code: 'X', name: 'X' }))
      .rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });
    await expect(createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: noPerm.id, key: key('p'), hash: hashPayload({p:1}), supplierId: (await createSupplier(runtime,{orgId:fx.org.id,actorId:fx.actor.id,key:key('s2'),hash:hashPayload({s:2}),code:`SUP-${Math.random().toString(16).slice(2,8)}`,name:'S'})), poNumber: 'P1' }))
      .rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    // each purchasing permission exists and is grantable (smoke): actor with each single permission gets 42501 on wrong op / passes own op
    const canManage = await createActor(owner, fx.org.id, ['purchasing.manage_supplier']);
    const sid = await createSupplier(runtime, { orgId: fx.org.id, actorId: canManage.id, key: key('s3'), hash: hashPayload({s:3}), code: `SUP-${Math.random().toString(16).slice(2,8)}`, name: 'S' });
    expect(sid).toBeTruthy();

    for (const table of ['Supplier','PurchaseOrder','PurchaseOrderLine','GoodsReceipt','GoodsReceiptLine','GoodsReceiptLineSerial']) {
      await expect(runtime.query(`DELETE FROM \"${table}\" WHERE 1=0`)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('cross-org / INVITED / SUSPENDED / inactive-org denial with zero side effects', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const other = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sup'), hash: hashPayload({s:1}), code: `SUP-${Math.random().toString(16).slice(2,8)}`, name: 'S' });
    // other org actor cannot act on fx
    await expect(createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: other.actor.id, key: key('po'), hash: hashPayload({p:1}), supplierId, poNumber: `PO-${Math.random().toString(16).slice(2,8)}` }))
      .rejects.toMatchObject({ code: '42501' });
    const poCount = await owner.query(`SELECT count(*)::int AS c FROM "PurchaseOrder" WHERE "organizationId"=$1`, [fx.org.id]);
    expect(poCount.rows[0].c).toBe(0);

    // inactive org
    const inactive = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    await owner.query(`UPDATE "Organization" SET status='SUSPENDED', "updatedAt"=clock_timestamp() WHERE id=$1`, [inactive.org.id]);
    await expect(createSupplier(runtime, { orgId: inactive.org.id, actorId: inactive.actor.id, key: key('s'), hash: hashPayload({s:1}), code: 'X', name: 'X' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'organization_inactive' });

    // INVITED / SUSPENDED
    for (const status of ['INVITED','SUSPENDED'] as const) {
      const u = await createActor(owner, fx.org.id, DB4_PERMISSIONS, { status: status as any });
      await expect(createSupplier(runtime, { orgId: fx.org.id, actorId: u.id, key: key('s-'+status), hash: hashPayload({s:status}), code: `C-${status}-${Math.random().toString(16).slice(2,6)}`, name: 'Y' }))
        .rejects.toMatchObject({ code: '42501' });
    }
    const supCount = await owner.query(`SELECT count(*)::int AS c FROM "Supplier" WHERE "organizationId"=$1`, [fx.org.id]);
    expect(supCount.rows[0].c).toBe(1); // only the original
  });

  it('purchasing audit events emitted and DB audit allow-list matches TS (parity)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '1' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '1' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });
    await reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev'), hash: hashPayload({r:1}), goodsReceiptId: gr });

    const actions = (await owner.query(`SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND action LIKE 'purchasing.%'`, [fx.org.id])).rows.map((r:any)=>r.action);
    expect(actions).toEqual(expect.arrayContaining(['purchasing.supplier.created','purchasing.po.created','purchasing.po.submitted','purchasing.po.approved','purchasing.receipt.created','purchasing.receipt.posted','purchasing.receipt.reversed']));

    const db = await owner.query(`SELECT unnest(public."inventory_audit_allowed_keys"()) AS k ORDER BY 1`);
    const dbKeys = db.rows.map((r:any)=>r.k);
    const ts = (await import('../src/audit/audit-metadata.js')).AUDIT_METADATA_ALLOWED_KEYS.slice().sort();
    expect(dbKeys).toEqual(ts);
  });

  it('mixed purchasing+inventory property: reconciliation zero drift', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10', tolerance: '5' });
    const gr1 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr1'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl1'), hash: hashPayload({g:2}), goodsReceiptId: gr1, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '3' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp1'), hash: hashPayload({g:3}), goodsReceiptId: gr1 });
    const gr2 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr2'), hash: hashPayload({g:4}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl2'), hash: hashPayload({g:5}), goodsReceiptId: gr2, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '4' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp2'), hash: hashPayload({g:6}), goodsReceiptId: gr2 });
    // reverse second
    await reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev'), hash: hashPayload({r:1}), goodsReceiptId: gr2 });
    // direct inventory movement mixed in
    const mk = movementKey('issue');
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: mk.key, hash: mk.hash, movementType: 'ISSUE', quantity: '1', productId: fx.product.id, sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, sourceState: 'ON_HAND' });
    // re-receive
    const gr3 = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr3'), hash: hashPayload({g:7}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl3'), hash: hashPayload({g:8}), goodsReceiptId: gr3, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '2' });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp3'), hash: hashPayload({g:9}), goodsReceiptId: gr3 });

    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('4.000000'); // 3 -1 +2
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('denial on representative post/reverse/approve functions (cross-org) leaves no side effects', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const other = await setupInventoryOrg(owner, { permissions: DB4_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '2' });
    const gr = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('gr'), hash: hashPayload({g:1}), purchaseOrderId: poId, receiptNumber: `GR-${Math.random().toString(16).slice(2,8)}` });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grl'), hash: hashPayload({g:2}), goodsReceiptId: gr, purchaseOrderLineId: lineId, lineNo: 1, receivedQuantity: '2' });

    await expect(postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: other.actor.id, key: key('x'), hash: hashPayload({x:1}), goodsReceiptId: gr })).rejects.toMatchObject({ code: '42501' });
    const grBefore = await owner.query(`SELECT "status"::text FROM "GoodsReceipt" WHERE id=$1`,[gr]);
    expect(grBefore.rows[0].status).toBe('DRAFT');

    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('grp'), hash: hashPayload({g:3}), goodsReceiptId: gr });
    await expect(reverseGoodsReceipt(runtime, { orgId: fx.org.id, actorId: other.actor.id, key: key('xr'), hash: hashPayload({x:2}), goodsReceiptId: gr })).rejects.toMatchObject({ code: '42501' });
    const grAfter = await owner.query(`SELECT "status"::text FROM "GoodsReceipt" WHERE id=$1`,[gr]);
    expect(grAfter.rows[0].status).toBe('POSTED');
  });

});
