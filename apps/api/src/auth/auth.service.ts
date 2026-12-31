import { Injectable } from '@nestjs/common';
import { AccessService, InvalidCredentialsError } from '../access/access.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from './auth.types.js';
import { AuthTokenService } from './auth-token.service.js';
import { AppError } from '../common/errors.js';
import { hashPassword } from '../access/password.js';
import { WORKSPACE_ROLE_TEMPLATES } from '../access/workspace-roles.js';
import { mapDbError } from '../common/db-error.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly access: AccessService,
    private readonly tokens: AuthTokenService,
    private readonly prisma: PrismaService,
  ) {}

  async login(input: { organizationSlug: string; email: string; password: string }) {
    try {
      const principal = await this.access.authenticate(input);
      const token = this.tokens.sign({
        userId: principal.userId,
        organizationId: principal.organizationId,
        email: principal.email,
      });
      return {
        accessToken: token.accessToken,
        tokenType: 'Bearer' as const,
        expiresInSeconds: token.expiresInSeconds,
        user: principal,
      };
    } catch (error) {
      if (error instanceof InvalidCredentialsError) {
        throw new AppError('INVALID_CREDENTIALS');
      }
      throw error;
    }
  }

  async register(input: {
    organizationName: string;
    organizationSlug: string;
    displayName: string;
    email: string;
    password: string;
  }) {
    const organizationName = input.organizationName.trim();
    const organizationSlug = input.organizationSlug.trim().toLowerCase();
    const displayName = input.displayName.trim();
    const email = input.email.trim().toLowerCase();
    if (!organizationName || !organizationSlug || !displayName || !email || input.password.length < 8) {
      throw new AppError('VALIDATION_FAILED');
    }

    const passwordHash = await hashPassword(input.password);
    try {
      await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.create({
          data: { name: organizationName, slug: organizationSlug },
        });
        await tx.organizationSettings.create({
          data: { organizationId: organization.id },
        });
        const role = await tx.role.create({
          data: {
            organizationId: organization.id,
            code: 'ORG_ADMIN',
            name: 'Organization administrator',
            description: 'Full access to the organization workspace',
            isSystemRole: true,
          },
        });
        const user = await tx.appUser.create({
          data: {
            organizationId: organization.id,
            email,
            passwordHash,
            displayName,
            status: 'ACTIVE',
          },
        });
        await tx.userRole.create({
          data: {
            organizationId: organization.id,
            userId: user.id,
            roleId: role.id,
          },
        });
        for (const template of WORKSPACE_ROLE_TEMPLATES) {
          const workspaceRole = await tx.role.create({
            data: {
              organizationId: organization.id,
              code: template.code,
              name: template.name,
              description: template.description,
              isSystemRole: false,
            },
          });
          await tx.rolePermission.createMany({
            data: template.permissions.map((permissionCode) => ({
              organizationId: organization.id,
              roleId: workspaceRole.id,
              permissionCode,
            })),
            skipDuplicates: true,
          });
        }
      });
    } catch (error) {
      mapDbError(error);
    }

    return this.login({ organizationSlug, email, password: input.password });
  }

  async logout(user: RequestUser): Promise<void> {
    await this.prisma.$executeRaw`
      SELECT api."revoke_session"(
        ${user.tokenJti}::uuid,
        ${user.userId}::uuid,
        ${user.organizationId}::uuid,
        ${user.tokenExpiresAt}::timestamptz
      )
    `;
  }
}
