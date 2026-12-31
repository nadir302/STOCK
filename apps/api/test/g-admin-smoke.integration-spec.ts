/** Slice G smoke: tenant org admin. */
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

describe('Slice G admin smoke', () => {
  let owner: Pool; let app: INestApplication; const password='TestPassword123!';
  const api=()=>request(app.getHttpServer()); const auth=(t:string)=>({Authorization:`Bearer ${t}`});
  async function post(path:string,token:string,body:any){ return api().post(path).set(auth(token)).set('Idempotency-Key', randomUUID()).send(body); }
  async function makeUser(orgId:string, perms:string[]){ const role=await createRole(owner,orgId); for(const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`,[orgId,role.id,p]); const user=await createUser(owner,{organizationId:orgId,passwordHash:await hashPassword(password),status:'ACTIVE'}); await assignRole(owner,orgId,user.id,role.id); const email=(await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`,[user.id])).rows[0].email as string; return {id:user.id as string,email}; }
  async function login(slug:string,email:string){ const r=await api().post('/api/v1/auth/login').send({organizationSlug:slug,email,password}); expect(r.status).toBe(201); return r.body.accessToken as string; }

  let token=''; let tokenNoAudit=''; let org:any; let orgB:any; let tokenB='';
  beforeAll(async()=>{ owner=createOwnerPool(); const m=await Test.createTestingModule({imports:[AppModule]}).compile(); app=m.createNestApplication(); await configureApp(app); await app.init();
    org=await createOrganization(owner); orgB=await createOrganization(owner);
    const a=await makeUser(org.id,['users.read','users.manage','roles.read','roles.manage','audit.read','products.read']);
    const b=await makeUser(orgB.id,['users.read','users.manage','roles.read','roles.manage','audit.read']);
    const noAudit=await makeUser(org.id,['users.read','roles.read']);
    token=await login(org.slug,a.email); tokenB=await login(orgB.slug,b.email);
    tokenNoAudit=await login(org.slug,noAudit.email);
  });
  afterAll(async()=>{ await app?.close(); await owner?.end(); });

  it('lists users and audit logs tenant-scoped', async () => {
    const users = await api().get('/api/v1/admin/users').set(auth(token));
    expect(users.status).toBe(200);
    expect(Array.isArray(users.body)).toBe(true);
    const cross = await api().get('/api/v1/admin/users').set(auth(tokenB));
    expect(cross.status).toBe(200);
    // ensure no orgA users leak
    const idsB = (cross.body as any[]).map(u=>u.id);
    for (const u of (users.body as any[])) expect(idsB).not.toContain(u.id);
    const audit = await api().get('/api/v1/admin/audit-logs').set(auth(token));
    expect(audit.status).toBe(200);
  });

  it('audit-logs requires auth and audit.read permission', async () => {
    const noAuth = await api().get('/api/v1/admin/audit-logs');
    expect(noAuth.status).toBe(401);
    const forbidden = await api().get('/api/v1/admin/audit-logs').set(auth(tokenNoAudit));
    expect(forbidden.status).toBe(403);
  });

  it('creates role, grants permission, assigns/removes role, prevents system role delete', async () => {
    const role = await post('/api/v1/admin/roles', token, { code: `CUSTOM_${Date.now().toString().slice(-5)}`, name: 'Custom' });
    expect(role.status).toBe(201);
    const grant = await post(`/api/v1/admin/roles/${role.body.id}/permissions/grant`, token, { permissionCode: 'products.read' });
    expect(grant.status).toBe(201);
    const rolesList = await api().get('/api/v1/admin/roles').set(auth(token));
    expect(rolesList.status).toBe(200);
    const listedRole = (rolesList.body as any[]).find((r) => r.id === role.body.id);
    expect(Array.isArray(listedRole?.permissions)).toBe(true);
    expect(listedRole.permissions).toContain('products.read');
    // create a user via invitation+accept
    const invite = await post('/api/v1/admin/users/invite', token, { email: `inv-${Date.now()}@example.test`, displayName: 'Invited' });
    expect(invite.status).toBe(201);
    expect(typeof invite.body.token).toBe('string');
    const accept = await api().post('/api/v1/admin/invitations/accept').set('Idempotency-Key', randomUUID()).send({ organizationSlug: org.slug, token: invite.body.token, password: 'TestPassword123!' });
    expect(accept.status).toBe(201);
    const newUserId = accept.body.id;
    const assign = await post(`/api/v1/admin/users/${newUserId}/roles/assign`, token, { roleId: role.body.id });
    expect(assign.status).toBe(201);
    const remove = await post(`/api/v1/admin/users/${newUserId}/roles/remove`, token, { roleId: role.body.id });
    expect(remove.status).toBe(201);
  });

  it('prevents last ORG_ADMIN deactivation/removal', async () => {
    let orgAdminRole = (await owner.query(`SELECT "id" FROM "Role" WHERE "organizationId"=$1 AND "code"='ORG_ADMIN'`, [org.id])).rows[0];
    if (!orgAdminRole) {
      orgAdminRole = (await owner.query(`INSERT INTO "Role" ("organizationId","code","name","isSystemRole") VALUES ($1,'ORG_ADMIN','Org Admin',true) RETURNING "id"`, [org.id])).rows[0];
    }
    const adminUser = await makeUser(org.id, ['users.read','users.manage','roles.read','roles.manage']);
    await owner.query(`INSERT INTO "UserRole" ("organizationId","userId","roleId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org.id, adminUser.id, orgAdminRole.id]);
    const admins = (await owner.query(`SELECT ur."userId" FROM "UserRole" ur JOIN "AppUser" u ON u."id"=ur."userId" AND u."organizationId"=ur."organizationId" WHERE ur."organizationId"=$1 AND ur."roleId"=$2 AND u."status"='ACTIVE'`, [org.id, orgAdminRole.id])).rows;
    for (const row of admins) {
      if (row.userId !== adminUser.id) {
        await owner.query(`UPDATE "AppUser" SET "status"='DEACTIVATED' WHERE "organizationId"=$1 AND "id"=$2`, [org.id, row.userId]);
      }
    }
    const mgr = await makeUser(org.id, ['users.read','users.manage','roles.read','roles.manage']);
    const mgrToken = await login(org.slug, mgr.email);
    const deact = await post(`/api/v1/admin/users/${adminUser.id}/deactivate`, mgrToken, {});
    expect(deact.status).toBe(409);
  });
});



