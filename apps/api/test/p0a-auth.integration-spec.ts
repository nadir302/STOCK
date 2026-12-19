// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac, randomUUID } from 'node:crypto';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createRole,
  createUser,
} from './helpers/db.js';
import type { Pool } from 'pg';

function signToken(payload: Record<string, unknown>, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function basePayload(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: randomUUID(),
    orgId: randomUUID(),
    email: 'user@example.test',
    iat: now,
    exp: now + 3600,
    aud: process.env.AUTH_TOKEN_AUDIENCE ?? 'stockflow-api',
    iss: process.env.AUTH_TOKEN_ISSUER ?? 'stockflow-auth',
    jti: randomUUID(),
    ...overrides,
  };
}

describe('P0-A auth hardening (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  let prisma: PrismaService;
  const password = 'TestPassword123!';
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let userA: { id: string; email: string };
  let userB: { id: string; email: string };

  function login(email: string, slug = orgA.slug) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ organizationSlug: slug, email, password });
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    orgA = await createOrganization(owner);
    orgB = await createOrganization(owner);
    const role = await createRole(owner, orgA.id);
    const perm = await owner.query(`SELECT code FROM "Permission" ORDER BY code LIMIT 1`);
    if (perm.rows[0]?.code) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [orgA.id, role.id, perm.rows[0].code]);
    }
    userA = await createUser(owner, { organizationId: orgA.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    userB = await createUser(owner, { organizationId: orgB.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgA.id, userA.id, role.id);

    process.env.AUTH_LOGIN_THROTTLE_LIMIT = '100';
    process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = '60';
    process.env.AUTH_TRUST_PROXY = 'false';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    (app as any).set('trust proxy', false);
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('valid token -> protected endpoint returns 200', async () => {
    const res = await login(userA.email);
    expect(res.status).toBe(201);
    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.user.userId).toBe(userA.id);
    expect(me.body.user.organizationId).toBe(orgA.id);
  });

  it('wrong audience -> 401', async () => {
    const token = signToken(basePayload({ sub: userA.id, orgId: orgA.id, email: userA.email, aud: 'wrong-aud' }), process.env.AUTH_TOKEN_SECRET!);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('wrong issuer -> 401', async () => {
    const token = signToken(basePayload({ sub: userA.id, orgId: orgA.id, email: userA.email, iss: 'wrong-iss' }), process.env.AUTH_TOKEN_SECRET!);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('expired token -> 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signToken(basePayload({ sub: userA.id, orgId: orgA.id, email: userA.email, iat: now - 7200, exp: now - 10 }), process.env.AUTH_TOKEN_SECRET!);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('revoked jti -> 401', async () => {
    const res = await login(userA.email);
    expect(res.status).toBe(201);
    const token = res.body.accessToken as string;
    const me1 = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me1.status).toBe(200);
    const out = await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${token}`);
    expect(out.status).toBe(204);
    const me2 = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me2.status).toBe(401);
  });

  it('invalid signature -> 401', async () => {
    const res = await login(userA.email);
    expect(res.status).toBe(201);
    const token = res.body.accessToken as string;
    const [encoded] = token.split('.');
    const bad = `${encoded}.invalidsignature`;
    const me = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${bad}`);
    expect(me.status).toBe(401);
  });

  it('logout returns 204 and same token is rejected after logout', async () => {
    const res = await login(userA.email);
    expect(res.status).toBe(201);
    const token = res.body.accessToken as string;
    const out = await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${token}`);
    expect(out.status).toBe(204);
    const me = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(401);
  });

  it('second logout with an already revoked token returns 401 (token rejected), not 500', async () => {
    const res = await login(userA.email);
    expect(res.status).toBe(201);
    const token = res.body.accessToken as string;
    const out1 = await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${token}`);
    expect(out1.status).toBe(204);
    const out2 = await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${token}`);
    expect(out2.status).toBe(401);
  });

  it('rejects token with different user sub (valid signature)', async () => {
    const token = signToken(basePayload({ sub: userB.id, orgId: orgA.id, email: userB.email }), process.env.AUTH_TOKEN_SECRET!);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects token with different orgId (valid signature)', async () => {
    const token = signToken(basePayload({ sub: userA.id, orgId: orgB.id, email: userA.email }), process.env.AUTH_TOKEN_SECRET!);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects token where user does not belong to claimed org (valid signature)', async () => {
    const token = signToken(basePayload({ sub: userB.id, orgId: orgA.id, email: userB.email }), process.env.AUTH_TOKEN_SECRET!);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects payload modified without valid HMAC signature', async () => {
    const res = await login(userA.email);
    expect(res.status).toBe(201);
    const token = res.body.accessToken as string;
    const [, sig] = token.split('.');
    const now = Math.floor(Date.now() / 1000);
    const tampered = Buffer.from(JSON.stringify(basePayload({ sub: userB.id, orgId: orgB.id, email: userB.email, iat: now, exp: now + 3600 })), 'utf8').toString('base64url');
    const me = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${tampered}.${sig}`);
    expect(me.status).toBe(401);
  });
});

describe('P0-A login throttling (integration)', () => {
  let owner: Pool;
  const password = 'TestPassword123!';
  let org: { id: string; slug: string };
  let user: { id: string; email: string };
  let otherUser: { id: string; email: string };

  beforeAll(async () => {
    owner = createOwnerPool();
    org = await createOrganization(owner);
    const role = await createRole(owner, org.id);
    const perm = await owner.query(`SELECT code FROM "Permission" ORDER BY code LIMIT 1`);
    if (perm.rows[0]?.code) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org.id, role.id, perm.rows[0].code]);
    }
    user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    otherUser = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    await assignRole(owner, org.id, otherUser.id, role.id);
  });

  afterAll(async () => {
    await owner?.end();
  });

  async function makeApp(limit = '5', windowSeconds = '60', trustProxy = false) {
    process.env.AUTH_LOGIN_THROTTLE_LIMIT = limit;
    process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = windowSeconds;
    process.env.AUTH_TRUST_PROXY = trustProxy ? 'true' : 'false';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    (app as any).set('trust proxy', trustProxy);
    app.setGlobalPrefix('api/v1');
    await app.init();
    return app;
  }

  it('F-01: IP quota exceeded while identity quota is not exceeded -> 429', async () => {
    const app = await makeApp('5', '60', true);
    try {
      // Exhaust IP bucket with different identities (identity buckets stay at 1 each).
      for (let i = 0; i < 5; i++) {
        const res = await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', '203.0.113.10')
          .send({ organizationSlug: org.slug, email: `ip-exhaust-${i}@example.test`, password: 'wrong-password' });
        expect([401, 429]).toContain(res.status);
      }
      // Same IP, fresh identity (identity bucket below quota) must still be blocked by IP bucket.
      const blocked = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ organizationSlug: org.slug, email: otherUser.email, password });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('F-01: identity quota exceeded while IP quota is not exceeded -> 429', async () => {
    const app = await makeApp('5', '60', true);
    try {
      // Exhaust identity bucket from different IPs (IP buckets stay at 1 each).
      for (let i = 0; i < 5; i++) {
        const res = await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', `203.0.113.${20 + i}`)
          .send({ organizationSlug: org.slug, email: user.email, password: 'wrong-password' });
        expect([401, 429]).toContain(res.status);
      }
      // Same identity, fresh IP (IP bucket below quota) must still be blocked by identity bucket.
      const blocked = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.200')
        .send({ organizationSlug: org.slug, email: user.email, password });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('both quotas below limit -> login request allowed', async () => {
    const app = await makeApp('5', '60', false);
    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ organizationSlug: org.slug, email: otherUser.email, password });
      expect(res.status).toBe(201);
      expect(res.body.accessToken).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  it('same IP with different identities cannot bypass an exhausted IP bucket', async () => {
    const app = await makeApp('5', '60', true);
    try {
      for (let i = 0; i < 5; i++) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', '203.0.113.10')
          .send({ organizationSlug: org.slug, email: `bypass-ip-${i}@example.test`, password: 'wrong-password' });
      }
      const blocked = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ organizationSlug: org.slug, email: 'fresh-identity@example.test', password: 'wrong-password' });
      expect(blocked.status).toBe(429);
    } finally {
      await app.close();
    }
  });

  it('same identity with different IPs cannot bypass an exhausted identity bucket', async () => {
    const app = await makeApp('5', '60', true);
    try {
      for (let i = 0; i < 5; i++) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', `203.0.113.${30 + i}`)
          .send({ organizationSlug: org.slug, email: user.email, password: 'wrong-password' });
      }
      const blocked = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.250')
        .send({ organizationSlug: org.slug, email: user.email, password: 'wrong-password' });
      expect(blocked.status).toBe(429);
    } finally {
      await app.close();
    }
  });

  it('Retry-After is correct (larger remaining time when both buckets block; blocking bucket when one blocks)', async () => {
    // Direct service test with fake clock for determinism.
    process.env.AUTH_LOGIN_THROTTLE_LIMIT = '2';
    process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = '60';
    const { LoginThrottleService } = await import('../src/auth/login-throttle.service.js');
    const svc = new LoginThrottleService();
    let now = 1_000_000;
    svc.setClock(() => now);

    // Exhaust identity bucket at t=0.
    expect(svc.consume('1.1.1.1', 'org::a', now).allowed).toBe(true);
    now += 10_000; // +10s
    expect(svc.consume('2.2.2.2', 'org::a', now).allowed).toBe(true); // identity now exhausted (2)
    // IP 3.3.3.3 is fresh; identity is blocked. Retry-After should reflect identity reset (60s window from t=10s => 50s remaining).
    const oneBlocked = svc.consume('3.3.3.3', 'org::a', now);
    expect(oneBlocked.allowed).toBe(false);
    expect(oneBlocked.retryAfterSeconds).toBe(50);

    // Exhaust IP 3.3.3.3 later so both blocked with different reset times.
    now += 20_000; // t=30s
    expect(svc.consume('3.3.3.3', 'org::b', now).allowed).toBe(true); // ip count 1 (blocked attempt didn't increment)
    now += 5_000; // t=35s
    expect(svc.consume('3.3.3.3', 'org::c', now).allowed).toBe(true); // ip count 2, exhausted at t=35s => resets t=95s
    // identity resets at 1_060_000 (remaining 25s), ip resets at 1_090_000 (remaining 55s). Both blocked => larger remaining = 55s.
    const bothBlocked = svc.consume('3.3.3.3', 'org::a', now);
    expect(bothBlocked.allowed).toBe(false);
    expect(bothBlocked.retryAfterSeconds).toBe(55);
  });

  it('blocked request does not increment the non-blocking bucket', async () => {
    process.env.AUTH_LOGIN_THROTTLE_LIMIT = '2';
    process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = '60';
    const { LoginThrottleService } = await import('../src/auth/login-throttle.service.js');
    const svc = new LoginThrottleService();
    let now = 2_000_000;
    svc.setClock(() => now);
    // Exhaust IP bucket.
    expect(svc.consume('9.9.9.9', 'org::ip1', now).allowed).toBe(true);
    expect(svc.consume('9.9.9.9', 'org::ip2', now).allowed).toBe(true);
    // Blocked by IP only (fresh identity). Must not increment identity bucket.
    expect(svc.consume('9.9.9.9', 'org::fresh', now).allowed).toBe(false);
    // Move past IP window but keep identity window active.
    now += 61_000;
    // IP bucket expired; fresh identity should still be under quota (was never incremented).
    expect(svc.consume('9.9.9.9', 'org::fresh', now).allowed).toBe(true);
    expect(svc.consume('9.9.9.9', 'org::fresh', now).allowed).toBe(true);
    expect(svc.consume('9.9.9.9', 'org::fresh', now).allowed).toBe(false); // now identity exhausted
  });

  it('window expiration resets the relevant bucket (fake clock, no real sleep)', async () => {
    process.env.AUTH_LOGIN_THROTTLE_LIMIT = '2';
    process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = '60';
    const { LoginThrottleService } = await import('../src/auth/login-throttle.service.js');
    const svc = new LoginThrottleService();
    let now = 3_000_000;
    svc.setClock(() => now);
    expect(svc.consume('5.5.5.5', 'org::same', now).allowed).toBe(true);
    expect(svc.consume('5.5.5.5', 'org::same', now).allowed).toBe(true);
    expect(svc.consume('5.5.5.5', 'org::same', now).allowed).toBe(false);
    now += 60_000; // window elapsed
    expect(svc.consume('5.5.5.5', 'org::same', now).allowed).toBe(true);
  });

  it('forged X-Forwarded-For does not change the client IP when trust proxy is not enabled', async () => {
    const app = await makeApp('2', '60', false);
    try {
      // All requests come from same real socket IP; forged XFF must be ignored.
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '198.51.100.1')
        .send({ organizationSlug: org.slug, email: 'xff-a@example.test', password: 'wrong-password' });
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '198.51.100.2')
        .send({ organizationSlug: org.slug, email: 'xff-b@example.test', password: 'wrong-password' });
      // Third attempt uses a different forged XFF and different identity; should still be blocked by real IP bucket.
      const blocked = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '198.51.100.3')
        .send({ organizationSlug: org.slug, email: 'xff-c@example.test', password: 'wrong-password' });
      expect(blocked.status).toBe(429);
    } finally {
      await app.close();
    }
  });
});


describe('F-07 revoke_session hardening (integration)', () => {
  let owner: Pool;
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let userA: { id: string; email: string };
  let userB: { id: string; email: string };
  const password = 'TestPassword123!';

  beforeAll(async () => {
    owner = createOwnerPool();
    orgA = await createOrganization(owner);
    orgB = await createOrganization(owner);
    const role = await createRole(owner, orgA.id);
    userA = await createUser(owner, { organizationId: orgA.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    userB = await createUser(owner, { organizationId: orgB.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgA.id, userA.id, role.id);
  });

  afterAll(async () => {
    await owner?.end();
  });

  async function countRevocations(jti: string): Promise<number> {
    const res = await owner.query(`SELECT COUNT(*)::int AS c FROM api."session_revocation" WHERE jti = $1::uuid`, [jti]);
    return res.rows[0].c;
  }

  it('rejects user belonging to another organization (and writes no row)', async () => {
    const jti = randomUUID();
    const expires = new Date(Date.now() + 3600_000).toISOString();
    await expect(
      owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,$3::uuid,$4::timestamptz)`, [jti, userB.id, orgA.id, expires]),
    ).rejects.toThrow(/session_revocation_user_org_mismatch|session revocation user\/org mismatch/i);
    expect(await countRevocations(jti)).toBe(0);
  });

  it('rejects expiry in the past (and writes no row)', async () => {
    const jti = randomUUID();
    const expires = new Date(Date.now() - 60_000).toISOString();
    await expect(
      owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,$3::uuid,$4::timestamptz)`, [jti, userA.id, orgA.id, expires]),
    ).rejects.toThrow(/session_revocation_expiry_past|expiry must be in the future/i);
    expect(await countRevocations(jti)).toBe(0);
  });

  it('rejects expiry beyond maximum TTL (and writes no row)', async () => {
    const jti = randomUUID();
    const expires = new Date(Date.now() + (28800 + 120) * 1000).toISOString();
    await expect(
      owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,$3::uuid,$4::timestamptz)`, [jti, userA.id, orgA.id, expires]),
    ).rejects.toThrow(/session_revocation_expiry_too_far|maximum token TTL/i);
    expect(await countRevocations(jti)).toBe(0);
  });

  it('rejects NULL jti (and writes no row)', async () => {
    const expires = new Date(Date.now() + 3600_000).toISOString();
    const before = (await owner.query(`SELECT COUNT(*)::int AS c FROM api."session_revocation"`)).rows[0].c;
    await expect(
      owner.query(`SELECT api."revoke_session"(NULL::uuid,$1::uuid,$2::uuid,$3::timestamptz)`, [userA.id, orgA.id, expires]),
    ).rejects.toThrow(/session_revocation_params_required|parameters are required/i);
    const after = (await owner.query(`SELECT COUNT(*)::int AS c FROM api."session_revocation"`)).rows[0].c;
    expect(after).toBe(before);
  });

  it('rejects NULL user_id (and writes no row)', async () => {
    const jti = randomUUID();
    const expires = new Date(Date.now() + 3600_000).toISOString();
    await expect(
      owner.query(`SELECT api."revoke_session"($1::uuid,NULL::uuid,$2::uuid,$3::timestamptz)`, [jti, orgA.id, expires]),
    ).rejects.toThrow(/session_revocation_params_required|parameters are required/i);
    expect(await countRevocations(jti)).toBe(0);
  });

  it('rejects NULL org_id (and writes no row)', async () => {
    const jti = randomUUID();
    const expires = new Date(Date.now() + 3600_000).toISOString();
    await expect(
      owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,NULL::uuid,$3::timestamptz)`, [jti, userA.id, expires]),
    ).rejects.toThrow(/session_revocation_params_required|parameters are required/i);
    expect(await countRevocations(jti)).toBe(0);
  });

  it('accepts valid revocation and is idempotent on duplicate jti (no 500)', async () => {
    const jti = randomUUID();
    const expires = new Date(Date.now() + 3600_000).toISOString();
    await owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,$3::uuid,$4::timestamptz)`, [jti, userA.id, orgA.id, expires]);
    await owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,$3::uuid,$4::timestamptz)`, [jti, userA.id, orgA.id, expires]);
    expect(await countRevocations(jti)).toBe(1);
  });

  it('max revocation TTL constant in SQL matches app MAX_AUTH_TOKEN_TTL_SECONDS (single source drift guard)', async () => {
    const { MAX_AUTH_TOKEN_TTL_SECONDS } = await import('../src/config/env.js');
    const fs = await import('node:fs');
    const sql = fs.readFileSync(new URL('../prisma/migrations/20261217140000_p0a_session_revocation/migration.sql', import.meta.url), 'utf8');
    const m = sql.match(/v_max_ttl_seconds\s+integer\s*:=\s*(\d+)/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(MAX_AUTH_TOKEN_TTL_SECONDS);
  });
});

describe('F-08 revocation cleanup (integration)', () => {
  let owner: Pool;
  let orgA: { id: string; slug: string };
  let userA: { id: string; email: string };
  const password = 'TestPassword123!';

  beforeAll(async () => {
    owner = createOwnerPool();
    orgA = await createOrganization(owner);
    const role = await createRole(owner, orgA.id);
    userA = await createUser(owner, { organizationId: orgA.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgA.id, userA.id, role.id);
  });

  afterAll(async () => {
    await owner?.end();
  });

  it('cleanup deletes expired revocation rows and retains live rows', async () => {
    const expiredJti = randomUUID();
    const liveJti = randomUUID();
    const past = new Date(Date.now() - 60_000).toISOString();
    const pastRevokedAt = new Date(Date.now() - 120_000).toISOString();
    const future = new Date(Date.now() + 3600_000).toISOString();
    // insert expired row directly (bypass function expiry-in-future check for test setup)
    // revoked_at/expires_at are both in the past but satisfy expires_at >= revoked_at.
    await owner.query(
      `INSERT INTO api."session_revocation" ("jti","user_id","org_id","revoked_at","expires_at") VALUES ($1::uuid,$2::uuid,$3::uuid,$4::timestamptz,$5::timestamptz)`,
      [expiredJti, userA.id, orgA.id, pastRevokedAt, past],
    );
    // insert live row via function
    await owner.query(`SELECT api."revoke_session"($1::uuid,$2::uuid,$3::uuid,$4::timestamptz)`, [liveJti, userA.id, orgA.id, future]);

    const deleted = await owner.query(`SELECT api."cleanup_expired_session_revocations"(clock_timestamp())::int AS n`);
    expect(Number(deleted.rows[0].n)).toBeGreaterThanOrEqual(1);

    const expiredCount = (await owner.query(`SELECT COUNT(*)::int AS c FROM api."session_revocation" WHERE jti=$1::uuid`, [expiredJti])).rows[0].c;
    const liveCount = (await owner.query(`SELECT COUNT(*)::int AS c FROM api."session_revocation" WHERE jti=$1::uuid`, [liveJti])).rows[0].c;
    expect(expiredCount).toBe(0);
    expect(liveCount).toBe(1);
  });

  it('scheduled cleanup service is wired (start/stop lifecycle, unref, no duplicate timers)', async () => {
    process.env.AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS = '900';
    const { SessionRevocationCleanupService } = await import('../src/auth/session-revocation-cleanup.service.js');
    // minimal fake prisma
    const calls: any[] = [];
    const fakePrisma = { $queryRaw: async (...args: any[]) => { calls.push(args); return [{ cleanup_expired_session_revocations: 0 }]; } } as any;
    const svc = new SessionRevocationCleanupService(fakePrisma);
    expect(svc.hasTimer()).toBe(false);
    svc.onModuleInit(); // starts
    expect(svc.hasTimer()).toBe(true);
    expect(svc.getIntervalMs()).toBe(900_000);
    // timer should be unref'd so it doesn't keep process alive
    const timer = (svc as any).timer;
    expect(timer?.hasRef?.()).toBe(false);
    // start again should not create duplicate timer
    const same = (svc as any).timer;
    svc.start();
    expect((svc as any).timer).toBe(same);
    // direct controlled invocation works (no real sleep)
    const n = await svc.runCleanup();
    expect(n).toBe(0);
    expect(calls.length).toBe(1);
    svc.onModuleDestroy(); // stops
    expect(svc.hasTimer()).toBe(false);
    // stop is idempotent
    svc.stop();
    expect(svc.hasTimer()).toBe(false);
  });

  it('cleanup errors are handled safely and do not crash', async () => {
    const { SessionRevocationCleanupService } = await import('../src/auth/session-revocation-cleanup.service.js');
    const fakePrisma = { $queryRaw: async () => { throw new Error('db down'); } } as any;
    const svc = new SessionRevocationCleanupService(fakePrisma);
    await expect(svc.runCleanup()).resolves.toBe(0);
  });
});
