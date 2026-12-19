import { Injectable, NestMiddleware } from '@nestjs/common';
import { AppError } from './errors.js';

const FORBIDDEN_BODY_FIELDS = new Set(['idempotencyKey', 'payloadHash']);

type Req = { method?: string; originalUrl?: string; url?: string; body?: any };
type Res = any;
type Next = () => void;

@Injectable()
export class RejectClientIdempotencyBodyMiddleware implements NestMiddleware {
  use(req: Req, _res: Res, next: Next) {
    if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH' && req.method !== 'DELETE') {
      return next();
    }
    const path = req.originalUrl || req.url || '';
    if (path.startsWith('/api/v1/auth/login') || path.startsWith('/api/v1/auth/logout')) {
      return next();
    }
    const body = req.body;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      for (const key of FORBIDDEN_BODY_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(body, key)) {
          throw new AppError('VALIDATION_FAILED', {
            message: `${key} must not be provided in request body; use Idempotency-Key header`,
            details: { field: key },
          });
        }
      }
    }
    next();
  }
}
