import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { verifyPassword } from './password.js';

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_DURATION_SECONDS = 15 * 60;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidCredentialsError extends Error {
  constructor() {
    super('Invalid credentials');
    this.name = 'InvalidCredentialsError';
  }
}

export interface AuthenticateInput {
  organizationSlug: string;
  email: string;
  password: string;
}

export interface AuthenticatedPrincipal {
  userId: string;
  organizationId: string;
  organizationSlug: string;
  email: string;
  permissions: string[];
}

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Authenticates an organization user. Only ACTIVE users in ACTIVE
   * organizations can authenticate. Every rejection returns the same generic
   * error so callers cannot distinguish unknown organizations/users, inactive
   * accounts, locked accounts, or bad passwords.
   */
  async authenticate(
    input: AuthenticateInput,
  ): Promise<AuthenticatedPrincipal> {
    const slug = input.organizationSlug.trim();
    const email = input.email.trim().toLowerCase();

    const organization = slug
      ? await this.prisma.organization.findUnique({
          where: { slug },
          select: { id: true, slug: true, status: true },
        })
      : null;

    if (!organization || organization.status !== 'ACTIVE') {
      throw new InvalidCredentialsError();
    }

    const user = await this.prisma.appUser.findUnique({
      where: {
        organizationId_email: {
          organizationId: organization.id,
          email,
        },
      },
      select: {
        id: true,
        organizationId: true,
        email: true,
        passwordHash: true,
        status: true,
        lockedUntil: true,
      },
    });

    if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
      throw new InvalidCredentialsError();
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new InvalidCredentialsError();
    }

    const passwordValid = await verifyPassword(
      user.passwordHash,
      input.password,
    );
    if (!passwordValid) {
      await this.prisma.$executeRaw`
        UPDATE "AppUser"
        SET "failedLoginAttempts" = "failedLoginAttempts" + 1,
            "lockedUntil" = CASE
              WHEN "failedLoginAttempts" + 1 >= ${MAX_FAILED_LOGIN_ATTEMPTS}
                THEN clock_timestamp() + (${LOCKOUT_DURATION_SECONDS} * interval '1 second')
              ELSE "lockedUntil"
            END,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${user.id}::uuid
      `;
      throw new InvalidCredentialsError();
    }

    await this.prisma.appUser.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });

    const permissions = await this.getEffectivePermissions(
      organization.id,
      user.id,
    );

    return {
      userId: user.id,
      organizationId: organization.id,
      organizationSlug: organization.slug,
      email: user.email,
      permissions,
    };
  }

  /**
   * Returns the sorted, distinct effective permission codes for a user.
   * Returns an empty list unless both the user and its organization are ACTIVE.
   */
  async getEffectivePermissions(
    organizationId: string,
    userId: string,
  ): Promise<string[]> {
    if (!UUID_PATTERN.test(organizationId) || !UUID_PATTERN.test(userId)) {
      return [];
    }

    const rows = await this.prisma.$queryRaw<Array<{ permissionCode: string }>>`
      SELECT DISTINCT rp."permissionCode"
      FROM "AppUser" u
      JOIN "Organization" o
        ON o."id" = u."organizationId"
      JOIN "UserRole" ur
        ON ur."organizationId" = u."organizationId"
       AND ur."userId" = u."id"
      JOIN "Role" r
        ON r."organizationId" = ur."organizationId"
       AND r."id" = ur."roleId"
      JOIN "RolePermission" rp
        ON rp."organizationId" = r."organizationId"
       AND rp."roleId" = r."id"
      WHERE u."organizationId" = ${organizationId}::uuid
        AND u."id" = ${userId}::uuid
        AND u."status" = 'ACTIVE'
        AND o."status" = 'ACTIVE'
      ORDER BY rp."permissionCode" ASC
    `;

    return rows.map((row) => row.permissionCode);
  }
}
