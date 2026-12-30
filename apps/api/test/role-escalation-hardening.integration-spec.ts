/** Role administration privilege-escalation hardening (DB-function enforced). */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
jest.setTimeout(60_000);
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createRole,
  createUser,
} from './helpers/db.js';

describe('Role administration escalation hardening', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';

  let org: { id: string; slug: string };
  let orgAdminRole: { id: string; code: string };
  let orgAdmin: { id: string; email: string };
  let actor: { id: string; email: string };
  let actorRole: { id: string; code: string };
  let actorReadRole: { id: string; code: string };
  let lowRole: { id: string; code: string };
  let highRole: { id: string; code: string };
  let targetUser: { id: string; email: string };
  let actorToken = '';
  let orgAdminToken = '';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const post = (path: string, token: string, body: unknown) =>
    api().post(path).set(auth(token)).set('Idempotency-Key', randomUUID()).send(body);

  async function grantDirect(roleId: string, permissionCode: string): Promise<void> {
    await owner.query(
      `INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode")
       VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [org.id, roleId, permissionCode],
    );
  }

  async function makeRole(
    codePrefix: string,
    permissions: string[],
  ): Promise<{ id: string; code: string }> {
    const role = await createRole(owner, org.id, {
      code: `${codePrefix}_${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
    });
    for (const permission of permissions) await grantDirect(role.id, permission);
    return role;
  }

  async function login(email: string): Promise<string> {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({ organizationSlug: org.slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    org = await createOrganization(owner);
    orgAdminRole = await createRole(owner, org.id, {
      code: 'ORG_ADMIN',
      name: 'Org Admin',
      isSystemRole: true,
    });
    orgAdmin = await createUser(owner, {
      organizationId: org.id,
      passwordHash: await hashPassword(password),
      status: 'ACTIVE',
      displayName: 'Org Admin User',
    });
    await assignRole(owner, org.id, orgAdmin.id, orgAdminRole.id);

    // Actor can administer users/roles and read products. It does not hold
    // products.manage, nor any permission beyond its two custom roles.
    actorRole = await makeRole('ACTOR_ADMIN', [
      'users.read',
      'users.manage',
      'roles.read',
      'roles.manage',
    ]);
    actorReadRole = await makeRole('ACTOR_READ', ['products.read']);
    actor = await createUser(owner, {
      organizationId: org.id,
      passwordHash: await hashPassword(password),
      status: 'ACTIVE',
      displayName: 'Scoped Admin',
    });
    await assignRole(owner, org.id, actor.id, actorRole.id);
    await assignRole(owner, org.id, actor.id, actorReadRole.id);

    lowRole = await makeRole('LOW_READ', ['products.read']);
    highRole = await makeRole('HIGH_MANAGE', ['products.manage']);
    targetUser = await createUser(owner, {
      organizationId: org.id,
      status: 'ACTIVE',
      displayName: 'Role Target',
    });

    actorToken = await login(actor.email);
    orgAdminToken = await login(orgAdmin.email);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('rejects assigning a role whose permissions exceed the actor effective permissions with 403', async () => {
    const res = await post(
      `/api/v1/admin/users/${targetUser.id}/roles/assign`,
      actorToken,
      { roleId: highRole.id },
    );
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const assigned = await owner.query(
      `SELECT 1 FROM "UserRole"
       WHERE "organizationId"=$1 AND "userId"=$2 AND "roleId"=$3`,
      [org.id, targetUser.id, highRole.id],
    );
    expect(assigned.rowCount).toBe(0);
  });

  it('rejects assigning ORG_ADMIN to another user when the actor lacks its permissions with 403', async () => {
    const res = await post(
      `/api/v1/admin/users/${targetUser.id}/roles/assign`,
      actorToken,
      { roleId: orgAdminRole.id },
    );
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const assigned = await owner.query(
      `SELECT 1 FROM "UserRole"
       WHERE "organizationId"=$1 AND "userId"=$2 AND "roleId"=$3`,
      [org.id, targetUser.id, orgAdminRole.id],
    );
    expect(assigned.rowCount).toBe(0);
  });

  it('rejects self-assignment of a role even when its permissions are within the actor permissions with 403', async () => {
    const res = await post(
      `/api/v1/admin/users/${actor.id}/roles/assign`,
      actorToken,
      { roleId: lowRole.id },
    );
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const assigned = await owner.query(
      `SELECT 1 FROM "UserRole"
       WHERE "organizationId"=$1 AND "userId"=$2 AND "roleId"=$3`,
      [org.id, actor.id, lowRole.id],
    );
    expect(assigned.rowCount).toBe(0);
  });

  it('rejects inviting a user with a role whose permissions exceed the actor effective permissions with 403', async () => {
    const email = `escalated-invite-${randomUUID().slice(0, 8)}@example.test`;
    const res = await post('/api/v1/admin/users/invite', actorToken, {
      email,
      displayName: 'Escalated Invite',
      roleId: highRole.id,
    });
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const invitations = await owner.query(
      `SELECT 1 FROM "UserInvitation"
       WHERE "organizationId"=$1 AND lower("email")=lower($2)`,
      [org.id, email],
    );
    expect(invitations.rowCount).toBe(0);
  });

  it('rejects inviting a user with ORG_ADMIN when the actor lacks its permissions with 403', async () => {
    const email = `escalated-admin-invite-${randomUUID().slice(0, 8)}@example.test`;
    const res = await post('/api/v1/admin/users/invite', actorToken, {
      email,
      displayName: 'Escalated Admin Invite',
      roleId: orgAdminRole.id,
    });
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const invitations = await owner.query(
      `SELECT 1 FROM "UserInvitation"
       WHERE "organizationId"=$1 AND lower("email")=lower($2)`,
      [org.id, email],
    );
    expect(invitations.rowCount).toBe(0);
  });

  it('rejects granting a permission the actor does not effectively hold with 403', async () => {
    const res = await post(
      `/api/v1/admin/roles/${lowRole.id}/permissions/grant`,
      actorToken,
      { permissionCode: 'products.manage' },
    );
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const grant = await owner.query(
      `SELECT 1 FROM "RolePermission"
       WHERE "organizationId"=$1 AND "roleId"=$2 AND "permissionCode"='products.manage'`,
      [org.id, lowRole.id],
    );
    expect(grant.rowCount).toBe(0);
  });

  it('rejects granting a permission to a role the actor holds with 403', async () => {
    const res = await post(
      `/api/v1/admin/roles/${actorRole.id}/permissions/grant`,
      actorToken,
      { permissionCode: 'products.read' },
    );
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
    const grant = await owner.query(
      `SELECT 1 FROM "RolePermission"
       WHERE "organizationId"=$1 AND "roleId"=$2 AND "permissionCode"='products.read'`,
      [org.id, actorRole.id],
    );
    expect(grant.rowCount).toBe(0);
  });

  it('allows the scoped actor to grant, assign, and invite with roles within its permissions', async () => {
    const withinRole = await makeRole('WITHIN_READ', []);
    const grant = await post(
      `/api/v1/admin/roles/${withinRole.id}/permissions/grant`,
      actorToken,
      { permissionCode: 'products.read' },
    );
    expect(grant.status).toBe(201);

    const assign = await post(
      `/api/v1/admin/users/${targetUser.id}/roles/assign`,
      actorToken,
      { roleId: lowRole.id },
    );
    expect(assign.status).toBe(201);

    const email = `allowed-invite-${randomUUID().slice(0, 8)}@example.test`;
    const invite = await post('/api/v1/admin/users/invite', actorToken, {
      email,
      displayName: 'Allowed Invite',
      roleId: lowRole.id,
    });
    expect(invite.status).toBe(201);
    expect(invite.body?.token).toBeTruthy();
    expect(invite.body?.roleId).toBe(lowRole.id);

    const invitations = await owner.query<{ roleId: string | null }>(
      `SELECT "roleId" FROM "UserInvitation"
       WHERE "organizationId"=$1 AND "id"=$2`,
      [org.id, invite.body.id],
    );
    expect(invitations.rows[0]?.roleId).toBe(lowRole.id);

    const accept = await api()
      .post('/api/v1/admin/invitations/accept')
      .set('Idempotency-Key', randomUUID())
      .send({ organizationSlug: org.slug, token: invite.body.token, password });
    expect(accept.status).toBe(201);
    const acceptedRole = await owner.query(
      `SELECT 1 FROM "UserRole"
       WHERE "organizationId"=$1 AND "userId"=$2 AND "roleId"=$3`,
      [org.id, accept.body.id, lowRole.id],
    );
    expect(acceptedRole.rowCount).toBe(1);
  });

  it('keeps ORG_ADMIN able to create roles, grant permissions, assign roles, and invite with a role', async () => {
    const created = await post('/api/v1/admin/roles', orgAdminToken, {
      code: `ADMIN_CREATED_${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
      name: 'Admin Created Role',
    });
    expect(created.status).toBe(201);

    const grant = await post(
      `/api/v1/admin/roles/${created.body.id}/permissions/grant`,
      orgAdminToken,
      { permissionCode: 'inventory.read' },
    );
    expect(grant.status).toBe(201);

    const assign = await post(
      `/api/v1/admin/users/${targetUser.id}/roles/assign`,
      orgAdminToken,
      { roleId: created.body.id },
    );
    expect(assign.status).toBe(201);

    const email = `admin-invite-${randomUUID().slice(0, 8)}@example.test`;
    const invite = await post('/api/v1/admin/users/invite', orgAdminToken, {
      email,
      displayName: 'Admin Invite',
      roleId: created.body.id,
    });
    expect(invite.status).toBe(201);
    expect(invite.body?.roleId).toBe(created.body.id);

    const accept = await api()
      .post('/api/v1/admin/invitations/accept')
      .set('Idempotency-Key', randomUUID())
      .send({ organizationSlug: org.slug, token: invite.body.token, password });
    expect(accept.status).toBe(201);
    const acceptedRole = await owner.query(
      `SELECT 1 FROM "UserRole"
       WHERE "organizationId"=$1 AND "userId"=$2 AND "roleId"=$3`,
      [org.id, accept.body.id, created.body.id],
    );
    expect(acceptedRole.rowCount).toBe(1);
  });

  it('preserves last-active-ORG_ADMIN protection', async () => {
    const deactivate = await post(
      `/api/v1/admin/users/${orgAdmin.id}/deactivate`,
      orgAdminToken,
      {},
    );
    expect(deactivate.status).toBe(409);
    const admin = await owner.query<{ status: string }>(
      `SELECT "status" FROM "AppUser" WHERE "organizationId"=$1 AND "id"=$2`,
      [org.id, orgAdmin.id],
    );
    expect(admin.rows[0]?.status).toBe('ACTIVE');
  });
});
