export const ERROR_CODES = {
  VALIDATION_FAILED: { status: 400, code: 'VALIDATION_FAILED', message: 'Validation failed' },
  BAD_REQUEST: { status: 400, code: 'BAD_REQUEST', message: 'Invalid request' },
  UNAUTHORIZED: { status: 401, code: 'UNAUTHORIZED', message: 'Authentication required' },
  INVALID_CREDENTIALS: { status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' },
  INVALID_TOKEN: { status: 401, code: 'INVALID_TOKEN', message: 'Invalid token' },
  FORBIDDEN: { status: 403, code: 'FORBIDDEN', message: 'Forbidden' },
  RESOURCE_NOT_FOUND: { status: 404, code: 'RESOURCE_NOT_FOUND', message: 'Resource not found' },
  CONFLICT: { status: 409, code: 'CONFLICT', message: 'Conflict' },
  INVALID_STATE_TRANSITION: { status: 409, code: 'INVALID_STATE_TRANSITION', message: 'Invalid state transition' },
  IDEMPOTENCY_KEY_REQUIRED: { status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Idempotency-Key header is required' },
  IDEMPOTENCY_KEY_INVALID: { status: 400, code: 'IDEMPOTENCY_KEY_INVALID', message: 'Idempotency-Key header is invalid' },
  IDEMPOTENCY_PAYLOAD_MISMATCH: { status: 409, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH', message: 'Idempotency key was already used with a different payload' },
  IDEMPOTENCY_ACTOR_MISMATCH: { status: 409, code: 'IDEMPOTENCY_ACTOR_MISMATCH', message: 'Idempotency key was already used by a different actor' },
  IDEMPOTENCY_IN_PROGRESS: { status: 409, code: 'IDEMPOTENCY_IN_PROGRESS', message: 'A request with this idempotency key is already in progress' },
  RATE_LIMITED: { status: 429, code: 'RATE_LIMITED', message: 'Too many requests' },
  SERVICE_UNAVAILABLE: { status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' },
  INTERNAL_ERROR: { status: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export type ErrorDetails = Record<string, unknown> | Array<Record<string, unknown>>;

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ErrorDetails;
  readonly expose: boolean;

  constructor(code: ErrorCode, opts?: { message?: string; details?: ErrorDetails; cause?: unknown; expose?: boolean }) {
    const def = ERROR_CODES[code];
    super(opts?.message ?? def.message);
    this.name = 'AppError';
    this.status = def.status;
    this.code = def.code;
    this.details = opts?.details;
    this.expose = opts?.expose ?? (this.status < 500);
    if (opts?.cause !== undefined) (this as any).cause = opts.cause;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
