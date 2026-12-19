import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import {
  AuditService,
  InvalidAuditMetadataError,
} from '../src/audit/audit.service.js';
import {
  createOrganization,
  createPlatformAdmin,
  createRuntimePool,
  createUser,
  expectDbError,
  insertAuditLog,
  shortId,
} from './helpers/db.js';

describe('DB-1 audit service metadata allow-list (integration)', () => {
  let app: INestApplication;
  let audit: AuditService;
  let runtime: Pool;

  beforeAll(async () => {
    runtime = createRuntimePool();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    audit = app.get(AuditService);
  });

  afterAll(async () => {
    await app.close();
    await runtime.end();
  });

  it('rejects nested and non-allow-listed metadata through the audit service while the database check covers top-level keys only', async () => {
    const org = await createOrganization(runtime);
    const user = await createUser(runtime, { organizationId: org.id });
    const serviceAction = `access.audit_service.probe_${shortId().toLowerCase()}`;
    const databaseAction = `access.audit_db.probe_${shortId().toLowerCase()}`;

    const rejectedMetadata: unknown[] = [
      // The headline case: nested secret key under a harmless top-level key.
      { user: { password: 'x' } },
      // Even an allow-listed top-level key cannot carry a nested container.
      { reasonCode: { password: 'x' } },
      { changedFields: [{ password: 'x' }] },
      { password: 'x' },
      { passwordHash: 'argon2-hash' },
      { unknownKey: 'value' },
      'not-an-object',
      ['not', 'an', 'object'],
      { userId: 'x'.repeat(1100) },
    ];

    for (const metadata of rejectedMetadata) {
      await expect(
        audit.record({
          context: {
            actorType: 'USER',
            organizationId: org.id,
            actorUserId: user.id,
          },
          action: serviceAction,
          targetType: 'AppUser',
          targetId: user.id,
          metadata,
        }),
      ).rejects.toBeInstanceOf(InvalidAuditMetadataError);
    }

    // No partial or rejected audit rows were written by the service.
    const serviceRows = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "AuditLog" WHERE "action" = $1',
      [serviceAction],
    );
    expect(serviceRows.rows[0]?.count).toBe('0');

    // Documentation of the database boundary: the DB CHECK inspects only
    // top-level keys, so direct SQL can store a nested object. This is exactly
    // why the service allow-list must reject nested metadata before insert.
    const directId = await insertAuditLog(runtime, {
      organizationId: org.id,
      actorType: 'USER',
      actorUserId: user.id,
      action: databaseAction,
      targetType: 'AppUser',
      targetId: user.id,
      metadata: { user: { password: 'x' } },
    });
    const directRow = await runtime.query<{ metadata: unknown }>(
      'SELECT "metadata" FROM "AuditLog" WHERE "id" = $1',
      [directId],
    );
    expect(directRow.rows[0]?.metadata).toEqual({ user: { password: 'x' } });

    // The DB CHECK still rejects forbidden top-level keys.
    await expectDbError(
      () =>
        insertAuditLog(runtime, {
          organizationId: org.id,
          actorType: 'USER',
          actorUserId: user.id,
          action: databaseAction,
          targetType: 'AppUser',
          metadata: { password: 'x' },
        }),
      { code: '23514', constraint: 'AuditLog_metadata_valid_check' },
    );

    // The safe service path accepts flat, allow-listed metadata only.
    const accepted = await audit.record({
      context: {
        actorType: 'USER',
        organizationId: org.id,
        actorUserId: user.id,
      },
      action: serviceAction,
      targetType: 'AppUser',
      targetId: user.id,
      outcome: 'SUCCESS',
      metadata: { changedFields: ['displayName'], userId: user.id },
    });
    const acceptedRow = await runtime.query<{
      organizationId: string;
      actorType: string;
      actorUserId: string;
      actorPlatformAdminId: string | null;
      metadata: unknown;
    }>(
      `SELECT "organizationId", "actorType", "actorUserId",
              "actorPlatformAdminId", "metadata"
       FROM "AuditLog" WHERE "id" = $1`,
      [accepted.id],
    );
    expect(acceptedRow.rows[0]).toEqual({
      organizationId: org.id,
      actorType: 'USER',
      actorUserId: user.id,
      actorPlatformAdminId: null,
      metadata: { changedFields: ['displayName'], userId: user.id },
    });
  });

  it('appends USER, PLATFORM_ADMIN, and SYSTEM audit events with explicit scalar actor columns', async () => {
    const org = await createOrganization(runtime);
    const user = await createUser(runtime, { organizationId: org.id });
    const platformAdmin = await createPlatformAdmin(runtime);

    const userLog = await audit.record({
      context: {
        actorType: 'USER',
        organizationId: org.id,
        actorUserId: user.id,
      },
      action: 'access.audit_service.user',
      targetType: 'AppUser',
      targetId: user.id,
    });
    const platformLog = await audit.record({
      context: {
        actorType: 'PLATFORM_ADMIN',
        actorPlatformAdminId: platformAdmin.id,
        organizationId: org.id,
      },
      action: 'platform.audit_service.organization',
      targetType: 'Organization',
      targetId: org.id,
      metadata: { reasonCode: 'verification' },
    });
    const systemLog = await audit.record({
      context: { actorType: 'SYSTEM' },
      action: 'access.audit_service.system',
      targetType: 'system',
    });

    const rows = await runtime.query<{
      id: string;
      organizationId: string | null;
      actorType: string;
      actorUserId: string | null;
      actorPlatformAdminId: string | null;
      metadata: unknown;
    }>(
      `SELECT "id", "organizationId", "actorType", "actorUserId",
              "actorPlatformAdminId", "metadata"
       FROM "AuditLog"
       WHERE "id" = ANY($1::uuid[])`,
      [[userLog.id, platformLog.id, systemLog.id]],
    );
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    expect(byId.get(userLog.id)).toMatchObject({
      organizationId: org.id,
      actorType: 'USER',
      actorUserId: user.id,
      actorPlatformAdminId: null,
      metadata: {},
    });
    expect(byId.get(platformLog.id)).toMatchObject({
      organizationId: org.id,
      actorType: 'PLATFORM_ADMIN',
      actorUserId: null,
      actorPlatformAdminId: platformAdmin.id,
      metadata: { reasonCode: 'verification' },
    });
    expect(byId.get(systemLog.id)).toMatchObject({
      organizationId: null,
      actorType: 'SYSTEM',
      actorUserId: null,
      actorPlatformAdminId: null,
      metadata: {},
    });
  });
});
