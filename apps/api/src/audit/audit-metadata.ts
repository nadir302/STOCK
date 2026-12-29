/**
 * Audit metadata is deliberately flat. The database CHECK only inspects
 * top-level JSON keys, so nested objects such as `{ user: { password: "x" } }`
 * would pass the database guardrail. The service allow-list is the primary
 * control and rejects unknown top-level keys and every nested container.
 */
export const AUDIT_METADATA_ALLOWED_KEYS = [
  'changedFields',
  'userId',
  'roleId',
  'permissionCode',
  'siteId',
  'departmentId',
  'reason',
  'reasonCode',
  'receivedQuantity',
  'movementId',
  'movementType',
  'legNo',
  'productId',
  'warehouseId',
  'storageLocationId',
  'lotId',
  'transferGroupId',
  'transferOrderId',
  'transferOrderLineId',
  'discrepancyId',
  'reservationId',
  'adjustmentId',
  'inventoryCountId',
  'lineCount',
  'operation',
  'countId',
  'countLineId',
  'bucket',
  'countedAt',
  'snapshotAt',
  'varianceQuantity',
  'destinationLocationId',
  'supplierId',
  'purchaseOrderId',
  'purchaseOrderLineId',
  'goodsReceiptId',
  'goodsReceiptLineId',
  'status',
  'previousStatus',
  'nextStatus',
  'customerId',
  'salesOrderId',
  'salesOrderLineId',
  'salesShipmentId',
  'salesShipmentLineId',
  'customerReturnId',
  'customerReturnLineId',
  'supplierReturnId',
  'supplierReturnLineId',
  'billOfMaterialId',
  'billOfMaterialLineId',
  'productionOrderId',
  'productionComponentId',
  'productionGroupId',
  'dispositionId',
  'dispositionKind',
  'inspectedByUserId',
  'approvedByUserId',
  'qualityInspectionId',
  'inspectionItemId',
  'recordedByUserId',
  'vehicleId',
  'driverId',
  'shipmentId',
  'shipmentEventId',
  'deliveryProofId',
  'deliveryExceptionId',
  'recipientName',
  'deliveredAt',
  'eventType',
  'proofReference',
  'invoiceId',
  'invoiceLineId',
  'invoiceMatchRunId',
  'extractionAttemptNo',
  'findingCodes',
  'fileSha256',
  'overrideReason',
  'fieldChanges',
] as const;

export type AuditMetadataKey = (typeof AUDIT_METADATA_ALLOWED_KEYS)[number];

export type AuditMetadataValue =
  | string
  | number
  | boolean
  | null
  | string[];

export type AuditMetadata = Partial<Record<AuditMetadataKey, AuditMetadataValue>>;

// Conservative application limit. The database check enforces 2,048 bytes on
// the normalized JSONB text; staying below 1,024 bytes leaves room for JSONB
// spacing while guaranteeing the database limit is not reached.
export const AUDIT_METADATA_MAX_BYTES = 1024;

const ALLOWED_KEYS: ReadonlySet<string> = new Set(AUDIT_METADATA_ALLOWED_KEYS);

export class InvalidAuditMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAuditMetadataError';
  }
}

function isPrimitiveValue(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Validates audit metadata against the flat key allow-list. Nested objects and
 * arrays of objects are rejected so a secret can never hide below a top-level
 * key that the database check would accept.
 */
export function validateAuditMetadata(input: unknown): AuditMetadata {
  if (input === undefined) {
    return {};
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidAuditMetadataError(
      'Audit metadata must be a flat JSON object',
    );
  }

  const validated: Record<string, AuditMetadataValue> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new InvalidAuditMetadataError(
        `Audit metadata key "${key}" is not in the allow-list; nested metadata objects are not permitted`,
      );
    }
    if (isPrimitiveValue(value)) {
      validated[key] = value;
      continue;
    }
    if (isStringArray(value)) {
      validated[key] = [...value];
      continue;
    }
    throw new InvalidAuditMetadataError(
      `Audit metadata value for "${key}" must be a primitive or a string array; nested metadata is not permitted`,
    );
  }

  const serialized = JSON.stringify(validated);
  if (Buffer.byteLength(serialized, 'utf8') > AUDIT_METADATA_MAX_BYTES) {
    throw new InvalidAuditMetadataError(
      `Audit metadata exceeds the ${AUDIT_METADATA_MAX_BYTES}-byte service limit`,
    );
  }

  return validated as AuditMetadata;
}
