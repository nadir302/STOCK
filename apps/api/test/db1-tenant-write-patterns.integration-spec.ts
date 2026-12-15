import type { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createDepartment,
  createOrganization,
  createRuntimePool,
  createSite,
  createUser,
  shortId,
} from './helpers/db.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';

/**
 * ADR-0004 / engineering rule: tenant-scoped writes use scalar composite keys
 * with organizationId only from authenticated context. Nested relation
 * connects are forbidden because Prisma populates shared tenant scalar columns
 * from the connected record. This spec demonstrates both sides against real
 * PostgreSQL with the real generated Prisma client.
 */

/**
 * The Prisma client wraps PostgreSQL foreign-key violations (SQLSTATE 23503)
 * as PrismaClientKnownRequestError P2003. Raw SQL tests assert the raw
 * SQLSTATE; generated-client writes assert the wrapped error while the tests
 * below still verify the rejected row was not persisted.
 */
async function expectPrismaForeignKeyViolation(
  operation: () => Promise<unknown>,
): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe('P2003');
}
describe('DB-1 tenant-scoped write patterns - unsafe nested connect vs safe scalar keys (integration)', () => {
  let runtime: Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    runtime = createRuntimePool();
    const url = new URL(process.env.TEST_DATABASE_URL ?? '');
    url.searchParams.delete('schema');
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.toString() }),
    });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await runtime.end();
  });

  async function setupTwoTenants(): Promise<{
    orgA: { id: string; slug: string };
    orgB: { id: string; slug: string };
    siteA: { id: string };
    siteB: { id: string };
    userA: { id: string; email: string };
    userB: { id: string; email: string };
    rootA: { id: string };
    deptB: { id: string };
  }> {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const siteA = await createSite(runtime, orgA.id);
    const siteB = await createSite(runtime, orgB.id);
    const userA = await createUser(runtime, {
      organizationId: orgA.id,
      status: 'INVITED',
    });
    const userB = await createUser(runtime, {
      organizationId: orgB.id,
      status: 'INVITED',
    });
    const rootA = await createDepartment(runtime, {
      organizationId: orgA.id,
      siteId: siteA.id,
    });
    const deptB = await createDepartment(runtime, {
      organizationId: orgB.id,
      siteId: siteB.id,
    });
    return { orgA, orgB, siteA, siteB, userA, userB, rootA, deptB };
  }

  it('demonstrates the unsafe nested-connect pattern moves a write to the connected relation tenant', async () => {
    const { orgA, orgB, siteA, siteB, userA, userB, rootA, deptB } =
      await setupTwoTenants();

    // Authenticated context is organization A (site A / user A). The nested
    // writes below are what the rule forbids.
    const unsafeDepartmentCode = `UNSAFE_${shortId()}`;
    const unsafeDepartment = await prisma.department.create({
      data: {
        code: unsafeDepartmentCode,
        name: 'Unsafe nested parent connect',
        // Both connects are supplied; Prisma still takes organizationId and
        // siteId from the connected parent, which belongs to organization B.
        site: {
          connect: {
            organizationId_id: { organizationId: orgA.id, id: siteA.id },
          },
        },
        parent: {
          connect: {
            organizationId_siteId_id: {
              organizationId: orgB.id,
              siteId: siteB.id,
              id: deptB.id,
            },
          },
        },
      },
    });
    expect(unsafeDepartment.organizationId).toBe(orgB.id);
    expect(unsafeDepartment.siteId).toBe(siteB.id);
    expect(unsafeDepartment.parentDepartmentId).toBe(deptB.id);
    expect(unsafeDepartment.organizationId).not.toBe(orgA.id);

    const unsafeAuditAction = `access.unsafe_nested.${shortId().toLowerCase()}`;
    const unsafeAudit = await prisma.auditLog.create({
      data: {
        actorType: 'USER',
        action: unsafeAuditAction,
        targetType: 'AppUser',
        // Authenticated tenant A is connected explicitly, but the nested actor
        // connect (organization B's user) overwrites organizationId to B.
        organization: { connect: { id: orgA.id } },
        actorUser: {
          connect: {
            organizationId_id: {
              organizationId: orgB.id,
              id: userB.id,
            },
          },
        },
      },
    });
    expect(unsafeAudit.organizationId).toBe(orgB.id);
    expect(unsafeAudit.actorUserId).toBe(userB.id);
    expect(unsafeAudit.organizationId).not.toBe(orgA.id);

    const persisted = await runtime.query<{
      organizationId: string;
      siteId: string;
    }>(
      `SELECT "organizationId", "siteId" FROM "Department" WHERE "id" = $1`,
      [unsafeDepartment.id],
    );
    expect(persisted.rows[0]).toEqual({
      organizationId: orgB.id,
      siteId: siteB.id,
    });
    expect(rootA.id).toBeTruthy();
    expect(userA.id).toBeTruthy();
  });

  it('demonstrates the safe scalar pattern keeps the authenticated tenant and rejects cross-tenant scalar keys', async () => {
    const { orgA, orgB, siteA, siteB, userA, userB, rootA, deptB } =
      await setupTwoTenants();

    // Safe: explicit scalar composite keys from authenticated context.
    const safeDepartmentCode = `SAFE_${shortId()}`;
    const safeDepartment = await prisma.department.create({
      data: {
        organizationId: orgA.id,
        siteId: siteA.id,
        parentDepartmentId: rootA.id,
        code: safeDepartmentCode,
        name: 'Safe scalar department',
      },
    });
    expect(safeDepartment.organizationId).toBe(orgA.id);
    expect(safeDepartment.siteId).toBe(siteA.id);
    expect(safeDepartment.parentDepartmentId).toBe(rootA.id);

    const safeAuditAction = `access.safe_scalar.${shortId().toLowerCase()}`;
    const safeAudit = await prisma.auditLog.create({
      data: {
        organizationId: orgA.id,
        actorType: 'USER',
        actorUserId: userA.id,
        action: safeAuditAction,
        targetType: 'AppUser',
        targetId: userA.id,
        metadata: {},
      },
    });
    expect(safeAudit.organizationId).toBe(orgA.id);
    expect(safeAudit.actorUserId).toBe(userA.id);

    // Safe scalar writes with another tenant's key fail closed at the composite
    // FK and leave no partial row.
    const rejectedDepartmentCode = `BADSAFE_${shortId()}`;
    await expectPrismaForeignKeyViolation(() =>
      prisma.department.create({
        data: {
          organizationId: orgA.id,
          siteId: siteA.id,
          parentDepartmentId: deptB.id,
          code: rejectedDepartmentCode,
          name: 'Cross-tenant scalar parent',
        },
      }),
    );
    const rejectedDepartmentCount = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "Department" WHERE "code" = $1',
      [rejectedDepartmentCode],
    );
    expect(rejectedDepartmentCount.rows[0]?.count).toBe('0');

    const rejectedAuditAction = `access.bad_scalar.${shortId().toLowerCase()}`;
    await expectPrismaForeignKeyViolation(() =>
      prisma.auditLog.create({
        data: {
          organizationId: orgA.id,
          actorType: 'USER',
          actorUserId: userB.id,
          action: rejectedAuditAction,
          targetType: 'AppUser',
          metadata: {},
        },
      }),
    );
    const rejectedAuditCount = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "AuditLog" WHERE "action" = $1',
      [rejectedAuditAction],
    );
    expect(rejectedAuditCount.rows[0]?.count).toBe('0');

    // Organization-scoped read of the safe row sees only tenant A's data.
    const loaded = await prisma.department.findMany({
      where: { organizationId: orgB.id, id: safeDepartment.id },
    });
    expect(loaded).toHaveLength(0);
    expect(orgB.id).not.toBe(orgA.id);
    expect(siteB.id).toBeTruthy();
    expect(userB.id).toBeTruthy();
  });
});
