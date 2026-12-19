import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import {
  AccessService,
  InvalidCredentialsError,
} from '../src/access/access.service.js';
import { hashPassword } from '../src/access/password.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  assignRole,
  createOrganization,
  createPlatformAdmin,
  createRole,
  createRuntimePool,
  createUser,
  getCatalogPermissionCodes,
  uniqueSlug,
} from './helpers/db.js';

describe('DB-1 access policy service (integration)', () => {
  let app: INestApplication;
  let access: AccessService;
  let prisma: PrismaService;
  let runtime: Pool;

  const activePassword = 'Correct-Horse-Staple-7';
  const otherPassword = 'Different-Password-9';
  let activePasswordHash: string;
  let otherPasswordHash: string;

  beforeAll(async () => {
    runtime = createRuntimePool();
    activePasswordHash = await hashPassword(activePassword);
    otherPasswordHash = await hashPassword(otherPassword);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    access = app.get(AccessService);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    await runtime.end();
  });

  async function createAdminContext(
    options: {
      organizationStatus?: 'ACTIVE' | 'SUSPENDED';
      userStatus?: 'INVITED' | 'SUSPENDED' | 'DEACTIVATED' | 'ACTIVE';
      passwordHash?: string | null;
    } = {},
  ): Promise<{
    org: { id: string; slug: string };
    user: { id: string; email: string };
    adminRole: { id: string; code: string };
  }> {
    const org = await createOrganization(runtime, {
      status: options.organizationStatus ?? 'ACTIVE',
    });
    const adminRole = await createRole(runtime, org.id, {
      code: 'ORG_ADMIN',
      isSystemRole: true,
    });
    const userStatus = options.userStatus ?? 'ACTIVE';
    const user = await createUser(runtime, {
      organizationId: org.id,
      status: userStatus,
      passwordHash:
        options.passwordHash !== undefined
          ? options.passwordHash
          : userStatus === 'INVITED'
            ? null
            : activePasswordHash,
    });
    await assignRole(runtime, org.id, user.id, adminRole.id);
    return { org, user, adminRole };
  }

  it('authenticates an ACTIVE user in an ACTIVE organization and returns its effective permissions', async () => {
    const { org, user } = await createAdminContext();

    const principal = await access.authenticate({
      organizationSlug: org.slug,
      email: `  ${user.email.toUpperCase()}  `,
      password: activePassword,
    });

    expect(principal).toMatchObject({
      userId: user.id,
      organizationId: org.id,
      organizationSlug: org.slug,
      email: user.email,
    });
    expect(principal.permissions).toEqual(
      await getCatalogPermissionCodes(runtime),
    );

    const row = await runtime.query<{
      lastLoginAt: Date | null;
      failedLoginAttempts: number;
      lockedUntil: Date | null;
    }>(
      'SELECT "lastLoginAt", "failedLoginAttempts", "lockedUntil" FROM "AppUser" WHERE "id" = $1',
      [user.id],
    );
    expect(row.rows[0]?.lastLoginAt).not.toBeNull();
    expect(row.rows[0]?.failedLoginAttempts).toBe(0);
    expect(row.rows[0]?.lockedUntil).toBeNull();

    expect(await access.getEffectivePermissions(org.id, user.id)).toEqual(
      principal.permissions,
    );
  });

  it('returns a generic failure for wrong passwords, unknown organizations, and unknown users', async () => {
    const { org, user } = await createAdminContext();

    await expect(
      access.authenticate({
        organizationSlug: org.slug,
        email: user.email,
        password: 'wrong-password',
      }),
    ).rejects.toThrow('Invalid credentials');

    const afterFailure = await runtime.query<{ failedLoginAttempts: number }>(
      'SELECT "failedLoginAttempts" FROM "AppUser" WHERE "id" = $1',
      [user.id],
    );
    expect(afterFailure.rows[0]?.failedLoginAttempts).toBe(1);

    for (const input of [
      { organizationSlug: 'missing-org-slug', email: user.email, password: activePassword },
      { organizationSlug: org.slug, email: 'missing@example.test', password: activePassword },
      { organizationSlug: '', email: user.email, password: activePassword },
    ]) {
      await expect(access.authenticate(input)).rejects.toThrow(
        'Invalid credentials',
      );
    }
  });

  it('scopes email identities and effective permissions to the organization', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const sharedEmail = `shared-${Date.now()}@example.test`;

    const adminRoleA = await createRole(runtime, orgA.id, {
      code: 'ORG_ADMIN',
      isSystemRole: true,
    });
    const userA = await createUser(runtime, {
      organizationId: orgA.id,
      email: sharedEmail,
      passwordHash: activePasswordHash,
    });
    await assignRole(runtime, orgA.id, userA.id, adminRoleA.id);

    const customRoleB = await createRole(runtime, orgB.id);
    await runtime.query(
      `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
       VALUES ($1, $2, 'roles.read'), ($1, $2, 'audit.read')`,
      [orgB.id, customRoleB.id],
    );
    const userB = await createUser(runtime, {
      organizationId: orgB.id,
      email: sharedEmail,
      passwordHash: otherPasswordHash,
    });
    await assignRole(runtime, orgB.id, userB.id, customRoleB.id);

    const principalA = await access.authenticate({
      organizationSlug: orgA.slug,
      email: sharedEmail,
      password: activePassword,
    });
    expect(principalA.permissions).toEqual(
      await getCatalogPermissionCodes(runtime),
    );
    expect(principalA.permissions).toContain('audit.read');

    const principalB = await access.authenticate({
      organizationSlug: orgB.slug,
      email: sharedEmail,
      password: otherPassword,
    });
    expect(principalB.permissions).toEqual(['audit.read', 'roles.read']);

    // A's password does not work for B and vice versa.
    await expect(
      access.authenticate({
        organizationSlug: orgB.slug,
        email: sharedEmail,
        password: activePassword,
      }),
    ).rejects.toThrow('Invalid credentials');
    await expect(
      access.authenticate({
        organizationSlug: orgA.slug,
        email: sharedEmail,
        password: otherPassword,
      }),
    ).rejects.toThrow('Invalid credentials');

    // Effective permissions are keyed by both organization and user.
    expect(await access.getEffectivePermissions(orgA.id, userB.id)).toEqual([]);
    expect(await access.getEffectivePermissions(orgB.id, userA.id)).toEqual([]);
    expect(await access.getEffectivePermissions(orgA.id, 'not-a-uuid')).toEqual(
      [],
    );
    expect(await access.getEffectivePermissions('not-a-uuid', userA.id)).toEqual(
      [],
    );
  });

  it('denies authentication and effective permissions for users of a SUSPENDED organization', async () => {
    const { org, user } = await createAdminContext({
      organizationStatus: 'SUSPENDED',
    });

    await expect(
      access.authenticate({
        organizationSlug: org.slug,
        email: user.email,
        password: activePassword,
      }),
    ).rejects.toThrow('Invalid credentials');
    expect(await access.getEffectivePermissions(org.id, user.id)).toEqual([]);

    // Reactivating the organization restores access; the denial was due to status.
    await runtime.query(
      'UPDATE "Organization" SET "status" = \'ACTIVE\' WHERE "id" = $1',
      [org.id],
    );
    const principal = await access.authenticate({
      organizationSlug: org.slug,
      email: user.email,
      password: activePassword,
    });
    expect(principal.userId).toBe(user.id);
    expect(principal.permissions.length).toBeGreaterThan(0);

    // Suspending again immediately removes effective permissions.
    await runtime.query(
      'UPDATE "Organization" SET "status" = \'SUSPENDED\' WHERE "id" = $1',
      [org.id],
    );
    expect(await access.getEffectivePermissions(org.id, user.id)).toEqual([]);
  });

  it('denies INVITED, SUSPENDED, and DEACTIVATED users authentication and effective permissions', async () => {
    for (const status of ['INVITED', 'SUSPENDED', 'DEACTIVATED'] as const) {
      const { org, user } = await createAdminContext({
        organizationStatus: 'ACTIVE',
        userStatus: status,
      });

      expect(await access.getEffectivePermissions(org.id, user.id)).toEqual([]);
      await expect(
        access.authenticate({
          organizationSlug: org.slug,
          email: user.email,
          password: activePassword,
        }),
      ).rejects.toThrow('Invalid credentials');
    }
  });

  it('locks out an account after five failed attempts without changing account status', async () => {
    const { org, user } = await createAdminContext();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        access.authenticate({
          organizationSlug: org.slug,
          email: user.email,
          password: `wrong-password-${attempt}`,
        }),
      ).rejects.toBeInstanceOf(Error);
    }

    const locked = await runtime.query<{
      status: string;
      failedLoginAttempts: number;
      lockedUntil: Date | null;
    }>(
      'SELECT "status", "failedLoginAttempts", "lockedUntil" FROM "AppUser" WHERE "id" = $1',
      [user.id],
    );
    expect(locked.rows[0]?.status).toBe('ACTIVE');
    expect(locked.rows[0]?.failedLoginAttempts).toBe(5);
    expect(locked.rows[0]?.lockedUntil).not.toBeNull();

    await expect(
      access.authenticate({
        organizationSlug: org.slug,
        email: user.email,
        password: activePassword,
      }),
    ).rejects.toThrow('Invalid credentials');

    // Simulate lockout expiry; a successful login clears the failure state.
    await runtime.query(
      'UPDATE "AppUser" SET "lockedUntil" = clock_timestamp() - interval \'1 minute\' WHERE "id" = $1',
      [user.id],
    );
    const principal = await access.authenticate({
      organizationSlug: org.slug,
      email: user.email,
      password: activePassword,
    });
    expect(principal.userId).toBe(user.id);

    const reset = await runtime.query<{
      failedLoginAttempts: number;
      lockedUntil: Date | null;
    }>(
      'SELECT "failedLoginAttempts", "lockedUntil" FROM "AppUser" WHERE "id" = $1',
      [user.id],
    );
    expect(reset.rows[0]).toEqual({
      failedLoginAttempts: 0,
      lockedUntil: null,
    });
  });

  it('rejects tenant authentication for a PlatformAdmin identity', async () => {
    const org = await createOrganization(runtime);
    const platformEmail = `platform-${Date.now()}@example.test`;
    await createPlatformAdmin(runtime, {
      email: platformEmail,
      passwordHash: activePasswordHash,
    });

    await expect(
      access.authenticate({
        organizationSlug: org.slug,
        email: platformEmail,
        password: activePassword,
      }),
    ).rejects.toEqual(new InvalidCredentialsError());
  });

  it('provisions an organization with settings and a fully granted ORG_ADMIN role in one transaction', async () => {
    const slug = uniqueSlug('provisioned');

    // ADR-0004: tenant-owned writes set explicit scalar keys and do not use
    // nested creates/connects for tenant relations.
    const provisioned = await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.create({
        data: {
          name: 'Provisioned Organization',
          slug,
        },
      });
      const settings = await tx.organizationSettings.create({
        data: { organizationId: organization.id },
      });
      const adminRole = await tx.role.create({
        data: {
          organizationId: organization.id,
          code: 'ORG_ADMIN',
          name: 'Organization Administrator',
          description: 'System role with every tenant permission',
          isSystemRole: true,
        },
      });
      return { organization, settings, adminRole };
    });

    expect(provisioned.settings.organizationId).toBe(
      provisioned.organization.id,
    );
    expect(provisioned.adminRole.isSystemRole).toBe(true);
    expect(provisioned.adminRole.code).toBe('ORG_ADMIN');

    const grants = await prisma.rolePermission.findMany({
      where: {
        organizationId: provisioned.organization.id,
        roleId: provisioned.adminRole.id,
      },
      select: { permissionCode: true },
      orderBy: { permissionCode: 'asc' },
    });
    expect(grants.map((grant) => grant.permissionCode)).toEqual(
      await getCatalogPermissionCodes(runtime),
    );
  });
});
