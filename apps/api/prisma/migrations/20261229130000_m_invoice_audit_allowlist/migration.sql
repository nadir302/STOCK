-- Invoice OCR audit metadata allow-list extension (additive).
-- Keeps DB/TS parity for inventory_audit_allowed_keys().

CREATE OR REPLACE FUNCTION public."inventory_audit_allowed_keys"()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $fn$
  SELECT ARRAY[
    'changedFields','userId','roleId','permissionCode','siteId','departmentId','reasonCode','movementId','movementType','legNo',
    'productId','warehouseId','storageLocationId','lotId','transferGroupId','discrepancyId','reservationId','adjustmentId','inventoryCountId',
    'operation','countId','countLineId','bucket','countedAt','snapshotAt','varianceQuantity','destinationLocationId',
    'supplierId','purchaseOrderId','purchaseOrderLineId','goodsReceiptId','goodsReceiptLineId','status','previousStatus','nextStatus',
    'customerId','salesOrderId','salesOrderLineId','salesShipmentId','salesShipmentLineId',
    'customerReturnId','customerReturnLineId','supplierReturnId','supplierReturnLineId',
    'billOfMaterialId','billOfMaterialLineId','productionOrderId','productionComponentId','productionGroupId',
    'transferOrderId','transferOrderLineId','lineCount','receivedQuantity','reason',
    'dispositionId','dispositionKind','inspectedByUserId','approvedByUserId',
    'qualityInspectionId','inspectionItemId','recordedByUserId',
    'vehicleId','driverId','shipmentId','shipmentEventId','deliveryProofId','deliveryExceptionId','recipientName','deliveredAt','eventType','proofReference',
    'invoiceId','invoiceLineId','invoiceMatchRunId','extractionAttemptNo','findingCodes','fileSha256','overrideReason','fieldChanges'
  ]::text[];
$fn$;
