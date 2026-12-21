/**
 * Phase 1C: API idempotency contract verification.
 * Covers replay, payload mismatch, actor mismatch, body key rejection and header rules.
 */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createUser } from './helpers/db.js';
import type { Pool } from 'pg';

describe('Phase 1C API idempotency contract', () => {
  let owner: Pool; let app: INestApplication;
  let tokenA = ''; let tokenB = '';
  const password = 'TestPassword123!';
  let orgId = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner); orgId = org.id;
    const role = await createRole(owner, org.id);
    for (const p of ['products.read', 'products.manage', 'purchasing.read', 'purchasing.manage_supplier', 'sales.read', 'sales.manage_customer']) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    }
    const userA = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    const userB = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, userA.id, role.id);
    await assignRole(owner, org.id, userB.id, role.id);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    const login = async (u: { id: string }) => {
      const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [u.id])).rows[0].email as string;
      return (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken as string;
    };
    tokenA = await login(userA);
    tokenB = await login(userB);
  });

  afterAll(async () => { await app?.close(); await owner?.end(); });

  const post = (path: string, body: Record<string, unknown>, token: string, key?: string) => {
    const req = request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${token}`);
    if (key !== undefined) req.set('Idempotency-Key', key);
    return req.send(body);
  };

  it('replays same key+payload and conflicts on payload or actor mismatch (catalog + customer routes)', async () => {
    const unitBody = { code: 'IDEM-U', name: 'Idem Unit' };
    const key = randomUUID();
    const first = await post('/api/v1/units', unitBody, tokenA, key).expect(201);
    const replay = await post('/api/v1/units', unitBody, tokenA, key).expect(201);
    expect(replay.body.id).toBe(first.body.id);
    const count = (await owner.query(`SELECT count(*)::int AS n FROM "UnitOfMeasure" WHERE id=$1`, [first.body.id])).rows[0].n;
    expect(count).toBe(1);

    const mismatch = await post('/api/v1/units', { code: 'IDEM-U', name: 'Other Name' }, tokenA, key).expect(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const actorMismatch = await post('/api/v1/units', unitBody, tokenB, key).expect(409);
    expect(actorMismatch.body.error.code).toBe('IDEMPOTENCY_ACTOR_MISMATCH');
    expect((await owner.query(`SELECT count(*)::int AS n FROM "UnitOfMeasure" WHERE "organizationId"=$1 AND code=$2`, [orgId, 'IDEM-U'])).rows[0].n).toBe(1);

    // Operation namespace is independent per endpoint: the same key on another operation is a fresh claim.
    const customerBody = { code: 'IDEM-C', name: 'Idem Customer' };
    const customer = await post('/api/v1/customers', customerBody, tokenA, key).expect(201);
    expect(customer.body.id).toBeTruthy();
    const customerReplay = await post('/api/v1/customers', customerBody, tokenA, key).expect(201);
    expect(customerReplay.body.id).toBe(customer.body.id);
  });

  it('requires a valid Idempotency-Key and rejects client-supplied idempotency fields in the body', async () => {
    const missing = await post('/api/v1/units', { code: 'IDEM-M', name: 'Missing Key' }, tokenA).expect(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const invalid = await post('/api/v1/units', { code: 'IDEM-M', name: 'Invalid Key' }, tokenA, 'bad key!').expect(400);
    expect(invalid.body.error.code).toBe('IDEMPOTENCY_KEY_INVALID');

    const bodyKey = await post('/api/v1/units', { code: 'IDEM-B', name: 'Body Key', idempotencyKey: randomUUID() }, tokenA, randomUUID()).expect(400);
    expect(bodyKey.body.error.code).toBe('VALIDATION_FAILED');

    const bodyHash = await post('/api/v1/suppliers', { code: 'IDEM-S', name: 'Body Hash', payloadHash: 'x' }, tokenA, randomUUID()).expect(400);
    expect(bodyHash.body.error.code).toBe('VALIDATION_FAILED');

    // Login/logout are exempt from the domain Idempotency-Key requirement.
    await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: 'x', email: 'x', password: 'y' }).expect(401);
  });

  it('failed/validation-rejected writes do not burn the idempotency key', async () => {
    const key = randomUUID();
    // Validation failure at DTO layer (no claim should be persisted).
    await post('/api/v1/units', { name: 'No Code' }, tokenA, key).expect(400);
    // Same key now succeeds with a valid payload.
    const ok = await post('/api/v1/units', { code: 'IDEM-RECOVER', name: 'Recovered' }, tokenA, key).expect(201);
    expect(ok.body.id).toBeTruthy();
  });
});
