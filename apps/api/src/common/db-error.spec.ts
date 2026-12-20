import { mapDbErrorToAppError } from './db-error.js';
import { AppError } from './errors.js';

describe('mapDbErrorToAppError (contract)', () => {
  const constraintCases = [
    { constraint: 'idempotency_payload_mismatch', expectedCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH', expectedStatus: 409 },
    { constraint: 'idempotency_actor_mismatch', expectedCode: 'IDEMPOTENCY_ACTOR_MISMATCH', expectedStatus: 409 },
    { constraint: 'idempotency_record_inconsistent', expectedCode: 'CONFLICT', expectedStatus: 409 },
    { constraint: 'session_revocation_params_required', expectedCode: 'BAD_REQUEST', expectedStatus: 400 },
    { constraint: 'session_revocation_expiry_past', expectedCode: 'BAD_REQUEST', expectedStatus: 400 },
    { constraint: 'session_revocation_expiry_too_far', expectedCode: 'BAD_REQUEST', expectedStatus: 400 },
    { constraint: 'session_revocation_user_org_mismatch', expectedCode: 'FORBIDDEN', expectedStatus: 403 },
    { constraint: 'grn_reversal_exceeded', expectedCode: 'INVALID_STATE_TRANSITION', expectedStatus: 409 },
    { constraint: 'PurchaseOrderLine_returned_within_received_check', expectedCode: 'INVALID_STATE_TRANSITION', expectedStatus: 409 },
  ] as const;

  it.each(constraintCases)('maps constraint $constraint -> $expectedCode', ({ constraint, expectedCode, expectedStatus }) => {
    const err = mapDbErrorToAppError({ constraint, code: '23514', message: 'db constraint' });
    expect(err).toBeInstanceOf(AppError);
    expect(err?.code).toBe(expectedCode);
    expect(err?.status).toBe(expectedStatus);
  });

  it('maps 23514 idempotency payload mismatch when constraint field is missing (pg adapter drops it)', () => {
    const err = mapDbErrorToAppError({
      meta: { driverAdapterError: { cause: { originalCode: '23514', originalMessage: 'idempotency key was already used with a different payload' } } },
    });
    expect(err?.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    expect(err?.status).toBe(409);
  });

  it('maps 23514 idempotency actor mismatch when constraint field is missing', () => {
    const err = mapDbErrorToAppError({
      meta: { driverAdapterError: { cause: { originalCode: '23514', originalMessage: 'idempotency key was already used by a different actor' } } },
    });
    expect(err?.code).toBe('IDEMPOTENCY_ACTOR_MISMATCH');
    expect(err?.status).toBe(409);
  });

  it('maps 23514 grn_reversal_exceeded when constraint field is missing but message contains marker', () => {
    const err = mapDbErrorToAppError({
      meta: { driverAdapterError: { cause: { originalCode: '23514', originalMessage: 'violates check constraint "grn_reversal_exceeded_check"' } } },
    });
    expect(err?.code).toBe('INVALID_STATE_TRANSITION');
    expect(err?.status).toBe(409);
  });

  it('maps unknown errors to INTERNAL_ERROR without leaking details', () => {
    const err = mapDbErrorToAppError(new Error('secret sql detail'));
    expect(err?.code).toBe('INTERNAL_ERROR');
    expect(err?.status).toBe(500);
  });
});
