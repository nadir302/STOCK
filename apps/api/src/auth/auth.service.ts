import { Injectable } from '@nestjs/common';
import { AccessService, InvalidCredentialsError } from '../access/access.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from './auth.types.js';
import { AuthTokenService } from './auth-token.service.js';
import { AppError } from '../common/errors.js';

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
