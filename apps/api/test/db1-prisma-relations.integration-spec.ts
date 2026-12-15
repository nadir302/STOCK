import type { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createDepartment,
  createOrganization,
  createPlatformAdmin,
  createRuntimePool,
  createSite,
  createUser,
  shortId,
} from './helpers/db.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

describe('DB-1 generated Prisma client composite relations (integration)', () => {
  let runtime: Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    runtime = createRuntimePool();
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('DATABASE_URL must point to the test DB');
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl }),
    });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await runtime.end();
  });

  it('creates with scalar keys and reads the optional Department parent composite relation through the generated client', async () => {
    const org = await createOrganization(runtime);
    const otherOrg = await createOrganization(runtime);
    const site = await createSite(runtime, org.id);
    const otherSite = await createSite(runtime, otherOrg.id);

    // ADR-0004: writes use explicit scalar composite keys; composite
    // relations are exercised on reads via include.
    const root = await prisma.department.create({
      data: {
        organizationId: org.id,
        siteId: site.id,
        code: `ROOT_${shortId()}`,
        name: 'Root department',
      },
    });
    expect(root.parentDepartmentId).toBeNull();

    const childCode = `CHILD_${shortId()}`;
    const child = await prisma.department.create({
      data: {
        organizationId: org.id,
        siteId: site.id,
        parentDepartmentId: root.id,
        code: childCode,
        name: 'Child department',
      },
      include: { parent: true },
    });
    expect(child.parentDepartmentId).toBe(root.id);
    expect(child.parent?.id).toBe(root.id);
    expect(child.parent?.organizationId).toBe(org.id);
    expect(child.parent?.siteId).toBe(site.id);

    const grandchild = await prisma.department.create({
      data: {
        organizationId: org.id,
        siteId: site.id,
        parentDepartmentId: child.id,
        code: `GRAND_${shortId()}`,
        name: 'Grandchild department',
      },
      include: { parent: { include: { parent: true } } },
    });
    expect(grandchild.parent?.id).toBe(child.id);
    expect(grandchild.parent?.parent?.id).toBe(root.id);

    const loadedRoot = await prisma.department.findUniqueOrThrow({
      where: { id: root.id },
      include: { parent: true, children: { include: { children: true } } },
    });
    expect(loadedRoot.parent).toBeNull();
    expect(loadedRoot.children.map((department) => department.id)).toEqual([
      child.id,
    ]);
    expect(
      loadedRoot.children[0]?.children.map((department) => department.id),
    ).toEqual([grandchild.id]);

    const unparented = await prisma.department.create({
      data: {
        organizationId: org.id,
        siteId: site.id,
        code: `ROOT2_${shortId()}`,
        name: 'Second root',
      },
    });
    const reparented = await prisma.department.update({
      where: {
        organizationId_id: { organizationId: org.id, id: unparented.id },
      },
      data: { parentDepartmentId: root.id },
      include: { parent: true },
    });
    expect(reparented.parentDepartmentId).toBe(root.id);
    expect(reparented.parent?.id).toBe(root.id);

    // A scalar unchecked create that tries to link a parent from another
    // organization/site is rejected by the composite foreign key. (Nested
    // Prisma connects populate the shared organizationId/siteId fields from the
    // connected parent, so the negative path is exercised with explicit scalar
    // keys here; raw-SQL cross-tenant negatives are covered in the integrity
    // spec.)
    const otherDepartment = await createDepartment(runtime, {
      organizationId: otherOrg.id,
      siteId: otherSite.id,
    });
    const rejectedCode = `BAD_${shortId()}`;
    await expect(
      prisma.department.create({
        data: {
          organizationId: org.id,
          siteId: site.id,
          parentDepartmentId: otherDepartment.id,
          code: rejectedCode,
          name: 'Cross-tenant parent',
        },
      }),
    ).rejects.toThrow();

    const rejectedCount = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "Department" WHERE "code" = $1',
      [rejectedCode],
    );
    expect(rejectedCount.rows[0]?.count).toBe('0');
  });

  it('creates with scalar keys and reads optional AuditLog actor composite relations through the generated client', async () => {
    const org = await createOrganization(runtime);
    const otherOrg = await createOrganization(runtime);
    const user = await createUser(runtime, { organizationId: org.id });
    const otherUser = await createUser(runtime, { organizationId: otherOrg.id });
    const platformAdmin = await createPlatformAdmin(runtime);

    // ADR-0004: explicit scalar actor columns; relation reads use include.
    const userAction = `access.prisma.user_${shortId().toLowerCase()}`;
    const userLog = await prisma.auditLog.create({
      data: {
        organizationId: org.id,
        actorType: 'USER',
        actorUserId: user.id,
        action: userAction,
        targetType: 'AppUser',
        targetId: user.id,
        metadata: { changedFields: ['displayName'] },
      },
      include: { organization: true, actorUser: true, actorPlatformAdmin: true },
    });
    expect(userLog.organizationId).toBe(org.id);
    expect(userLog.actorUserId).toBe(user.id);
    expect(userLog.actorPlatformAdminId).toBeNull();
    expect(userLog.organization?.id).toBe(org.id);
    expect(userLog.actorUser?.id).toBe(user.id);
    expect(userLog.actorUser?.organizationId).toBe(org.id);
    expect(userLog.actorPlatformAdmin).toBeNull();
    expect(userLog.metadata).toEqual({ changedFields: ['displayName'] });

    const platformAction = `platform.prisma.actor_${shortId().toLowerCase()}`;
    const platformLog = await prisma.auditLog.create({
      data: {
        organizationId: org.id,
        actorType: 'PLATFORM_ADMIN',
        actorPlatformAdminId: platformAdmin.id,
        action: platformAction,
        targetType: 'Organization',
        targetId: org.id,
        metadata: { reasonCode: 'verification' },
      },
      include: { organization: true, actorUser: true, actorPlatformAdmin: true },
    });
    expect(platformLog.organizationId).toBe(org.id);
    expect(platformLog.actorUserId).toBeNull();
    expect(platformLog.actorPlatformAdminId).toBe(platformAdmin.id);
    expect(platformLog.actorUser).toBeNull();
    expect(platformLog.actorPlatformAdmin?.id).toBe(platformAdmin.id);

    // SYSTEM events have no actor relation at all (optional relations omitted).
    const systemAction = `access.prisma.system_${shortId().toLowerCase()}`;
    const systemLog = await prisma.auditLog.create({
      data: {
        actorType: 'SYSTEM',
        action: systemAction,
        targetType: 'system',
        metadata: {},
      },
      include: { organization: true, actorUser: true, actorPlatformAdmin: true },
    });
    expect(systemLog.organizationId).toBeNull();
    expect(systemLog.actorUserId).toBeNull();
    expect(systemLog.actorPlatformAdminId).toBeNull();
    expect(systemLog.organization).toBeNull();
    expect(systemLog.actorUser).toBeNull();
    expect(systemLog.actorPlatformAdmin).toBeNull();

    const loadedLogs = await prisma.auditLog.findMany({
      where: { action: { in: [userAction, platformAction, systemAction] } },
      include: { actorUser: true, actorPlatformAdmin: true },
    });
    expect(loadedLogs).toHaveLength(3);
    const loadedByAction = new Map(
      loadedLogs.map((log) => [log.action, log]),
    );
    expect(loadedByAction.get(userAction)?.actorUser?.id).toBe(user.id);
    expect(loadedByAction.get(platformAction)?.actorPlatformAdmin?.id).toBe(
      platformAdmin.id,
    );
    expect(loadedByAction.get(systemAction)?.actorUser).toBeNull();
    expect(loadedByAction.get(systemAction)?.actorPlatformAdmin).toBeNull();

    // An unchecked create with explicit organizationId plus a cross-tenant
    // actorUserId is rejected by the composite foreign key and leaves no audit
    // row. (As with Department, a nested actorUser connect populates the shared
    // organizationId from the connected actor, so explicit scalar keys are used
    // to exercise the database rejection through the generated client.)
    const rejectedAction = `access.prisma.bad_${shortId().toLowerCase()}`;
    await expect(
      prisma.auditLog.create({
        data: {
          organizationId: org.id,
          actorType: 'USER',
          actorUserId: otherUser.id,
          action: rejectedAction,
          targetType: 'AppUser',
          metadata: {},
        },
      }),
    ).rejects.toThrow();

    const rejectedCount = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "AuditLog" WHERE "action" = $1',
      [rejectedAction],
    );
    expect(rejectedCount.rows[0]?.count).toBe('0');
  });
});
