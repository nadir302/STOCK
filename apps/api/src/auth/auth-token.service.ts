import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { loadAppConfig } from '../config/env.js';

export interface AuthTokenPayload {
  sub: string;
  orgId: string;
  email: string;
  iat: number;
  exp: number;
  aud: string;
  iss: string;
  jti: string;
}

@Injectable()
export class AuthTokenService {
  private readonly secret: string;
  private readonly ttlSeconds: number;
  private readonly audience: string;
  private readonly issuer: string;

  constructor() {
    const config = loadAppConfig();
    this.secret = config.authTokenSecret;
    this.ttlSeconds = config.authTokenTtlSeconds;
    this.audience = config.authTokenAudience;
    this.issuer = config.authTokenIssuer;
  }

  sign(input: { userId: string; organizationId: string; email: string }): {
    accessToken: string;
    expiresInSeconds: number;
    jti: string;
  } {
    const now = Math.floor(Date.now() / 1000);
    const payload: AuthTokenPayload = {
      sub: input.userId,
      orgId: input.organizationId,
      email: input.email,
      iat: now,
      exp: now + this.ttlSeconds,
      aud: this.audience,
      iss: this.issuer,
      jti: randomUUID(),
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = this.signature(encoded);
    return { accessToken: `${encoded}.${sig}`, expiresInSeconds: this.ttlSeconds, jti: payload.jti };
  }

  verify(token: string): AuthTokenPayload {
    const [encoded, sig, extra] = token.split('.');
    if (!encoded || !sig || extra !== undefined) throw new UnauthorizedException('Invalid token');
    const expected = this.signature(encoded);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid token');
    }
    let payload: AuthTokenPayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AuthTokenPayload;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
    if (!this.isValidPayload(payload)) {
      throw new UnauthorizedException('Invalid token');
    }
    if (payload.aud !== this.audience || payload.iss !== this.issuer) {
      throw new UnauthorizedException('Invalid token');
    }
    if (payload.exp <= Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedException('Invalid token');
    }
    return payload;
  }

  private isValidPayload(payload: AuthTokenPayload): boolean {
    if (!payload || typeof payload !== 'object') return false;
    const requiredStrings = [payload.sub, payload.orgId, payload.email, payload.aud, payload.iss, payload.jti];
    if (requiredStrings.some((v) => typeof v !== 'string' || v.trim().length === 0)) return false;
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return false;
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return false;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuid.test(payload.sub) || !uuid.test(payload.orgId) || !uuid.test(payload.jti)) return false;
    return true;
  }

  private signature(encodedPayload: string): string {
    return createHmac('sha256', this.secret).update(encodedPayload).digest('base64url');
  }
}
