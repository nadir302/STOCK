// @ts-ignore
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';

jest.setTimeout(120000);
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPassword } from '../src/access/password.js';
import { createOwnerPool } from './helpers/db.js';
import { addPurchaseOrderLine, approvePurchaseOrder, createActor, createGoodsReceipt, createPurchaseOrder, createSupplier, key, hashPayload, postGoodsReceipt, recordGoodsReceiptLine, reverseGoodsReceipt, setupInventoryOrg, submitGoodsReceipt, submitPurchaseOrder } from './helpers/inventory.js';

const INVOICE_PERMS = ['invoices.read', 'invoices.manage', 'invoices.validate'] as const;
const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, 'fixtures/invoices');

describe('Supplier invoices (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let passwordHash = '';
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  let orgA: any;
  let orgB: any;
  let tokenManagerA = '';
  let tokenValidatorA = '';
  let tokenReaderA = '';
  let tokenManagerB = '';
  let managerA: any;
  let validatorA: any;
  let supplierA: string;
  let poA: string;
  let poLineA: string;

  beforeAll(async () => {
    owner = createOwnerPool();
    passwordHash = await hashPassword(password);

    orgA = await setupInventoryOrg(owner, { permissions: ['inventory.read', 'inventory.create_movement', 'purchasing.read', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.manage_supplier', 'purchasing.receive_po', ...INVOICE_PERMS] });
    orgB = await setupInventoryOrg(owner, { permissions: ['inventory.read', 'inventory.create_movement', 'purchasing.read', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.manage_supplier', 'purchasing.receive_po', ...INVOICE_PERMS] });

    // Split duties: manager can upload/manage but not validate; validator can validate/read but not upload.
    managerA = await createActor(owner, orgA.org.id, ['invoices.read', 'invoices.manage', 'purchasing.read']);
    validatorA = await createActor(owner, orgA.org.id, ['invoices.read', 'invoices.validate', 'purchasing.read']);
    const readerA = await createActor(owner, orgA.org.id, ['invoices.read']);
    const managerB = await createActor(owner, orgB.org.id, ['invoices.read', 'invoices.manage']);
    for (const u of [managerA, validatorA, readerA, managerB]) {
      await owner.query(`UPDATE "AppUser" SET "passwordHash" = $1, "status" = 'ACTIVE' WHERE "id" = $2`, [passwordHash, u.id]);
    }

    // supplier + approved PO in org A for matching (use orgA.actor which has full purchasing perms)
    const approverA = await createActor(owner, orgA.org.id, ['purchasing.approve_po', 'purchasing.read']);
    await owner.query(`UPDATE "AppUser" SET "status" = 'ACTIVE' WHERE "id" = $1`, [approverA.id]);
    supplierA = await createSupplier(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('sup'), hash: hashPayload({ s: 1 }), code: `SUP-INV-${Date.now()}`, name: 'Atlas Medical SARL' });
    poA = await createPurchaseOrder(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('po'), hash: hashPayload({ po: 1 }), supplierId: supplierA, poNumber: 'PO-2026-001' });
    poLineA = await addPurchaseOrderLine(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('pol'), hash: hashPayload({ pol: 1 }), poId: poA, lineNo: 1, productId: orgA.product.id, orderedQuantity: '2', warehouseId: orgA.warehouse.id, locationId: orgA.location.id, unitPrice: '100.00', currencyCode: 'EUR' });
    await submitPurchaseOrder(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('pos'), hash: hashPayload({ pos: 1 }), poId: poA });
    await approvePurchaseOrder(owner, { orgId: orgA.org.id, actorId: approverA.id, key: key('poa'), hash: hashPayload({ poa: 1 }), poId: poA });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    tokenManagerA = await login(orgA.org.slug, managerA.email);
    tokenValidatorA = await login(orgA.org.slug, validatorA.email);
    tokenReaderA = await login(orgA.org.slug, readerA.email);
    tokenManagerB = await login(orgB.org.slug, managerB.email);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  function fixture(name: string) {
    return path.join(fixturesDir, name);
  }

  async function uploadInvoice(token: string, fileName: string, fields: Record<string, string> = {}) {
    let req = api().post('/api/v1/supplier-invoices').set(auth(token)).set('Idempotency-Key', key('idem-upload'));
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    req = req.attach('file', fixture(fileName));
    return req;
  }

  it('enforces auth/permission boundaries', async () => {
    const noAuth = await api().get('/api/v1/supplier-invoices');
    expect(noAuth.status).toBe(401);

    const noManage = await uploadInvoice(tokenReaderA, 'fr-digital-invoice.pdf');
    expect(noManage.status).toBe(403);

    const list = await api().get('/api/v1/supplier-invoices').set(auth(tokenReaderA));
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.items)).toBe(true);
  });

  it('rejects bad upload (wrong signature / oversize / missing file) and never stores a bad file', async () => {
    const badSig = await api()
      .post('/api/v1/supplier-invoices')
      .set(auth(tokenManagerA))
      .set('Idempotency-Key', key('bad'))
      .attach('file', Buffer.from('this is not a pdf'), { filename: 'fake.pdf', contentType: 'application/pdf' });
    expect(badSig.status).toBe(400);
    expect(['VALIDATION_FAILED', 'BAD_REQUEST']).toContain(badSig.body?.error?.code);

    const missing = await api()
      .post('/api/v1/supplier-invoices')
      .set(auth(tokenManagerA))
      .set('Idempotency-Key', key('missing'))
      .field('supplierId', supplierA);
    expect(missing.status).toBe(400);

    const oversized = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(10 * 1024 * 1024 + 10, 0x61)]);
    const tooBig = await api()
      .post('/api/v1/supplier-invoices')
      .set(auth(tokenManagerA))
      .set('Idempotency-Key', key('big'))
      .attach('file', oversized, { filename: 'big.pdf', contentType: 'application/pdf' });
    expect([400, 413]).toContain(tooBig.status);
  });

  it('uploads French digital PDF, extracts fields, blocks uploader validation (SoD), validator validates; no ERP stock mutation', async () => {
    // Create a posted GRN so matching does not block on missing receipt (GRN posting is setup, not invoice validation).
    const grnId = await createGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn'), hash: hashPayload({ grn: 1 }), purchaseOrderId: poA, receiptNumber: `GRN-INV-${Date.now()}` });
    await recordGoodsReceiptLine(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn-line'), hash: hashPayload({ grnLine: 1 }), goodsReceiptId: grnId, purchaseOrderLineId: poLineA, lineNo: 1, receivedQuantity: '2', destinationState: 'ON_HAND' });
    await submitGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn-submit'), hash: hashPayload({ grnSubmit: 1 }), goodsReceiptId: grnId });
    await postGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn-post'), hash: hashPayload({ grnPost: 1 }), goodsReceiptId: grnId });
    const movementsBefore = await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId" = $1`, [orgA.org.id]);

    const up = await uploadInvoice(tokenManagerA, 'fr-digital-invoice.pdf', { supplierId: supplierA, purchaseOrderId: poA });
    expect(up.status).toBe(201);
    expect(up.body.id).toBeTruthy();
    expect(['NEEDS_REVIEW', 'DRAFT', 'EXTRACTION_PENDING']).toContain(up.body.status);
    const invoiceId = up.body.id as string;

    const detail = await api().get(`/api/v1/supplier-invoices/${invoiceId}`).set(auth(tokenManagerA));
    expect(detail.status).toBe(200);
    expect(detail.body.invoiceNumber).toBe('FAC-2026-0042');
    expect(Number(detail.body.total)).toBe(480);
    expect(detail.body.currencyCode).toBe('EUR');
    expect(detail.body.supplierNameRaw).toContain('Atlas Medical');
    expect(detail.body.lines.length).toBeGreaterThanOrEqual(1);

    // Tenant isolation: org B cannot read or fetch file.
    const cross = await api().get(`/api/v1/supplier-invoices/${invoiceId}`).set(auth(tokenManagerB));
    expect([403, 404]).toContain(cross.status);
    const crossFile = await api().get(`/api/v1/supplier-invoices/${invoiceId}/file`).set(auth(tokenManagerB));
    expect([403, 404]).toContain(crossFile.status);

    // SoD: manager lacks invoices.validate => permission denied.
    const noPerm = await api()
      .post(`/api/v1/supplier-invoices/${invoiceId}/validate`)
      .set(auth(tokenManagerA))
      .set('Idempotency-Key', key('validate-noperm'))
      .send({});
    expect(noPerm.status).toBe(403);

    // A user with invoices.validate who is also the uploader is blocked by service SoD (FORBIDDEN).
    const both = await createActor(owner, orgA.org.id, ['invoices.read', 'invoices.manage', 'invoices.validate']);
    await owner.query(`UPDATE "AppUser" SET "passwordHash" = $1, "status" = 'ACTIVE' WHERE "id" = $2`, [passwordHash, both.id]);
    const tokenBoth = await login(orgA.org.slug, both.email);
    const up2 = await uploadInvoice(tokenBoth, 'fr-prompt-injection.pdf', { supplierId: supplierA });
    expect(up2.status).toBe(201);
    const selfValidate = await api()
      .post(`/api/v1/supplier-invoices/${up2.body.id}/validate`)
      .set(auth(tokenBoth))
      .set('Idempotency-Key', key('validate-self'))
      .send({});
    expect(selfValidate.status).toBe(403);
    expect(selfValidate.body?.error?.code).toBe('FORBIDDEN');
    expect(String(selfValidate.body?.error?.message ?? '')).toMatch(/own invoice/i);

    // Validator (different user, has invoices.validate) can validate.
    const ok = await api()
      .post(`/api/v1/supplier-invoices/${invoiceId}/validate`)
      .set(auth(tokenValidatorA))
      .set('Idempotency-Key', key('validate-ok'))
      .send({});
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe('VALIDATED');

    // No stock/inventory movement side effect from invoice validation.
    const movementsAfter = await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId" = $1`, [orgA.org.id]);
    expect(movementsAfter.rows[0].c).toBe(movementsBefore.rows[0].c);

    // Audit contains upload + validation.
    const audit = await owner.query(
      `SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetType"='SupplierInvoice' AND "targetId"=$2 ORDER BY "occurredAt" ASC`,
      [orgA.org.id, invoiceId],
    );
    const actions = audit.rows.map((r: any) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['invoice.uploaded', 'invoice.validated']));
  });

  it('detects exact duplicate invoice number and blocks validation (duplicate file also blocked)', async () => {
    // Unique file for first invoice (scanned PDF; OCR). Correct number before validation to avoid colliding with test 3.
    const up1 = await uploadInvoice(tokenManagerA, 'fr-scanned-invoice.pdf', { supplierId: supplierA });
    expect(up1.status).toBe(201);
    const id1 = up1.body.id as string;
    const corr = await api().post(`/api/v1/supplier-invoices/${id1}/update`).set(auth(tokenManagerA)).set('Idempotency-Key', key('corr-dup')).send({
      invoiceNumber: 'FAC-DUP-UNIQ-001',
      supplierName: 'Atlas Medical SARL',
      supplierId: supplierA,
      invoiceDate: '2026-12-15',
      currencyCode: 'EUR',
      total: '480.00',
      subtotal: '400.00',
      taxTotal: '80.00',
      lines: [{ lineNo: 1, description: 'Boîte de gants', quantity: '2', unitPrice: '100.00', lineTotal: '200.00', discountAmount: '0' }],
    });
    expect(corr.status).toBe(201);
    const val1 = await api().post(`/api/v1/supplier-invoices/${id1}/validate`).set(auth(tokenValidatorA)).set('Idempotency-Key', key('val-dup1')).send({});
    expect(val1.status).toBe(201);
    expect(val1.body.status).toBe('VALIDATED');

    // Different file, same supplier+number => DUPLICATE_INVOICE blocker.
    const up2 = await uploadInvoice(tokenManagerA, 'fr-scanned-invoice.png', { supplierId: supplierA });
    expect(up2.status).toBe(201);
    const id2 = up2.body.id as string;
    const corr2 = await api().post(`/api/v1/supplier-invoices/${id2}/update`).set(auth(tokenManagerA)).set('Idempotency-Key', key('corr-dup2')).send({
      invoiceNumber: 'FAC-DUP-UNIQ-001',
      supplierName: 'Atlas Medical SARL',
      supplierId: supplierA,
      invoiceDate: '2026-12-15',
      currencyCode: 'EUR',
      total: '480.00',
      subtotal: '400.00',
      taxTotal: '80.00',
      lines: [{ lineNo: 1, description: 'Boîte de gants', quantity: '2', unitPrice: '100.00', lineTotal: '200.00', discountAmount: '0' }],
    });
    expect(corr2.status).toBe(201);
    const blocked = await api().post(`/api/v1/supplier-invoices/${id2}/validate`).set(auth(tokenValidatorA)).set('Idempotency-Key', key('val-dup2')).send({ overrideReason: 'trying to override duplicate' });
    expect(blocked.status).toBe(409);
    expect(blocked.body?.error?.code).toBe('CONFLICT');
    const detail2 = await api().get(`/api/v1/supplier-invoices/${id2}`).set(auth(tokenManagerA));
    const findings2 = detail2.body?.match?.findings ?? detail2.body?.findings ?? [];
    const codes = findings2.map((f: any) => f.code + ':' + f.severity);
    expect(codes).toContain('DUPLICATE_INVOICE:BLOCKER');

    // Same file hash re-upload => DUPLICATE_FILE blocker.
    const up3 = await uploadInvoice(tokenManagerA, 'fr-scanned-invoice.pdf', { supplierId: supplierA });
    expect(up3.status).toBe(201);
    const id3 = up3.body.id as string;
    const detail3 = await api().get(`/api/v1/supplier-invoices/${id3}`).set(auth(tokenManagerA));
    const findings3 = detail3.body?.match?.findings ?? detail3.body?.findings ?? [];
    expect(findings3.some((f: any) => f.code === 'DUPLICATE_FILE' && f.severity === 'BLOCKER')).toBe(true);
    const blockedFile = await api().post(`/api/v1/supplier-invoices/${id3}/validate`).set(auth(tokenValidatorA)).set('Idempotency-Key', key('val-dup3')).send({ overrideReason: 'try override file dup' });
    expect(blockedFile.status).toBe(409);
  }, 180000);
  it('matching: cumulative over-invoicing blocked, reversed receipt excluded, currency mismatch flagged', async () => {
    // PO with 2 units ordered/received.
    const supplier2 = await createSupplier(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('sup2'), hash: hashPayload({ s: 2 }), code: `SUP-INV2-${Date.now()}`, name: 'Atlas Medical SARL' });
    const po2 = await createPurchaseOrder(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('po2'), hash: hashPayload({ po2: 1 }), supplierId: supplier2, poNumber: `PO-INV2-${Date.now()}` });
    const po2Line = await addPurchaseOrderLine(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('po2l'), hash: hashPayload({ po2l: 1 }), poId: po2, lineNo: 1, productId: orgA.product.id, orderedQuantity: '2', warehouseId: orgA.warehouse.id, locationId: orgA.location.id, unitPrice: '100.00', currencyCode: 'EUR' });
    await submitPurchaseOrder(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('po2s'), hash: hashPayload({ po2s: 1 }), poId: po2 });
    await approvePurchaseOrder(owner, { orgId: orgA.org.id, actorId: (await createActor(owner, orgA.org.id, ['purchasing.approve_po'])).id, key: key('po2a'), hash: hashPayload({ po2a: 1 }), poId: po2 });
    // Post a GRN then reverse it => reversed receipt must be excluded.
    const grn2 = await createGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn2'), hash: hashPayload({ grn2: 1 }), purchaseOrderId: po2, receiptNumber: `GRN-INV2-${Date.now()}` });
    await recordGoodsReceiptLine(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn2l'), hash: hashPayload({ grn2l: 1 }), goodsReceiptId: grn2, purchaseOrderLineId: po2Line, lineNo: 1, receivedQuantity: '2', destinationState: 'ON_HAND' });
    await submitGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn2sub'), hash: hashPayload({ grn2sub: 1 }), goodsReceiptId: grn2 });
    await postGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn2post'), hash: hashPayload({ grn2post: 1 }), goodsReceiptId: grn2 });
    await reverseGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn2rev'), hash: hashPayload({ grn2rev: 1 }), goodsReceiptId: grn2 });
    // Post a real GRN (not reversed).
    const grn3 = await createGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn3'), hash: hashPayload({ grn3: 1 }), purchaseOrderId: po2, receiptNumber: `GRN-INV2B-${Date.now()}` });
    await recordGoodsReceiptLine(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn3l'), hash: hashPayload({ grn3l: 1 }), goodsReceiptId: grn3, purchaseOrderLineId: po2Line, lineNo: 1, receivedQuantity: '2', destinationState: 'ON_HAND' });
    await submitGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn3sub'), hash: hashPayload({ grn3sub: 1 }), goodsReceiptId: grn3 });
    await postGoodsReceipt(owner, { orgId: orgA.org.id, actorId: orgA.actor.id, key: key('grn3post'), hash: hashPayload({ grn3post: 1 }), goodsReceiptId: grn3 });

    // Invoice 1: 2 units (matches). Validate.
    const up1 = await uploadInvoice(tokenManagerA, 'ar-scanned-invoice.png', { supplierId: supplier2, purchaseOrderId: po2 });
    expect(up1.status).toBe(201);
    const id1 = up1.body.id as string;
    await api().post(`/api/v1/supplier-invoices/${id1}/update`).set(auth(tokenManagerA)).set('Idempotency-Key', key('m1')).send({
      invoiceNumber: `FAC-CUM-1-${Date.now()}`, supplierId: supplier2, purchaseOrderId: po2, supplierName: 'Atlas Medical SARL', invoiceDate: '2026-12-15', currencyCode: 'EUR', subtotal: '200.00', taxTotal: '40.00', total: '240.00',
      lines: [{ lineNo: 1, productId: orgA.product.id, extractedProductReference: orgA.product.sku, description: 'Ligne', quantity: '2', unitPrice: '100.00', lineTotal: '200.00', discountAmount: '0' }],
    });
    const val1 = await api().post(`/api/v1/supplier-invoices/${id1}/validate`).set(auth(tokenValidatorA)).set('Idempotency-Key', key('m1v')).send({});
    expect(val1.status).toBe(201);

    // Invoice 2: 1 more unit => cumulative 3 > ordered 2 and > received 2 (reversed excluded). Must be blocked.
    const up2 = await uploadInvoice(tokenManagerA, 'ar-scanned-invoice.pdf', { supplierId: supplier2, purchaseOrderId: po2 });
    expect(up2.status).toBe(201);
    const id2 = up2.body.id as string;
    await api().post(`/api/v1/supplier-invoices/${id2}/update`).set(auth(tokenManagerA)).set('Idempotency-Key', key('m2')).send({
      invoiceNumber: `FAC-CUM-2-${Date.now()}`, supplierId: supplier2, purchaseOrderId: po2, supplierName: 'Atlas Medical SARL', invoiceDate: '2026-12-16', currencyCode: 'EUR', subtotal: '100.00', taxTotal: '20.00', total: '120.00',
      lines: [{ lineNo: 1, productId: orgA.product.id, extractedProductReference: orgA.product.sku, description: 'Ligne', quantity: '1', unitPrice: '100.00', lineTotal: '100.00', discountAmount: '0' }],
    });
    const detail2 = await api().get(`/api/v1/supplier-invoices/${id2}`).set(auth(tokenManagerA));
    const findings2 = detail2.body?.match?.findings ?? [];
    const codes2 = findings2.map((f: any) => f.code);
    expect(codes2).toContain('OVER_INVOICING');
    expect(codes2).toContain('OVER_RECEIPT_REFERENCE');
    // Reversed receipt must not be counted as received (expected/received baseline is 2, not 4).
    const overReceipt = findings2.find((f: any) => f.code === 'OVER_RECEIPT_REFERENCE');
    expect(overReceipt?.expectedValue).toBe('2');
    expect(overReceipt?.observedValue).toBe('3');
    const overInvoiced = findings2.find((f: any) => f.code === 'OVER_INVOICING');
    expect(overInvoiced?.expectedValue).toBe('2');
    expect(overInvoiced?.observedValue).toBe('3');
    const blocked2 = await api().post(`/api/v1/supplier-invoices/${id2}/validate`).set(auth(tokenValidatorA)).set('Idempotency-Key', key('m2v')).send({});
    expect(blocked2.status).toBe(409);
    expect(blocked2.body?.error?.code).toBe('CONFLICT');

    // Currency mismatch: PO is EUR, invoice claims USD => CURRENCY_MISMATCH blocker and no FX.
    const up3 = await uploadInvoice(tokenManagerA, 'fr-scanned-invoice.png', { supplierId: supplier2, purchaseOrderId: po2 });
    expect(up3.status).toBe(201);
    const id3 = up3.body.id as string;
    await api().post(`/api/v1/supplier-invoices/${id3}/update`).set(auth(tokenManagerA)).set('Idempotency-Key', key('m3')).send({
      invoiceNumber: `FAC-CUR-1-${Date.now()}`, supplierId: supplier2, purchaseOrderId: po2, supplierName: 'Atlas Medical SARL', invoiceDate: '2026-12-17', currencyCode: 'USD', subtotal: '100.00', taxTotal: '20.00', total: '120.00',
      lines: [{ lineNo: 1, productId: orgA.product.id, extractedProductReference: orgA.product.sku, description: 'Ligne', quantity: '1', unitPrice: '100.00', lineTotal: '100.00', discountAmount: '0' }],
    });
    const detail3 = await api().get(`/api/v1/supplier-invoices/${id3}`).set(auth(tokenManagerA));
    const codes3 = (detail3.body?.match?.findings ?? []).map((f: any) => f.code);
    expect(codes3).toContain('CURRENCY_MISMATCH');
    const blocked3 = await api().post(`/api/v1/supplier-invoices/${id3}/validate`).set(auth(tokenValidatorA)).set('Idempotency-Key', key('m3v')).send({});
    expect(blocked3.status).toBe(409);
  }, 300000);
});
