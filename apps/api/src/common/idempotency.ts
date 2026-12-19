import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { AppError } from './errors.js';

export const IDEMPOTENCY_REQUIRED_KEY = 'idempotency:required';
export const RequireIdempotency = () => SetMetadata(IDEMPOTENCY_REQUIRED_KEY, true);

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9:_\-.]{1,128}$/;

export function normalizeIdempotencyKey(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') {
    throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') throw new AppError('IDEMPOTENCY_KEY_INVALID');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH || !IDEMPOTENCY_KEY_RE.test(trimmed)) {
    throw new AppError('IDEMPOTENCY_KEY_INVALID');
  }
  return trimmed;
}

export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<{ headers?: Record<string, unknown> }>();
    return normalizeIdempotencyKey(req.headers?.['idempotency-key']);
  },
);
