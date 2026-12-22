import { HttpException } from '@nestjs/common';
import { AppError } from './errors.js';

type PgCause = {
  originalCode?: string;
  code?: string;
  originalMessage?: string;
  message?: string;
  detail?: string;
  constraint?: string;
};

type DbError = {
  code?: string;
  message?: string;
  constraint?: string;
  detail?: string;
  meta?: {
    code?: string;
    driverAdapterError?: { cause?: PgCause };
  };
};

const CONSTRAINT_MAP: Record<string, { code: any; message?: string }> = {
  idempotency_payload_mismatch: { code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' },
  idempotency_actor_mismatch: { code: 'IDEMPOTENCY_ACTOR_MISMATCH' },
  idempotency_record_inconsistent: { code: 'CONFLICT', message: 'Idempotency record state conflict' },
  session_revocation_params_required: { code: 'BAD_REQUEST' },
  session_revocation_expiry_past: { code: 'BAD_REQUEST' },
  session_revocation_expiry_too_far: { code: 'BAD_REQUEST' },
  session_revocation_user_org_mismatch: { code: 'FORBIDDEN' },
  grn_reversal_exceeded: { code: 'INVALID_STATE_TRANSITION' },
  PurchaseOrderLine_returned_within_received_check: { code: 'INVALID_STATE_TRANSITION' },
  production_cost_basis_missing: { code: 'CONFLICT', message: 'Product cost basis is required before production consumption' },
  production_cost_basis_invalid: { code: 'CONFLICT', message: 'Product cost basis is invalid for production consumption' },
  return_disposition_sod_violation: { code: 'CONFLICT', message: 'Inspector cannot approve return disposition' },
  return_disposition_exists: { code: 'CONFLICT' },
  return_disposition_status_invalid: { code: 'INVALID_STATE_TRANSITION' },
  return_disposition_return_not_posted: { code: 'INVALID_STATE_TRANSITION' },
  return_disposition_not_quarantined: { code: 'INVALID_STATE_TRANSITION' },
  return_disposition_line_not_posted: { code: 'INVALID_STATE_TRANSITION' },
  return_disposition_approval_invalid: { code: 'CONFLICT' },
  return_disposition_kind_invalid: { code: 'BAD_REQUEST' },
  return_disposition_immutable: { code: 'CONFLICT' },
  return_disposition_insufficient_stock: { code: 'CONFLICT' },
  quality_inspection_sod_violation: { code: 'CONFLICT', message: 'Inspector or recorder cannot approve quality inspection' },
  quality_inspection_exists: { code: 'CONFLICT' },
  quality_inspection_status_invalid: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_receipt_not_posted: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_no_quarantined_lines: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_not_quarantined: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_line_not_posted: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_line_mismatch: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_item_already_recorded: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_no_items: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_incomplete: { code: 'INVALID_STATE_TRANSITION' },
  quality_inspection_approval_invalid: { code: 'CONFLICT' },
  quality_inspection_immutable: { code: 'CONFLICT' },
  quality_inspection_item_invalid: { code: 'BAD_REQUEST' },
  quality_inspection_disposition_invalid: { code: 'BAD_REQUEST' },
  quality_inspection_insufficient_stock: { code: 'CONFLICT' },
  quality_inspection_stock_not_found: { code: 'RESOURCE_NOT_FOUND' },
  vehicle_not_found: { code: 'RESOURCE_NOT_FOUND' },
  vehicle_invalid: { code: 'BAD_REQUEST' },
  vehicle_inactive: { code: 'INVALID_STATE_TRANSITION' },
  driver_not_found: { code: 'RESOURCE_NOT_FOUND' },
  driver_invalid: { code: 'BAD_REQUEST' },
  driver_inactive: { code: 'INVALID_STATE_TRANSITION' },
  delivery_shipment_not_found: { code: 'RESOURCE_NOT_FOUND' },
  delivery_shipment_sales_shipment_not_found: { code: 'RESOURCE_NOT_FOUND' },
  delivery_shipment_sales_shipment_not_posted: { code: 'INVALID_STATE_TRANSITION' },
  delivery_shipment_exists: { code: 'CONFLICT' },
  delivery_shipment_status_invalid: { code: 'INVALID_STATE_TRANSITION' },
  delivery_shipment_dispatch_invalid: { code: 'INVALID_STATE_TRANSITION' },
  delivery_shipment_delivery_invalid: { code: 'CONFLICT' },
  delivery_shipment_cancel_invalid: { code: 'CONFLICT' },
  delivery_shipment_immutable: { code: 'CONFLICT' },
  delivery_exception_status_invalid: { code: 'INVALID_STATE_TRANSITION' },
  delivery_exception_immutable: { code: 'CONFLICT' },
  delivery_exception_reason_required: { code: 'BAD_REQUEST' },
  delivery_exception_already_open: { code: 'CONFLICT' },
  delivery_exception_not_found: { code: 'RESOURCE_NOT_FOUND' },
  delivery_exception_open: { code: 'INVALID_STATE_TRANSITION' },
  delivery_proof_invalid: { code: 'BAD_REQUEST' },
  delivery_proof_exists: { code: 'CONFLICT' },
  delivery_proof_immutable: { code: 'CONFLICT' },
  shipment_event_immutable: { code: 'CONFLICT' },
};

// PostgreSQL's driver adapter can drop the CONSTRAINT field on 23514 errors.
// These deterministic message rules mirror the constraint map for quality
// inspection triggers/functions when only the RAISE message is available.
const QUALITY_MESSAGE_RULES: Array<{
  test: RegExp;
  code: 'CONFLICT' | 'INVALID_STATE_TRANSITION' | 'BAD_REQUEST' | 'RESOURCE_NOT_FOUND';
  message?: string;
}> = [
  {
    test: /Inspector cannot approve quality inspection|Inspection recorder cannot approve quality inspection/i,
    code: 'CONFLICT',
    message: 'Inspector or recorder cannot approve quality inspection',
  },
  {
    test: /Quality inspection is immutable|Approved quality inspection is immutable|Quality inspection identity is immutable|Inspection item is immutable|Inspection item identity is immutable|Decided inspection item is immutable|Inspection item belongs to a finalized inspection/i,
    code: 'CONFLICT',
  },
  {
    test: /Quality inspection already exists for goods receipt|Inspection item already exists for goods receipt line/i,
    code: 'CONFLICT',
  },
  {
    test: /Approved quality inspection requires approver and approvedAt|Inspection items are missing execution movements/i,
    code: 'CONFLICT',
  },
  {
    test: /Insufficient quarantined stock for quality inspection/i,
    code: 'CONFLICT',
  },
  {
    test: /Quality inspection has no items|Quality inspection has undecided items?|PASSED inspection requires all items PASSED|FAILED inspection requires at least one FAILED item|QUARANTINED inspection requires quarantined items and no failed items|Invalid quality inspection transition|New quality inspection must be PENDING|Only POSTED goods receipts can be inspected|Only POSTED goods receipts can be approved for inspection|Goods receipt has no QUARANTINED lines|Goods receipt line has no posted movement|Only QUARANTINED goods receipt lines can be inspected|Only QUARANTINED goods receipt lines can be dispositioned|Quality inspection is not PENDING|Inspection item decision already recorded|Inspection item line does not belong to receipt|Only PENDING quality inspection can be approved/i,
    code: 'INVALID_STATE_TRANSITION',
  },
  {
    test: /Invalid inspection item status|Invalid inspection item decision|New inspection item must be PENDING|FAILED inspection item requires disposition|Disposition is only allowed for FAILED inspection item|Disposition is only allowed for FAILED items|FAILED item requires disposition SCRAP or RETURN_TO_SUPPLIER|Invalid inspection item disposition|Item decision cannot set movement before approval|Inspection item movement can only be set once at approval|Quarantined item cannot receive a movement/i,
    code: 'BAD_REQUEST',
  },
  {
    test: /Stock balance row missing for quality inspection/i,
    code: 'RESOURCE_NOT_FOUND',
  },
  {
    test: /Delivery shipment is immutable|Terminal delivery shipment is immutable|Delivery shipment identity is immutable|Dispatch markers are immutable/i,
    code: 'CONFLICT',
  },
  {
    test: /Delivery shipment already exists for sales shipment|Delivery proof already exists|Delivery shipment already has an open exception/i,
    code: 'CONFLICT',
  },
  {
    test: /Delivered shipment requires delivery actor\/time|Cancelled shipment requires cancel actor\/time|Delivery exception is immutable|Delivery proof is immutable|Shipment event is append-only|Resolved delivery exception requires resolver and resolvedAt/i,
    code: 'CONFLICT',
  },
  {
    test: /New delivery shipment must be DRAFT|New delivery shipment state is invalid|Invalid delivery shipment transition|Only DRAFT delivery shipments can be dispatched|Only DRAFT delivery shipments can be cancelled|Dispatch requires assigned vehicle and driver|Dispatched shipment requires vehicle, driver, and dispatch actor\/time|Only IN_TRANSIT delivery shipments can report an exception|Only EXCEPTION delivery shipments can be resolved|Only IN_TRANSIT delivery shipments can be confirmed delivered|Only POSTED sales shipments can be scheduled for delivery|Open delivery exception must be resolved before delivery confirmation|Open delivery exception must be resolved before cancellation|Vehicle must be ACTIVE for dispatch|Driver must be ACTIVE for dispatch|New delivery exception must be OPEN|Invalid delivery exception transition/i,
    code: 'INVALID_STATE_TRANSITION',
  },
  {
    test: /Vehicle code and name are required|Invalid vehicle status|Driver code and full name are required|Invalid driver status|Exception reason is required|Recipient name is required|Delivered at is required/i,
    code: 'BAD_REQUEST',
  },
  {
    test: /Delivery shipment not found|Sales shipment not found|Vehicle not found|Driver not found|No open delivery exception found/i,
    code: 'RESOURCE_NOT_FOUND',
  },
];

export function mapDbErrorToAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (error instanceof HttpException) return null; // let filter handle Nest exceptions
  const e = (error ?? {}) as DbError;
  const cause = e.meta?.driverAdapterError?.cause ?? {};
  const pgCode =
    cause.originalCode ??
    cause.code ??
    (typeof e.code === 'string' && !e.code.startsWith('P') ? e.code : undefined) ??
    e.meta?.code;
  const rawCode =
    cause.originalCode ??
    cause.code ??
    (typeof e.code === 'string' ? e.code : undefined) ??
    e.meta?.code;
  const message = cause.originalMessage ?? cause.message ?? e.message ?? '';
  const rawConstraint = cause.constraint ?? e.constraint ?? '';
  const constraint = typeof rawConstraint === 'string'
    ? rawConstraint
    : (rawConstraint && typeof rawConstraint === 'object' && typeof (rawConstraint as { index?: unknown }).index === 'string')
      ? (rawConstraint as { index: string }).index
      : '';

  if (constraint && CONSTRAINT_MAP[constraint]) {
    const m = CONSTRAINT_MAP[constraint];
    return new AppError(m.code, m.message ? { message: m.message } : undefined);
  }

  // Some PG adapters drop the constraint field (notably for 23514). Fall back
  // to deterministic constraint-name markers present in the DB error message.
  for (const [name, m] of Object.entries(CONSTRAINT_MAP)) {
    if (message.includes(name)) {
      return new AppError(m.code, m.message ? { message: m.message } : undefined);
    }
  }

  // Quality inspection guards/functions raise deterministic messages when the
  // adapter omits the constraint field.
  if (pgCode === '23514') {
    for (const rule of QUALITY_MESSAGE_RULES) {
      if (rule.test.test(message)) {
        return new AppError(rule.code, rule.message ? { message: rule.message } : undefined);
      }
    }
  }

  // Deterministic idempotency conflicts raised by our own DB functions (constraint name may not be surfaced by adapter).
  if (pgCode === '23514' && /idempotency key .*different payload/i.test(message)) {
    return new AppError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  }
  if (pgCode === '23514' && /idempotency key .*different actor/i.test(message)) {
    return new AppError('IDEMPOTENCY_ACTOR_MISMATCH');
  }
  // DEF-32: the pg driver adapter does not surface the constraint field for
  // generic 23514 errors, so fall back to our deterministic guard marker /
  // the CHECK constraint name that PostgreSQL includes in its message.
  if (pgCode === '23514' && /grn_reversal_exceeded|PurchaseOrderLine_returned_within_received_check/.test(message)) {
    return new AppError('INVALID_STATE_TRANSITION');
  }
  // I1-A: missing/invalid cost basis blocks production consumption (constraint may be dropped by adapter).
  if (pgCode === '23514' && /production_cost_basis_missing|Product cost basis missing/i.test(message)) {
    return new AppError('CONFLICT', { message: 'Product cost basis is required before production consumption' });
  }
  if (pgCode === '23514' && /production_cost_basis_invalid|Product cost basis invalid/i.test(message)) {
    return new AppError('CONFLICT', { message: 'Product cost basis is invalid for production consumption' });
  }

  // Tenant-scoped resource lookups in DB functions raise 23514/P0001/23503 with a
  // deterministic *_not_found constraint/message. Return uniform 404 to avoid
  // cross-tenant existence leaks and satisfy the API contract.
  const codeForNotFound = pgCode ?? rawCode;
  const notFoundMessage = /\bnot found\b/i.test(message);
  if ((codeForNotFound === '23514' || codeForNotFound === 'P0001') && (constraint.endsWith('_not_found') || notFoundMessage)) {
    return new AppError('RESOURCE_NOT_FOUND');
  }
  // Composite FK checks in tenant-scoped DB functions surface as 23503 with our
  // explicit "not found in organization" message, or as tenant-composite FK
  // violations (constraint/index contains organizationId).
  if (codeForNotFound === '23503' && (/not found in organization/i.test(message) || /organizationId/i.test(constraint))) {
    return new AppError('RESOURCE_NOT_FOUND');
  }

  // Explicit SQLSTATE handling (no broad message matching)
  if (pgCode === '42501') return new AppError('FORBIDDEN');
  if (pgCode === '23505') return new AppError('CONFLICT');
  if (pgCode === '40001' || pgCode === '40P01' || pgCode === '55P03') return new AppError('CONFLICT');
  if (pgCode === '55000') return new AppError('CONFLICT');
  if (pgCode === '23503' || pgCode === '23514' || pgCode === '22P02' || pgCode === '22001' || pgCode === '22003' || pgCode === '22007' || pgCode === '22008' || pgCode === '22P03' || pgCode === 'P0001') {
    return new AppError('BAD_REQUEST');
  }

  // Prisma codes: do NOT blindly map P2025 to 404 (context-dependent). Our services do explicit checks.
  if (typeof e.code === 'string' && e.code.startsWith('P')) {
    if (e.code === 'P2002') return new AppError('CONFLICT');
    if (e.code === 'P2003' || e.code === 'P2000' || e.code === 'P2020') return new AppError('BAD_REQUEST');
    if (e.code === 'P2025') return new AppError('BAD_REQUEST'); // ambiguous; avoid existence leak
    if (e.code === 'P2024') return new AppError('SERVICE_UNAVAILABLE');
  }

  // Fallback: hide internals, do not guess "not found" from message text.
  return new AppError('INTERNAL_ERROR');
}

export function mapDbError(error: unknown): never {
  const mapped = mapDbErrorToAppError(error);
  if (mapped) throw mapped;
  if (error instanceof HttpException) throw error;
  throw new AppError('INTERNAL_ERROR');
}


