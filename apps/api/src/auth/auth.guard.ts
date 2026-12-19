import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { AccessService } from '../access/access.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { AuthTokenService } from './auth-token.service.js';
import type { RequestUser } from './auth.types.js';
import { AppError } from '../common/errors.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly tokens: AuthTokenService,
    private readonly access: AccessService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: RequestUser;
    }>();
    const header = request.headers['authorization'];
    const raw = Array.isArray(header) ? header[0] : header;
    if (!raw?.startsWith('Bearer ')) {
      throw new AppError('UNAUTHORIZED');
    }
    const token = raw.slice('Bearer '.length).trim();
    if (!token) throw new AppError('UNAUTHORIZED');

    let payload;
    try {
      payload = this.tokens.verify(token);
    } catch {
      throw new AppError('INVALID_TOKEN');
    }

    const revokedRows = await this.prisma.$queryRaw<Array<{ revoked: boolean }>>`
      SELECT api."is_session_revoked"(${payload.jti}::uuid) AS revoked
    `;
    if (revokedRows[0]?.revoked === true) {
      throw new AppError('INVALID_TOKEN');
    }

    const user = await this.prisma.appUser.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        status: true,
        organizationId: true,
        organization: { select: { slug: true, status: true } },
      },
    });
    if (
      !user ||
      user.organizationId !== payload.orgId ||
      payload.email.toLowerCase() !== user.email.toLowerCase() ||
      user.status !== 'ACTIVE' ||
      user.organization.status !== 'ACTIVE'
    ) {
      throw new AppError('INVALID_TOKEN');
    }
    const permissions = await this.access.getEffectivePermissions(user.organizationId, user.id);
    request.user = {
      userId: user.id,
      organizationId: user.organizationId,
      organizationSlug: user.organization.slug,
      email: user.email,
      permissions,
      tokenJti: payload.jti,
      tokenExpiresAt: new Date(payload.exp * 1000),
    };
    return true;
  }
}
