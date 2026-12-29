import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { AppError } from './errors.js';
import { mapDbErrorToAppError } from './db-error.js';

type ErrorEnvelope = {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
};

function getRequestId(req: any): string | undefined {
  const rid = req?.requestId ?? req?.headers?.['x-request-id'];
  return typeof rid === 'string' && rid ? rid : undefined;
}

function envelope(code: string, message: string, requestId?: string, details?: unknown): ErrorEnvelope {
  const error: ErrorEnvelope['error'] = { code, message };
  if (details !== undefined) error.details = details;
  if (requestId) error.requestId = requestId;
  return { error };
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();
    const requestId = getRequestId(req);

    const mappedDb = mapDbErrorToAppError(exception);
    const err = mappedDb ?? exception;

    if (err instanceof AppError) {
      if (err.status >= 500) {
        this.logger.error(`[${requestId ?? '-'}] ${err.code}: ${err.message}`);
      }
      return res.status(err.status).json(envelope(err.code, err.message, requestId, err.details));
    }

    // Multer raises its own error class (not always wrapped by Nest) for
    // upload limit violations; never let these become a 500.
    const multerCode = typeof (err as any)?.code === 'string' ? String((err as any).code) : '';
    if (err instanceof HttpException) {
      const status = err.getStatus();
      if (status === HttpStatus.PAYLOAD_TOO_LARGE) {
        return res.status(HttpStatus.BAD_REQUEST).json(envelope('VALIDATION_FAILED', 'Uploaded file exceeds the 10 MB limit', requestId, { field: 'file' }));
      }
      const body = err.getResponse() as any;
      if (status === HttpStatus.BAD_REQUEST) {
        const details = Array.isArray(body?.message) ? { issues: body.message } : undefined;
        const message = Array.isArray(body?.message) ? 'Validation failed' : (typeof body?.message === 'string' ? body.message : 'Invalid request');
        const code = Array.isArray(body?.message) ? 'VALIDATION_FAILED' : 'BAD_REQUEST';
        return res.status(status).json(envelope(code, message, requestId, details));
      }
      if (status === HttpStatus.UNAUTHORIZED) {
        const msg = typeof body?.message === 'string' ? body.message : 'Authentication required';
        const code = msg.toLowerCase().includes('invalid credentials') ? 'INVALID_CREDENTIALS' : 'UNAUTHORIZED';
        return res.status(status).json(envelope(code, code === 'INVALID_CREDENTIALS' ? 'Invalid credentials' : 'Authentication required', requestId));
      }
      if (status === HttpStatus.FORBIDDEN) {
        return res.status(status).json(envelope('FORBIDDEN', 'Forbidden', requestId));
      }
      if (status === HttpStatus.NOT_FOUND) {
        return res.status(status).json(envelope('RESOURCE_NOT_FOUND', 'Resource not found', requestId));
      }
      if (status === HttpStatus.CONFLICT) {
        return res.status(status).json(envelope('CONFLICT', 'Conflict', requestId));
      }
      if (status === HttpStatus.TOO_MANY_REQUESTS) {
        return res.status(status).json(envelope('RATE_LIMITED', 'Too many requests', requestId));
      }
      if (status === HttpStatus.SERVICE_UNAVAILABLE) {
        return res.status(status).json(envelope('SERVICE_UNAVAILABLE', 'Service unavailable', requestId));
      }
      if (status >= 500) {
        this.logger.error(`[${requestId ?? '-'}] unexpected http ${status}`);
        return res.status(status).json(envelope('INTERNAL_ERROR', 'Internal server error', requestId));
      }
      const msg = typeof body?.message === 'string' ? body.message : 'Request failed';
      return res.status(status).json(envelope('BAD_REQUEST', msg, requestId));
    }

    if (multerCode.startsWith('LIMIT_')) {
      const message =
        multerCode === 'LIMIT_FILE_SIZE'
          ? 'Uploaded file exceeds the 10 MB limit'
          : 'Invalid file upload';
      return res.status(HttpStatus.BAD_REQUEST).json(envelope('VALIDATION_FAILED', message, requestId, { field: 'file' }));
    }

    this.logger.error(`[${requestId ?? '-'}] unhandled exception`, err instanceof Error ? err.stack : undefined);
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(envelope('INTERNAL_ERROR', 'Internal server error', requestId));
  }
}
