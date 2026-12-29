// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import http from 'node:http';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPassword } from '../src/access/password.js';
import { createOwnerPool, createRuntimePool, createUser } from './helpers/db.js';
import { DB5_PERMISSIONS, setupInventoryOrg, type InventoryOrgFixture } from './helpers/inventory.js';

function emb(text: string): number[] {
  // deterministic tiny embedding based on keyword buckets (length 8)
  const t = text.toLowerCase();
  const keys = ['fac-2026-0042', 'atlas', '480', 'gloves', 'invoice', 'validated', 'total', 'eur'];
  return keys.map((k) => (t.includes(k) ? 1 : 0));
}

describe('Invoice RAG V1 (integration, mock Ollama embeddings/chat)', () => {
  let owner: Pool;
  let runtime: Pool;
  let app: INestApplication;
  let mockServer: http.Server;
  let mockBase = '';
  const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  let fxA: InventoryOrgFixture;
  let fxB: InventoryOrgFixture;
  let noInvoiceRead: { id: string; email: string };
  let tokenA = '';
  let tokenB = '';
  let tokenNoInv = '';
  let validatedInvoiceA = '';
  let draftInvoiceA = '';
  let validatedInvoiceB = '';

  beforeAll(async () => {
    mockServer = http.createServer(async (req, res) => {
      const url = req.url || '';
      if (req.method === 'GET' && url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'all-minilm:latest' }, { name: 'qwen2.5:1.5b' }] }));
        return;
      }
      if (req.method === 'POST' && url === '/api/embeddings') {
        let body = ''; for await (const chunk of req) body += String(chunk);
        const parsed = JSON.parse(body || '{}');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ embedding: emb(String(parsed.prompt || '')) }));
        return;
      }
      if (req.method === 'POST' && url === '/api/generate') {
        let body = ''; for await (const chunk of req) body += String(chunk);
        const parsed = JSON.parse(body || '{}');
        const prompt = String(parsed.prompt || '');
        const answer = prompt.includes('No validated invoice evidence was found') || prompt.includes('evidenceCount') && prompt.includes('"noEvidence":true')
          ? 'No validated invoice evidence found.'
          : 'Réponse basée sur preuves validées: facture FAC-2026-0042 (Atlas) total 480.00 EUR.';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ response: answer }));
        return;
      }
      res.writeHead(404); res.end('not found');
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address() as any;
    mockBase = `http://127.0.0.1:${addr.port}`;
    process.env.OLLAMA_BASE_URL = mockBase;
    process.env.OLLAMA_MODEL = 'qwen2.5:1.5b';
    process.env.OLLAMA_EMBED_MODEL = 'all-minilm:latest';
    process.env.OLLAMA_TIMEOUT_MS = '1500';
    process.env.OLLAMA_EMBED_TIMEOUT_MS = '1500';

    owner = createOwnerPool();
    runtime = createRuntimePool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    fxA = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read', 'products.read', 'invoices.read', 'invoices.manage', 'invoices.validate'] });
    fxB = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read', 'products.read', 'invoices.read', 'invoices.manage', 'invoices.validate'] });
    noInvoiceRead = await createUser(owner, { organizationId: fxA.org.id, displayName: 'NoInvoiceRead' });
    // give reports.read but NOT invoices.read
    const roleRes = await owner.query(`INSERT INTO "Role" ("organizationId", code, name, "isSystemRole") VALUES ($1,'RAG_NOPERM','RAG no inv',false) RETURNING id`, [fxA.org.id]);
    const roleId = roleRes.rows[0].id;
    await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,'reports.read') ON CONFLICT DO NOTHING`, [fxA.org.id, roleId]);
    await owner.query(`INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [fxA.org.id, noInvoiceRead.id, roleId]);

    for (const id of [fxA.actor.id, fxB.actor.id, noInvoiceRead.id]) {
      await owner.query(`UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id"=$2`, [await hashPassword(password), id]);
    }
    tokenA = await login(fxA.org.slug, fxA.actor.email);
    tokenB = await login(fxB.org.slug, fxB.actor.email);
    tokenNoInv = await login(fxA.org.slug, noInvoiceRead.email);

    // Create VALIDATED invoice in org A
    const invA = await owner.query(`
      INSERT INTO "SupplierInvoice" ("organizationId","supplierNameRaw","supplierNameNormalized","invoiceNumber","normalizedInvoiceNumber","invoiceDate","dueDate","currencyCode","poReference","subtotal","taxTotal","total","status","extractionStatus","matchingStatus","fileStorageKey","originalFilename","fileSha256","mimeType","fileSizeBytes","uploadedByUserId","validatedByUserId","validatedAt")
      VALUES ($1,'Atlas Medical','ATLAS MEDICAL','FAC-2026-0042','FAC20260042','2026-12-15','2027-01-14','EUR','PO-2026-001',400,80,480,'VALIDATED','SUCCEEDED','MATCHED','${fxA.org.id}/fake-a.pdf','a.pdf',repeat('a',64),'application/pdf',1234,$2,$2,now())
      RETURNING id`, [fxA.org.id, fxA.actor.id]);
    validatedInvoiceA = invA.rows[0].id;
    await owner.query(`INSERT INTO "SupplierInvoiceLine" ("organizationId","invoiceId","lineNo","description","quantity","unitPrice","discountAmount","lineTotal") VALUES ($1,$2,1,'Medical gloves box',2,100,0,200),($1,$2,2,'Surgical mask',4,50,0,200)`, [fxA.org.id, validatedInvoiceA]);
    await owner.query(`INSERT INTO "InvoiceExtraction" ("organizationId","invoiceId","attemptNo","status","extractorVersion","ocrEngine","extractedData","fieldEvidence","warnings","rawText","completedAt") VALUES ($1,$2,1,'SUCCEEDED','test-v1','tesseract','{"supplierName":"Atlas Medical","invoiceNumber":"FAC-2026-0042","total":"480.00","currencyCode":"EUR"}','{}','[]','Supplier Atlas Medical Invoice FAC-2026-0042 Total 480.00 EUR Gloves',now())`, [fxA.org.id, validatedInvoiceA]);

    // Draft invoice in org A (must NOT be indexed)
    const invDraft = await owner.query(`
      INSERT INTO "SupplierInvoice" ("organizationId","supplierNameRaw","invoiceNumber","normalizedInvoiceNumber","status","extractionStatus","matchingStatus","fileStorageKey","originalFilename","fileSha256","mimeType","fileSizeBytes","uploadedByUserId")
      VALUES ($1,'Draft Supplier','FAC-DRAFT-001','FACDRAFT001','NEEDS_REVIEW','SUCCEEDED','NOT_RUN','${fxA.org.id}/fake-d.pdf','d.pdf',repeat('d',64),'application/pdf',100,$2)
      RETURNING id`, [fxA.org.id, fxA.actor.id]);
    draftInvoiceA = invDraft.rows[0].id;
    await owner.query(`INSERT INTO "InvoiceExtraction" ("organizationId","invoiceId","attemptNo","status","extractorVersion","rawText","extractedData","fieldEvidence","warnings","completedAt") VALUES ($1,$2,1,'SUCCEEDED','test-v1','Draft invoice secret should not be indexed','{"invoiceNumber":"FAC-DRAFT-001"}','{}','[]',now())`, [fxA.org.id, draftInvoiceA]);

    // Validated invoice in org B
    const invB = await owner.query(`
      INSERT INTO "SupplierInvoice" ("organizationId","supplierNameRaw","supplierNameNormalized","invoiceNumber","normalizedInvoiceNumber","invoiceDate","currencyCode","total","status","extractionStatus","matchingStatus","fileStorageKey","originalFilename","fileSha256","mimeType","fileSizeBytes","uploadedByUserId","validatedByUserId","validatedAt")
      VALUES ($1,'Beta Supplier','BETA SUPPLIER','FAC-B-9999','FACB9999','2026-12-10','EUR',999,'VALIDATED','SUCCEEDED','MATCHED','${fxB.org.id}/fake-b.pdf','b.pdf',repeat('b',64),'application/pdf',1234,$2,$2,now())
      RETURNING id`, [fxB.org.id, fxB.actor.id]);
    validatedInvoiceB = invB.rows[0].id;
    await owner.query(`INSERT INTO "InvoiceExtraction" ("organizationId","invoiceId","attemptNo","status","extractorVersion","rawText","extractedData","fieldEvidence","warnings","completedAt") VALUES ($1,$2,1,'SUCCEEDED','test-v1','Beta Supplier FAC-B-9999 total 999 EUR secret-beta','{"invoiceNumber":"FAC-B-9999","total":"999.00"}','{}','[]',now())`, [fxB.org.id, validatedInvoiceB]);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    await runtime?.end();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
  });

  it('rejects RAG status/reindex without auth and enforces permissions', async () => {
    expect((await api().get('/api/v1/assistant/rag/status')).status).toBe(401);
    expect((await api().post('/api/v1/assistant/rag/reindex').send({})).status).toBe(401);
    expect((await api().get('/api/v1/assistant/rag/status').set(auth(tokenNoInv))).status).toBe(403);
    // reports.read only user cannot reindex (needs invoices.manage)
    expect((await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenNoInv)).send({})).status).toBe(403);
  });

  it('indexes only VALIDATED invoices and returns citations for invoice question', async () => {
    const reindex = await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenA)).send({});
    expect(reindex.status).toBe(201);
    expect(reindex.body.indexed).toBeGreaterThanOrEqual(1);

    // draft must not be indexed
    const draftRes = await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenA)).send({ invoiceId: draftInvoiceA });
    expect(draftRes.status).toBe(201);
    expect(draftRes.body.status).toBe('SKIPPED_INELIGIBLE');

    const chat = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'Quel est le total de la facture FAC-2026-0042 Atlas ?' });
    expect(chat.status).toBe(201);
    expect(Array.isArray(chat.body.citations)).toBe(true);
    expect(chat.body.citations.length).toBeGreaterThan(0);
    expect(chat.body.citations.some((c: any) => c.invoiceId === validatedInvoiceA)).toBe(true);
    expect(chat.body.citations.every((c: any) => c.invoiceId !== draftInvoiceA)).toBe(true);
    expect(JSON.stringify(chat.body)).not.toContain('FAC-DRAFT-001');
  });

  it('enforces tenant isolation (org B cannot retrieve org A evidence)', async () => {
    await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenB)).send({});
    const chatB = await api().post('/api/v1/assistant/chat').set(auth(tokenB)).send({ message: 'Donne le total de la facture FAC-2026-0042 Atlas' });
    expect(chatB.status).toBe(201);
    const citations = chatB.body.citations || [];
    expect(citations.every((c: any) => c.invoiceId !== validatedInvoiceA)).toBe(true);
    expect(JSON.stringify(chatB.body)).not.toContain('Atlas Medical');
    expect(JSON.stringify(chatB.body)).not.toContain(validatedInvoiceA);
  });

  it('does not expose unvalidated draft content through RAG status/index', async () => {
    // ensure no rag document exists for draft
    const { rows } = await owner.query(`SELECT id FROM "InvoiceRagDocument" WHERE "invoiceId"=$1`, [draftInvoiceA]);
    expect(rows.length).toBe(0);
  });

  it('excludes stale indexed content after validated invoice changes until reindex, then returns fresh content', async () => {
    const inv = await owner.query(`
      INSERT INTO "SupplierInvoice" ("organizationId","supplierNameRaw","supplierNameNormalized","invoiceNumber","normalizedInvoiceNumber","invoiceDate","currencyCode","total","status","extractionStatus","matchingStatus","fileStorageKey","originalFilename","fileSha256","mimeType","fileSizeBytes","uploadedByUserId","validatedByUserId","validatedAt")
      VALUES ($1,'Stale Supplier','STALE SUPPLIER','FAC-STALE-001','FACSTALE001','2026-12-01','EUR',111,'VALIDATED','SUCCEEDED','MATCHED',$3,'stale.pdf',repeat('e',64),'application/pdf',100,$2,$2,now()) RETURNING id`, [fxA.org.id, fxA.actor.id, fxA.org.id + '/fake-stale.pdf']);
    const staleInvoiceId = inv.rows[0].id;
    await owner.query(`INSERT INTO "InvoiceExtraction" ("organizationId","invoiceId","attemptNo","status","extractorVersion","rawText","extractedData","fieldEvidence","warnings","completedAt") VALUES ($1,$2,1,'SUCCEEDED','test-v1','Stale Supplier invoice FAC-STALE-001 total 111 EUR','{"invoiceNumber":"FAC-STALE-001","total":"111.00"}','{}','[]',now())`, [fxA.org.id, staleInvoiceId]);

    await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenA)).send({ invoiceId: staleInvoiceId });
    const before = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'Quel est le total facture FAC-STALE-001 ?' });
    expect(before.status).toBe(201);
    expect((before.body.citations || []).some((c: any) => c.invoiceId === staleInvoiceId)).toBe(true);

    // mutate validated invoice content (same status VALIDATED) without reindex
    await owner.query(`UPDATE "SupplierInvoice" SET total=777.00, "updatedAt"=now() WHERE id=$1`, [staleInvoiceId]);

    const stale = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'Quel est le total facture FAC-STALE-001 ?' });
    expect(stale.status).toBe(201);
    const staleCitations = stale.body.citations || [];
    expect(staleCitations.some((c: any) => c.invoiceId === staleInvoiceId)).toBe(false);

    const re = await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenA)).send({ invoiceId: staleInvoiceId });
    expect(re.status).toBe(201);
    expect(re.body.status).toBe('INDEXED');
    const fresh = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'Quel est le total facture FAC-STALE-001 ?' });
    expect(fresh.status).toBe(201);
    expect((fresh.body.citations || []).some((c: any) => c.invoiceId === staleInvoiceId)).toBe(true);
  });

  it('makes invoice non-retrievable after status becomes ineligible and after deletion', async () => {
    const inv = await owner.query(`
      INSERT INTO "SupplierInvoice" ("organizationId","supplierNameRaw","supplierNameNormalized","invoiceNumber","normalizedInvoiceNumber","invoiceDate","currencyCode","total","status","extractionStatus","matchingStatus","fileStorageKey","originalFilename","fileSha256","mimeType","fileSizeBytes","uploadedByUserId","validatedByUserId","validatedAt")
      VALUES ($1,'Lifecycle Supplier','LIFECYCLE SUPPLIER','FAC-LIFE-001','FACLIFE001','2026-12-02','EUR',222,'VALIDATED','SUCCEEDED','MATCHED',$3,'life.pdf',repeat('f',64),'application/pdf',100,$2,$2,now()) RETURNING id`, [fxA.org.id, fxA.actor.id, fxA.org.id + '/fake-life.pdf']);
    const invId = inv.rows[0].id;
    await owner.query(`INSERT INTO "InvoiceExtraction" ("organizationId","invoiceId","attemptNo","status","extractorVersion","rawText","extractedData","fieldEvidence","warnings","completedAt") VALUES ($1,$2,1,'SUCCEEDED','test-v1','Lifecycle Supplier FAC-LIFE-001 total 222 EUR','{"invoiceNumber":"FAC-LIFE-001","total":"222.00"}','{}','[]',now())`, [fxA.org.id, invId]);

    await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenA)).send({ invoiceId: invId });
    await owner.query(`UPDATE "SupplierInvoice" SET status='REJECTED', "updatedAt"=now() WHERE id=$1`, [invId]);
    const afterReject = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'facture FAC-LIFE-001 total' });
    expect(afterReject.status).toBe(201);
    expect((afterReject.body.citations || []).some((c: any) => c.invoiceId === invId)).toBe(false);

    await owner.query(`UPDATE "SupplierInvoice" SET status='VALIDATED', "updatedAt"=now() WHERE id=$1`, [invId]);
    await api().post('/api/v1/assistant/rag/reindex').set(auth(tokenA)).send({ invoiceId: invId });
    await owner.query(`DELETE FROM "SupplierInvoice" WHERE id=$1`, [invId]);
    const { rows: docRows } = await owner.query(`SELECT id FROM "InvoiceRagDocument" WHERE "invoiceId"=$1`, [invId]);
    const { rows: chunkRows } = await owner.query(`SELECT id FROM "InvoiceRagChunk" WHERE "invoiceId"=$1`, [invId]);
    expect(docRows.length).toBe(0);
    expect(chunkRows.length).toBe(0);
    const afterDelete = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'facture FAC-LIFE-001 total' });
    expect(afterDelete.status).toBe(201);
    expect((afterDelete.body.citations || []).some((c: any) => c.invoiceId === invId)).toBe(false);
  });
});
