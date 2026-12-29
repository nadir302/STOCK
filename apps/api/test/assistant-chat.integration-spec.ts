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
import { createOwnerPool, createProduct, createRuntimePool, createUser } from './helpers/db.js';
import { DB5_PERMISSIONS, createActor, setupInventoryOrg, type InventoryOrgFixture } from './helpers/inventory.js';

describe('Assistant chat endpoint (integration, deterministic mock Ollama)', () => {
  let owner: Pool;
  let runtime: Pool;
  let app: INestApplication;
  let mockServer: http.Server;
  let mockBase = '';
  let mockMode: 'ok' | 'timeout' | 'empty' | 'invalid' | 'http500' | 'missing_model' = 'ok';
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
  let noPerm: { id: string; email: string };
  let tokenA = '';
  let tokenB = '';
  let tokenNoPerm = '';

  beforeAll(async () => {
    // deterministic mock Ollama server
    mockServer = http.createServer(async (req, res) => {
      const url = req.url || '';
      if (req.method === 'GET' && url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:1.5b' }] }));
        return;
      }
      if (req.method === 'POST' && url === '/api/generate') {
        if (mockMode === 'timeout') {
          // never respond
          return;
        }
        if (mockMode === 'http500') { res.writeHead(500); res.end('err'); return; }
        if (mockMode === 'missing_model') { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'model not found' })); return; }
        let body = '';
        for await (const chunk of req) body += String(chunk);
        const parsed = JSON.parse(body || '{}');
        if (mockMode === 'empty') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ response: '' }));
          return;
        }
        if (mockMode === 'invalid') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{not-json');
          return;
        }
        // ok: echo a safe summary that references question intent
        const q = String(parsed.prompt || '').slice(0, 120);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ response: `Résumé sécurisé basé sur les outils. (${q.includes('stock') ? 'stock' : 'ok'})` }));
        return;
      }
      res.writeHead(404); res.end('not found');
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address() as any;
    mockBase = `http://127.0.0.1:${addr.port}`;
    process.env.OLLAMA_BASE_URL = mockBase;
    process.env.OLLAMA_MODEL = 'qwen2.5:1.5b';
    process.env.OLLAMA_TIMEOUT_MS = '1500';

    owner = createOwnerPool();
    runtime = createRuntimePool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    fxA = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read', 'products.read'] });
    fxB = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read', 'products.read'] });
    noPerm = await createUser(owner, { organizationId: fxA.org.id, displayName: 'NoPerm' });
    // minimal product for A only (tenant isolation check)
    await createProduct(owner, { organizationId: fxA.org.id, baseUnitId: fxA.unit.id, sku: 'SKU-A-CHAT', name: 'Produit A' });
    for (const id of [fxA.actor.id, fxB.actor.id, noPerm.id]) {
      await owner.query(`UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id"=$2`, [await hashPassword(password), id]);
    }
    tokenA = await login(fxA.org.slug, fxA.actor.email);
    tokenB = await login(fxB.org.slug, fxB.actor.email);
    tokenNoPerm = await login(fxA.org.slug, noPerm.email);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    await runtime?.end();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
  });

  it('requires auth and permission for status/chat', async () => {
    expect((await api().get('/api/v1/assistant/status')).status).toBe(401);
    expect((await api().post('/api/v1/assistant/chat').send({ message: 'stock risk' })).status).toBe(401);
    expect((await api().get('/api/v1/assistant/status').set(auth(tokenNoPerm))).status).toBe(403);
    expect((await api().post('/api/v1/assistant/chat').set(auth(tokenNoPerm)).send({ message: 'stock risk' })).status).toBe(403);
  });

  it('status reports available when mock Ollama is up and exposes limits/tools', async () => {
    mockMode = 'ok';
    const res = await api().get('/api/v1/assistant/status').set(auth(tokenA));
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(true);
    expect(res.body.configuredModel).toBe('qwen2.5:1.5b');
    expect(Array.isArray(res.body.allowedTools)).toBe(true);
    expect(res.body.allowedTools).toContain('product_lookup');
    expect(res.body.limits.maxToolsPerRequest).toBe(3);
  });

  it('chat uses real Nest endpoint + tool execution and returns grounded answer (tenant scoped)', async () => {
    mockMode = 'ok';
    const res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'Find product SKU-A-CHAT' });
    expect(res.status).toBe(201);
    expect(['OK', 'DEGRADED']).toContain(res.body.status);
    expect(res.body.toolCalls.some((t: any) => t.name === 'product_lookup' && t.ok === true)).toBe(true);
    expect(String(res.body.answer).length).toBeGreaterThan(0);
    // tenant isolation: org B cannot see org A product
    const resB = await api().post('/api/v1/assistant/chat').set(auth(tokenB)).send({ message: 'Find product SKU-A-CHAT' });
    expect(resB.status).toBe(201);
    const productToolB = (resB.body.toolCalls || []).find((t: any) => t.name === 'product_lookup');
    expect(productToolB?.ok).toBe(true);
    // answer/results should not leak SKU-A-CHAT; verify by asking status via tool result count 0 through no-tool or by checking answer absence
    expect(String(resB.body.answer)).not.toContain('SKU-A-CHAT');
  });

  it('returns degraded safe fallback when Ollama unavailable/invalid/empty/timeout/missing model', async () => {
    mockMode = 'http500';
    let res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'stock risk summary' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('DEGRADED');
    expect(res.body.llm.used).toBe(false);

    mockMode = 'empty';
    res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'stock risk summary' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('DEGRADED');

    mockMode = 'invalid';
    res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'stock risk summary' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('DEGRADED');

    mockMode = 'missing_model';
    res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'stock risk summary' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('DEGRADED');

    mockMode = 'timeout';
    res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: 'stock risk summary' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('DEGRADED');
    expect(['TIMEOUT', 'UNAVAILABLE']).toContain(res.body.llm.reason);
  });

  it('validates input bounds', async () => {
    mockMode = 'ok';
    const tooLong = 'a'.repeat(2001);
    const res = await api().post('/api/v1/assistant/chat').set(auth(tokenA)).send({ message: tooLong });
    expect(res.status).toBe(400);
  });
});
