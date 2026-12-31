// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { WORKSPACE_ROLE_TEMPLATES } from '../src/access/workspace-roles.js';
import { createOwnerPool, shortId, uniqueSlug } from './helpers/db.js';
import type { Pool } from 'pg';

describe('Auth self-service registration (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'RegisterPass123!';

  beforeAll(async () => {
    owner = createOwnerPool();
    process.env.AUTH_LOGIN_THROTTLE_LIMIT = '100';
    process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = '60';
    process.env.AUTH_TRUST_PROXY = 'false';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  function payload(overrides: Record<string, unknown> = {}) {
    return {
      organizationName: 'Register Test Org',
      organizationSlug: uniqueSlug('reg'),
      displayName: 'Register Admin',
      email: `reg-${shortId().toLowerCase()}@example.test`,
      password,
      ...overrides,
    };
  }

  function register(body: Record<string, unknown>) {
    return request(app.getHttpServer()).post('/api/v1/auth/register').send(body);
  }

  it('creates an organization, ORG_ADMIN role and active user, then returns a usable session', async () => {
    const body = payload();
    const res = await register(body);
    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.user.email).toBe(body.email);
    expect(res.body.user.organizationSlug).toBe(body.organizationSlug);
    expect(res.body.user.permissions).toEqual(
      expect.arrayContaining(['products.read', 'users.manage', 'roles.manage']),
    );

    const org = (await owner.query(
      'SELECT id, status FROM "Organization" WHERE slug = $1',
      [body.organizationSlug],
    )).rows[0];
    expect(org?.status).toBe('ACTIVE');
    expect(res.body.user.organizationId).toBe(org.id);

    const settings = await owner.query(
      'SELECT COUNT(*)::int AS count FROM "OrganizationSettings" WHERE "organizationId" = $1',
      [org.id],
    );
    expect(settings.rows[0].count).toBe(1);

    const role = (await owner.query(
      'SELECT id, code, "isSystemRole" FROM "Role" WHERE "organizationId" = $1 AND code = $2',
      [org.id, 'ORG_ADMIN'],
    )).rows[0];
    expect(role?.isSystemRole).toBe(true);

    const user = (await owner.query(
      'SELECT id, status, "passwordHash" FROM "AppUser" WHERE "organizationId" = $1 AND email = $2',
      [org.id, body.email],
    )).rows[0];
    expect(user?.status).toBe('ACTIVE');
    expect(user.passwordHash).not.toBe(password);
    expect(user.passwordHash.startsWith('$argon2')).toBe(true);

    const userRole = await owner.query(
      'SELECT COUNT(*)::int AS count FROM "UserRole" WHERE "organizationId" = $1 AND "userId" = $2 AND "roleId" = $3',
      [org.id, user.id, role.id],
    );
    expect(userRole.rows[0].count).toBe(1);

    const catalogCount = (await owner.query('SELECT COUNT(*)::int AS count FROM "Permission"')).rows[0].count;
    const rolePermCount = (await owner.query(
      'SELECT COUNT(*)::int AS count FROM "RolePermission" WHERE "organizationId" = $1 AND "roleId" = $2',
      [org.id, role.id],
    )).rows[0].count;
    expect(rolePermCount).toBe(catalogCount);

    const roleCodes = (await owner.query(
      'SELECT code FROM "Role" WHERE "organizationId" = $1 ORDER BY code',
      [org.id],
    )).rows.map((row: { code: string }) => row.code);
    expect(roleCodes).toEqual([
      ...WORKSPACE_ROLE_TEMPLATES.map((template) => template.code),
      'ORG_ADMIN',
    ].sort());
    for (const template of WORKSPACE_ROLE_TEMPLATES) {
      const workspaceRole = (await owner.query(
        'SELECT id, "isSystemRole" FROM "Role" WHERE "organizationId" = $1 AND code = $2',
        [org.id, template.code],
      )).rows[0];
      expect(workspaceRole?.isSystemRole).toBe(false);
      const count = (await owner.query(
        'SELECT COUNT(*)::int AS count FROM "RolePermission" WHERE "organizationId" = $1 AND "roleId" = $2',
        [org.id, workspaceRole.id],
      )).rows[0].count;
      expect(count).toBe(template.permissions.length);
    }

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.user.userId).toBe(user.id);
    expect(me.body.user.organizationId).toBe(org.id);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ organizationSlug: body.organizationSlug, email: body.email, password });
    expect(login.status).toBe(201);
    expect(login.body.user.organizationId).toBe(org.id);
  });

  it('normalizes slug and email to lowercase', async () => {
    const slug = uniqueSlug('reg');
    const email = `REG-${shortId().toLowerCase()}@EXAMPLE.TEST`;
    const res = await register(payload({
      organizationSlug: slug.toUpperCase(),
      email,
    }));
    expect(res.status).toBe(201);
    expect(res.body.user.organizationSlug).toBe(slug);
    expect(res.body.user.email).toBe(email.toLowerCase());
  });

  it('rejects a duplicate organization slug with 409 and creates nothing', async () => {
    const first = payload();
    const created = await register(first);
    expect(created.status).toBe(201);

    const second = payload({ organizationSlug: first.organizationSlug });
    const duplicate = await register(second);
    expect(duplicate.status).toBe(409);

    const orgs = await owner.query(
      'SELECT COUNT(*)::int AS count FROM "Organization" WHERE slug = $1',
      [first.organizationSlug],
    );
    expect(orgs.rows[0].count).toBe(1);
    const users = await owner.query(
      'SELECT COUNT(*)::int AS count FROM "AppUser" WHERE email = $1',
      [second.email],
    );
    expect(users.rows[0].count).toBe(0);
  });

  it('rejects invalid payloads with 400', async () => {
    const cases: Array<Record<string, unknown>> = [
      payload({ password: 'short' }),
      payload({ organizationSlug: 'Bad Slug!' }),
      payload({ email: 'not-an-email' }),
      payload({ organizationName: '' }),
      { ...payload(), unexpected: true },
    ];
    for (const body of cases) {
      const res = await register(body);
      expect(res.status).toBe(400);
    }
  });
});
