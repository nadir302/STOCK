import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { AppError } from '../common/errors.js';
import { optionalString, requiredString, requiredUuid } from '../common/validate.js';
import { hashPassword } from '../access/password.js';

function hashPayload(v: unknown): string { return createHash('sha256').update(JSON.stringify(v)).digest('hex'); }
function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async listUsers(user: RequestUser) {
    try {
      return await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT u."id", u."email", u."displayName", u."status"::text AS "status", u."createdAt", u."updatedAt", u."lastLoginAt"
        FROM "AppUser" u WHERE u."organizationId" = ${user.organizationId}::uuid ORDER BY u."createdAt" DESC`;
    } catch (e) { mapDbError(e); }
  }

  async getUser(user: RequestUser, id: string) {
    const userId = requiredUuid(id, 'id');
    try {
      const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT u."id", u."email", u."displayName", u."status"::text AS "status", u."createdAt", u."updatedAt", u."lastLoginAt"
        FROM "AppUser" u WHERE u."organizationId" = ${user.organizationId}::uuid AND u."id"=${userId}::uuid`;
      const row = rows[0];
      if (!row) throw new AppError('RESOURCE_NOT_FOUND');
      const roles = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT r."id", r."code", r."name" FROM "Role" r
        JOIN "UserRole" ur ON ur."roleId"=r."id" AND ur."organizationId"=r."organizationId"
        WHERE ur."organizationId"=${user.organizationId}::uuid AND ur."userId"=${userId}::uuid ORDER BY r."code" ASC`;
      return { ...row, roles };
    } catch (e) { mapDbError(e); }
  }

  async inviteUser(user: RequestUser, body: any, idempotencyKey: string) {
    const email = requiredString(body?.email, 'email', 320).toLowerCase();
    const displayName = requiredString(body?.displayName, 'displayName', 160);
    const roleId = body?.roleId ? requiredUuid(body.roleId, 'roleId') : null;
    const token = randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    const ph = hashPayload({ email, displayName, roleId });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."admin_invite_user"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.invite_user'}::text, ${idempotencyKey}::text, ${ph}::text,
          ${email}::text, ${displayName}::text, ${tokenHash}::text, ${expiresAt}::timestamptz, ${roleId}::uuid) AS id`;
      return { id: r[0]?.id, roleId, token, expiresAt, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async listInvitations(user: RequestUser) {
    try {
      return await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT i."id", i."email", i."displayName", i."status"::text AS "status", i."invitedByUserId", i."roleId", i."expiresAt", i."acceptedAt", i."revokedAt", i."createdAt"
        FROM "UserInvitation" i WHERE i."organizationId"=${user.organizationId}::uuid ORDER BY i."createdAt" DESC`;
    } catch (e) { mapDbError(e); }
  }

  async revokeInvitation(user: RequestUser, id: string, idempotencyKey: string) {
    const invitationId = requiredUuid(id, 'id');
    const ph = hashPayload({ invitationId });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."admin_revoke_invitation"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.revoke_invitation'}::text, ${idempotencyKey}::text, ${ph}::text, ${invitationId}::uuid) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async acceptInvitation(body: any, idempotencyKey: string) {
    const organizationSlug = requiredString(body?.organizationSlug, 'organizationSlug', 100);
    const token = requiredString(body?.token, 'token', 500);
    const password = requiredString(body?.password, 'password', 200);
    if (password.length < 8) throw new AppError('VALIDATION_FAILED', { message: 'Password too short' });
    const org = await this.prisma.organization.findUnique({ where: { slug: organizationSlug }, select: { id: true, status: true } });
    if (!org || org.status !== 'ACTIVE') throw new AppError('RESOURCE_NOT_FOUND');
    const tokenHash = hashToken(token);
    const passwordHash = await hashPassword(password);
    const ph = hashPayload({ organizationSlug, tokenHash });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."admin_accept_invitation"(${org.id}::uuid, NULL::uuid, ${'admin.accept_invitation'}::text, ${idempotencyKey}::text, ${ph}::text,
          ${tokenHash}::text, ${passwordHash}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async deactivateUser(user: RequestUser, id: string, idempotencyKey: string) {
    const userId = requiredUuid(id, 'id');
    const ph = hashPayload({ userId });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_deactivate_user"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.deactivate_user'}::text, ${idempotencyKey}::text, ${ph}::text, ${userId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async reactivateUser(user: RequestUser, id: string, idempotencyKey: string) {
    const userId = requiredUuid(id, 'id');
    const ph = hashPayload({ userId });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_reactivate_user"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.reactivate_user'}::text, ${idempotencyKey}::text, ${ph}::text, ${userId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  async listRoles(user: RequestUser) {
    try {
      const roles = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`SELECT r."id", r."code", r."name", r."description", r."isSystemRole", r."createdAt" FROM "Role" r WHERE r."organizationId"=${user.organizationId}::uuid ORDER BY r."code" ASC`;
      const rolePermissions = await this.prisma.$queryRaw<Array<{ roleId: string; permissionCode: string }>>`
        SELECT rp."roleId", rp."permissionCode"
        FROM "RolePermission" rp
        WHERE rp."organizationId" = ${user.organizationId}::uuid
        ORDER BY rp."permissionCode" ASC
      `;
      const permissionsByRole = new Map<string, string[]>();
      for (const row of rolePermissions) {
        const list = permissionsByRole.get(row.roleId) ?? [];
        list.push(row.permissionCode);
        permissionsByRole.set(row.roleId, list);
      }
      return roles.map((role) => ({
        ...role,
        permissions: permissionsByRole.get(String(role.id)) ?? [],
      }));
    } catch (e) { mapDbError(e); }
  }
  async createRole(user: RequestUser, body: any, idempotencyKey: string) {
    const code = requiredString(body?.code, 'code', 64); const name = requiredString(body?.name, 'name', 120); const description = optionalString(body?.description, 'description', 500) ?? null;
    const ph = hashPayload({ code, name, description });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_create_role"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.create_role'}::text, ${idempotencyKey}::text, ${ph}::text, ${code}::text, ${name}::text, ${description}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async updateRole(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const roleId = requiredUuid(id, 'id'); const name = requiredString(body?.name, 'name', 120); const description = optionalString(body?.description, 'description', 500) ?? null;
    const ph = hashPayload({ roleId, name, description });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_update_role"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.update_role'}::text, ${idempotencyKey}::text, ${ph}::text, ${roleId}::uuid, ${name}::text, ${description}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async deleteRole(user: RequestUser, id: string, idempotencyKey: string) {
    const roleId = requiredUuid(id, 'id'); const ph = hashPayload({ roleId });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_delete_role"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.delete_role'}::text, ${idempotencyKey}::text, ${ph}::text, ${roleId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async grantPermission(user: RequestUser, roleId: string, body: any, idempotencyKey: string) {
    const rid = requiredUuid(roleId, 'id'); const permissionCode = requiredString(body?.permissionCode, 'permissionCode', 100); const ph = hashPayload({ roleId: rid, permissionCode });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_grant_permission"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.grant_permission'}::text, ${idempotencyKey}::text, ${ph}::text, ${rid}::uuid, ${permissionCode}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async revokePermission(user: RequestUser, roleId: string, body: any, idempotencyKey: string) {
    const rid = requiredUuid(roleId, 'id'); const permissionCode = requiredString(body?.permissionCode, 'permissionCode', 100); const ph = hashPayload({ roleId: rid, permissionCode });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_revoke_permission"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.revoke_permission'}::text, ${idempotencyKey}::text, ${ph}::text, ${rid}::uuid, ${permissionCode}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async assignRole(user: RequestUser, userId: string, body: any, idempotencyKey: string) {
    const uid = requiredUuid(userId, 'id'); const roleId = requiredUuid(body?.roleId, 'roleId'); const ph = hashPayload({ userId: uid, roleId });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_assign_role"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.assign_role'}::text, ${idempotencyKey}::text, ${ph}::text, ${uid}::uuid, ${roleId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async removeRole(user: RequestUser, userId: string, body: any, idempotencyKey: string) {
    const uid = requiredUuid(userId, 'id'); const roleId = requiredUuid(body?.roleId, 'roleId'); const ph = hashPayload({ userId: uid, roleId });
    try { const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."admin_remove_role"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'admin.remove_role'}::text, ${idempotencyKey}::text, ${ph}::text, ${uid}::uuid, ${roleId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  async listAuditLogs(user: RequestUser, query: { limit?: string; cursor?: string }) {
    const limit = Math.min(Math.max(Number(query.limit ?? 100) || 100, 1), 200);
    const cursor = optionalString(query.cursor, 'cursor', 100);
    try {
      // cursor is opaque timestamp/id pair not implemented; use simple latest-first limit
      const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT a."id", a."occurredAt", a."actorUserId", a."actorType"::text AS "actorType", a."action", a."targetType", a."targetId", a."outcome"::text AS "outcome", a."requestId"
        FROM "AuditLog" a
        WHERE a."organizationId" = ${user.organizationId}::uuid
        ORDER BY a."occurredAt" DESC
        LIMIT ${limit}`;
      return { items: rows, nextCursor: null };
    } catch (e) { mapDbError(e); }
  }
}
