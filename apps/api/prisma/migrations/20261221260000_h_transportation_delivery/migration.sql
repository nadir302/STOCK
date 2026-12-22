-- Migration 20261221260000_h_transportation_delivery
-- Slice H: Transportation and Delivery (minimum authorized scope).
-- Additive only. Preserves prior migrations, DB functions, idempotency
-- operations, and audit allow-lists (rebuilt from the latest Slice E state,
-- never a stale snapshot).
--
-- Baseline semantics (documented):
-- * Vehicle and Driver are tenant-scoped fleet records with create/list/get/update
--   and ACTIVE/INACTIVE status. Only ACTIVE vehicle/driver may be assigned on dispatch.
-- * DeliveryShipment is linked 1:1 to an existing POSTED SalesShipment in the same
--   tenant (salesShipmentId). Unposted or cross-tenant SalesShipment references are
--   rejected by DB functions. One delivery shipment per sales shipment.
-- * Shipment lifecycle: DRAFT -> IN_TRANSIT (dispatch) -> DELIVERED (confirm delivery).
--   DRAFT -> CANCELLED. IN_TRANSIT -> EXCEPTION (report). EXCEPTION -> IN_TRANSIT (resolve).
--   Delivered/cancelled are terminal. Cancel is allowed only before dispatch (DRAFT).
-- * Dispatch requires an assigned ACTIVE vehicle and ACTIVE driver (may be set at create
--   or supplied/confirmed at dispatch).
-- * Delivery proof is required on confirm-delivery: recipientName + deliveredAt timestamp
--   (note/proofReference optional). Stored as one DeliveryProof per delivered shipment.
-- * Delivery exception states: OPEN / RESOLVED. One OPEN exception at a time per shipment.
--   Reporting creates an OPEN DeliveryException + EXCEPTION shipment state; resolving marks
--   it RESOLVED and returns shipment to IN_TRANSIT.
-- * ShipmentEvent is append-only audit/tracking history for lifecycle transitions.
-- * No pricing, route optimization, GPS tracking, carrier integrations, proof signature
--   capture, or partial-delivery quantity modeling.

CREATE TYPE "FleetStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "DeliveryShipmentStatus" AS ENUM ('DRAFT', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION', 'CANCELLED');
CREATE TYPE "DeliveryExceptionStatus" AS ENUM ('OPEN', 'RESOLVED');
CREATE TYPE "ShipmentEventType" AS ENUM (
  'SHIPMENT_CREATED',
  'SHIPMENT_DISPATCHED',
  'EXCEPTION_REPORTED',
  'EXCEPTION_RESOLVED',
  'DELIVERY_CONFIRMED',
  'SHIPMENT_CANCELLED'
);

CREATE TABLE "Vehicle" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "plateNumber" TEXT,
  "status" "FleetStatus" NOT NULL DEFAULT 'ACTIVE',
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Vehicle_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Vehicle_org_id_uq" ON "Vehicle"("organizationId", "id");
CREATE UNIQUE INDEX "Vehicle_org_code_uq" ON "Vehicle"("organizationId", "code");
CREATE INDEX "Vehicle_org_status_idx" ON "Vehicle"("organizationId", "status");

ALTER TABLE "Vehicle"
  ADD CONSTRAINT "Vehicle_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "Driver" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "fullName" TEXT NOT NULL,
  "phone" TEXT,
  "email" TEXT,
  "status" "FleetStatus" NOT NULL DEFAULT 'ACTIVE',
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Driver_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Driver_org_id_uq" ON "Driver"("organizationId", "id");
CREATE UNIQUE INDEX "Driver_org_code_uq" ON "Driver"("organizationId", "code");
CREATE INDEX "Driver_org_status_idx" ON "Driver"("organizationId", "status");

ALTER TABLE "Driver"
  ADD CONSTRAINT "Driver_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "DeliveryShipment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "salesShipmentId" UUID NOT NULL,
  "vehicleId" UUID,
  "driverId" UUID,
  "status" "DeliveryShipmentStatus" NOT NULL DEFAULT 'DRAFT',
  "createdByUserId" UUID NOT NULL,
  "dispatchedByUserId" UUID,
  "dispatchedAt" TIMESTAMPTZ(6),
  "deliveredByUserId" UUID,
  "deliveredAt" TIMESTAMPTZ(6),
  "cancelledByUserId" UUID,
  "cancelledAt" TIMESTAMPTZ(6),
  "cancelReason" TEXT,
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeliveryShipment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryShipment_org_id_uq" ON "DeliveryShipment"("organizationId", "id");
CREATE UNIQUE INDEX "DeliveryShipment_org_sales_shipment_uq" ON "DeliveryShipment"("organizationId", "salesShipmentId");
CREATE INDEX "DeliveryShipment_org_status_idx" ON "DeliveryShipment"("organizationId", "status");
CREATE INDEX "DeliveryShipment_org_vehicle_idx" ON "DeliveryShipment"("organizationId", "vehicleId");
CREATE INDEX "DeliveryShipment_org_driver_idx" ON "DeliveryShipment"("organizationId", "driverId");

ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_sales_shipment_fkey"
  FOREIGN KEY ("organizationId", "salesShipmentId") REFERENCES "SalesShipment"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_vehicle_fkey"
  FOREIGN KEY ("organizationId", "vehicleId") REFERENCES "Vehicle"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_driver_fkey"
  FOREIGN KEY ("organizationId", "driverId") REFERENCES "Driver"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_created_by_fkey"
  FOREIGN KEY ("organizationId", "createdByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_dispatched_by_fkey"
  FOREIGN KEY ("organizationId", "dispatchedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_delivered_by_fkey"
  FOREIGN KEY ("organizationId", "deliveredByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_org_cancelled_by_fkey"
  FOREIGN KEY ("organizationId", "cancelledByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "DeliveryShipment"
  ADD CONSTRAINT "DeliveryShipment_status_shape_chk"
  CHECK (
    ("status" = 'DRAFT' AND "dispatchedByUserId" IS NULL AND "dispatchedAt" IS NULL AND "deliveredByUserId" IS NULL AND "deliveredAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelledAt" IS NULL)
    OR ("status" = 'IN_TRANSIT' AND "dispatchedByUserId" IS NOT NULL AND "dispatchedAt" IS NOT NULL AND "deliveredByUserId" IS NULL AND "deliveredAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelledAt" IS NULL)
    OR ("status" = 'EXCEPTION' AND "dispatchedByUserId" IS NOT NULL AND "dispatchedAt" IS NOT NULL AND "deliveredByUserId" IS NULL AND "deliveredAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelledAt" IS NULL)
    OR ("status" = 'DELIVERED' AND "dispatchedByUserId" IS NOT NULL AND "dispatchedAt" IS NOT NULL AND "deliveredByUserId" IS NOT NULL AND "deliveredAt" IS NOT NULL AND "cancelledByUserId" IS NULL AND "cancelledAt" IS NULL)
    OR ("status" = 'CANCELLED' AND "deliveredByUserId" IS NULL AND "deliveredAt" IS NULL AND "cancelledByUserId" IS NOT NULL AND "cancelledAt" IS NOT NULL)
  );

CREATE TABLE "DeliveryProof" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "shipmentId" UUID NOT NULL,
  "recipientName" TEXT NOT NULL,
  "deliveredAt" TIMESTAMPTZ(6) NOT NULL,
  "proofReference" TEXT,
  "note" TEXT,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeliveryProof_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryProof_org_id_uq" ON "DeliveryProof"("organizationId", "id");
CREATE UNIQUE INDEX "DeliveryProof_org_shipment_uq" ON "DeliveryProof"("organizationId", "shipmentId");
CREATE INDEX "DeliveryProof_org_delivered_at_idx" ON "DeliveryProof"("organizationId", "deliveredAt");

ALTER TABLE "DeliveryProof"
  ADD CONSTRAINT "DeliveryProof_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryProof"
  ADD CONSTRAINT "DeliveryProof_org_shipment_fkey"
  FOREIGN KEY ("organizationId", "shipmentId") REFERENCES "DeliveryShipment"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryProof"
  ADD CONSTRAINT "DeliveryProof_org_created_by_fkey"
  FOREIGN KEY ("organizationId", "createdByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "DeliveryException" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "shipmentId" UUID NOT NULL,
  "status" "DeliveryExceptionStatus" NOT NULL DEFAULT 'OPEN',
  "reason" TEXT NOT NULL,
  "reportedByUserId" UUID NOT NULL,
  "reportedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedByUserId" UUID,
  "resolvedAt" TIMESTAMPTZ(6),
  "resolutionNote" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeliveryException_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryException_org_id_uq" ON "DeliveryException"("organizationId", "id");
CREATE INDEX "DeliveryException_org_shipment_idx" ON "DeliveryException"("organizationId", "shipmentId");
CREATE INDEX "DeliveryException_org_status_idx" ON "DeliveryException"("organizationId", "status");
CREATE UNIQUE INDEX "DeliveryException_one_open_per_shipment_uq"
  ON "DeliveryException"("organizationId", "shipmentId") WHERE "status" = 'OPEN';

ALTER TABLE "DeliveryException"
  ADD CONSTRAINT "DeliveryException_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryException"
  ADD CONSTRAINT "DeliveryException_org_shipment_fkey"
  FOREIGN KEY ("organizationId", "shipmentId") REFERENCES "DeliveryShipment"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryException"
  ADD CONSTRAINT "DeliveryException_org_reported_by_fkey"
  FOREIGN KEY ("organizationId", "reportedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "DeliveryException"
  ADD CONSTRAINT "DeliveryException_org_resolved_by_fkey"
  FOREIGN KEY ("organizationId", "resolvedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "DeliveryException"
  ADD CONSTRAINT "DeliveryException_status_shape_chk"
  CHECK (
    ("status" = 'OPEN' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL)
    OR ("status" = 'RESOLVED' AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)
  );

CREATE TABLE "ShipmentEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "shipmentId" UUID NOT NULL,
  "eventType" "ShipmentEventType" NOT NULL,
  "actorUserId" UUID NOT NULL,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "note" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShipmentEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ShipmentEvent_org_id_uq" ON "ShipmentEvent"("organizationId", "id");
CREATE INDEX "ShipmentEvent_org_shipment_occurred_idx" ON "ShipmentEvent"("organizationId", "shipmentId", "occurredAt");

ALTER TABLE "ShipmentEvent"
  ADD CONSTRAINT "ShipmentEvent_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "ShipmentEvent"
  ADD CONSTRAINT "ShipmentEvent_org_shipment_fkey"
  FOREIGN KEY ("organizationId", "shipmentId") REFERENCES "DeliveryShipment"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "ShipmentEvent"
  ADD CONSTRAINT "ShipmentEvent_org_actor_fkey"
  FOREIGN KEY ("organizationId", "actorUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Idempotency operation allow-list additive extension (H-slice).
-- Includes all prior operations (through E) plus transportation/delivery ops.
ALTER TABLE "IdempotencyRecord" DROP CONSTRAINT IF EXISTS "IdempotencyRecord_operation_check";
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_operation_check" CHECK ((operation = ANY (ARRAY[
  'post_movement'::text,'post_production'::text,'reverse_movement'::text,'reverse_transfer_group'::text,
  'create_reservation'::text,'consume_reservation'::text,'release_reservation'::text,'expire_reservations'::text,
  'adjustment.create'::text,'adjustment.submit'::text,'adjustment.approve'::text,'adjustment.reject'::text,'adjustment.post'::text,
  'count.create'::text,'count.add_line'::text,'count.record'::text,'count.submit'::text,'count.approve'::text,'count.post'::text,
  'discrepancy.create'::text,'discrepancy.decide'::text,'discrepancy.cancel'::text,'discrepancy.resolve'::text,
  'create_supplier'::text,'update_supplier'::text,'create_purchase_order'::text,'add_purchase_order_line'::text,
  'submit_purchase_order'::text,'approve_purchase_order'::text,'reject_purchase_order'::text,'cancel_purchase_order'::text,
  'create_goods_receipt'::text,'record_goods_receipt_line'::text,'submit_goods_receipt'::text,'post_goods_receipt'::text,'reverse_goods_receipt'::text,
  'create_customer'::text,'update_customer'::text,'create_sales_order'::text,'submit_sales_order'::text,'approve_sales_order'::text,'reject_sales_order'::text,'cancel_sales_order'::text,
  'create_sales_shipment'::text,'record_shipment_line'::text,'submit_sales_shipment'::text,'post_sales_shipment'::text,'reverse_sales_shipment'::text,
  'create_customer_return'::text,'record_customer_return_line'::text,'submit_customer_return'::text,'post_customer_return'::text,'reverse_customer_return'::text,
  'create_supplier_return'::text,'record_supplier_return_line'::text,'submit_supplier_return'::text,'post_supplier_return'::text,'reverse_supplier_return'::text,
  'create_bill_of_material'::text,'add_bill_of_material_line'::text,'activate_bill_of_material'::text,'archive_bill_of_material'::text,
  'create_production_order'::text,'record_production_component'::text,'post_production_order'::text,'reverse_production_order'::text,
  'create_unit'::text,'create_category'::text,'create_product'::text,'create_warehouse'::text,'create_location'::text,
  'update_unit'::text,'update_category'::text,'update_product'::text,'archive_product'::text,'update_warehouse'::text,'archive_warehouse'::text,'create_zone'::text,'update_zone'::text,'update_location'::text,'archive_location'::text,
  'create_transfer_order'::text,'add_transfer_order_line'::text,'approve_transfer_order'::text,'dispatch_transfer_order'::text,'receive_transfer_order'::text,'cancel_transfer_order'::text,
  'admin.invite_user'::text,'admin.revoke_invitation'::text,'admin.accept_invitation'::text,'admin.deactivate_user'::text,'admin.reactivate_user'::text,
  'admin.create_role'::text,'admin.update_role'::text,'admin.delete_role'::text,'admin.grant_permission'::text,'admin.revoke_permission'::text,'admin.assign_role'::text,'admin.remove_role'::text,
  'return_disposition.create'::text,'return_disposition.approve'::text,
  'quality_inspection.create'::text,'quality_inspection.record_item'::text,'quality_inspection.approve'::text,
  'vehicle.create'::text,'vehicle.update'::text,'driver.create'::text,'driver.update'::text,
  'delivery_shipment.create'::text,'delivery_shipment.dispatch'::text,'delivery_shipment.report_exception'::text,'delivery_shipment.resolve_exception'::text,'delivery_shipment.confirm_delivery'::text,'delivery_shipment.cancel'::text
])));

-- Audit allow-list additive extension (based on latest E + transportation/delivery keys).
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
    'vehicleId','driverId','shipmentId','shipmentEventId','deliveryProofId','deliveryExceptionId','recipientName','deliveredAt','eventType','proofReference'
  ]::text[];
$fn$;

-- ---------------------------------------------------------------------------
-- Permission seeds (minimum transportation/delivery permissions)
-- ---------------------------------------------------------------------------
INSERT INTO public."Permission" ("code", "module", "description")
VALUES
  ('transportation.read', 'transportation', 'Read vehicles, drivers, and delivery shipments'),
  ('transportation.manage_fleet', 'transportation', 'Create and update vehicles and drivers'),
  ('transportation.manage_shipment', 'transportation', 'Create and manage delivery shipment lifecycle except delivery confirmation'),
  ('transportation.confirm_delivery', 'transportation', 'Confirm delivery with proof')
ON CONFLICT ("code") DO UPDATE SET "module" = EXCLUDED."module", "description" = EXCLUDED."description";

INSERT INTO public."RolePermission" ("organizationId", "roleId", "permissionCode")
SELECT r."organizationId", r."id", p."code"
FROM public."Role" r
JOIN public."Permission" p ON p."code" IN ('transportation.read','transportation.manage_fleet','transportation.manage_shipment','transportation.confirm_delivery')
WHERE r."code" = 'ORG_ADMIN'
ON CONFLICT ("organizationId", "roleId", "permissionCode") DO NOTHING;
-- ---------------------------------------------------------------------------
-- Guards / triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public."delivery_shipment_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Delivery shipment is immutable' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_immutable';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'New delivery shipment must be DRAFT' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
    END IF;
    IF NEW."dispatchedByUserId" IS NOT NULL OR NEW."dispatchedAt" IS NOT NULL
      OR NEW."deliveredByUserId" IS NOT NULL OR NEW."deliveredAt" IS NOT NULL
      OR NEW."cancelledByUserId" IS NOT NULL OR NEW."cancelledAt" IS NOT NULL THEN
      RAISE EXCEPTION 'New delivery shipment state is invalid' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW."organizationId" <> OLD."organizationId"
     OR NEW."salesShipmentId" <> OLD."salesShipmentId"
     OR NEW."createdByUserId" <> OLD."createdByUserId"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Delivery shipment identity is immutable' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_immutable';
  END IF;

  IF OLD."status" IN ('DELIVERED','CANCELLED') THEN
    RAISE EXCEPTION 'Terminal delivery shipment is immutable' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_immutable';
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" IN ('IN_TRANSIT','CANCELLED') THEN
    NULL;
  ELSIF OLD."status" = 'IN_TRANSIT' AND NEW."status" IN ('EXCEPTION','DELIVERED') THEN
    NULL;
  ELSIF OLD."status" = 'EXCEPTION' AND NEW."status" = 'IN_TRANSIT' THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'Invalid delivery shipment transition' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
  END IF;

  IF NEW."status" = 'IN_TRANSIT' THEN
    IF NEW."vehicleId" IS NULL OR NEW."driverId" IS NULL OR NEW."dispatchedByUserId" IS NULL OR NEW."dispatchedAt" IS NULL THEN
      RAISE EXCEPTION 'Dispatched shipment requires vehicle, driver, and dispatch actor/time' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_dispatch_invalid';
    END IF;
    IF NEW."deliveredByUserId" IS NOT NULL OR NEW."deliveredAt" IS NOT NULL OR NEW."cancelledByUserId" IS NOT NULL OR NEW."cancelledAt" IS NOT NULL THEN
      RAISE EXCEPTION 'In-transit shipment cannot have delivery/cancel markers' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
    END IF;
  ELSIF NEW."status" = 'EXCEPTION' THEN
    IF OLD."dispatchedByUserId" IS NULL OR OLD."dispatchedAt" IS NULL THEN
      RAISE EXCEPTION 'Exception requires dispatched shipment' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
    END IF;
    IF NEW."dispatchedByUserId" IS DISTINCT FROM OLD."dispatchedByUserId" OR NEW."dispatchedAt" IS DISTINCT FROM OLD."dispatchedAt" THEN
      RAISE EXCEPTION 'Dispatch markers are immutable' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_immutable';
    END IF;
  ELSIF NEW."status" = 'DELIVERED' THEN
    IF NEW."deliveredByUserId" IS NULL OR NEW."deliveredAt" IS NULL THEN
      RAISE EXCEPTION 'Delivered shipment requires delivery actor/time' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_delivery_invalid';
    END IF;
    IF NEW."dispatchedByUserId" IS DISTINCT FROM OLD."dispatchedByUserId" OR NEW."dispatchedAt" IS DISTINCT FROM OLD."dispatchedAt" THEN
      RAISE EXCEPTION 'Dispatch markers are immutable' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_immutable';
    END IF;
  ELSIF NEW."status" = 'CANCELLED' THEN
    IF NEW."cancelledByUserId" IS NULL OR NEW."cancelledAt" IS NULL THEN
      RAISE EXCEPTION 'Cancelled shipment requires cancel actor/time' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_cancel_invalid';
    END IF;
    IF NEW."dispatchedByUserId" IS DISTINCT FROM OLD."dispatchedByUserId" OR NEW."dispatchedAt" IS DISTINCT FROM OLD."dispatchedAt" THEN
      RAISE EXCEPTION 'Dispatch markers are immutable' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_immutable';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "delivery_shipment_guard_trg" ON "DeliveryShipment";
CREATE TRIGGER "delivery_shipment_guard_trg"
BEFORE INSERT OR UPDATE OR DELETE ON "DeliveryShipment"
FOR EACH ROW EXECUTE FUNCTION public."delivery_shipment_guard"();

CREATE OR REPLACE FUNCTION public."delivery_exception_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Delivery exception is immutable' USING ERRCODE='23514', CONSTRAINT='delivery_exception_immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'OPEN' OR NEW."resolvedByUserId" IS NOT NULL OR NEW."resolvedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'New delivery exception must be OPEN' USING ERRCODE='23514', CONSTRAINT='delivery_exception_status_invalid';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."organizationId" <> OLD."organizationId" OR NEW."shipmentId" <> OLD."shipmentId"
     OR NEW."reason" <> OLD."reason" OR NEW."reportedByUserId" <> OLD."reportedByUserId"
     OR NEW."reportedAt" <> OLD."reportedAt" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Delivery exception identity is immutable' USING ERRCODE='23514', CONSTRAINT='delivery_exception_immutable';
  END IF;
  IF OLD."status" <> 'OPEN' OR NEW."status" <> 'RESOLVED' THEN
    RAISE EXCEPTION 'Invalid delivery exception transition' USING ERRCODE='23514', CONSTRAINT='delivery_exception_status_invalid';
  END IF;
  IF NEW."resolvedByUserId" IS NULL OR NEW."resolvedAt" IS NULL THEN
    RAISE EXCEPTION 'Resolved delivery exception requires resolver and resolvedAt' USING ERRCODE='23514', CONSTRAINT='delivery_exception_status_invalid';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "delivery_exception_guard_trg" ON "DeliveryException";
CREATE TRIGGER "delivery_exception_guard_trg"
BEFORE INSERT OR UPDATE OR DELETE ON "DeliveryException"
FOR EACH ROW EXECUTE FUNCTION public."delivery_exception_guard"();

CREATE OR REPLACE FUNCTION public."delivery_proof_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Delivery proof is immutable' USING ERRCODE='23514', CONSTRAINT='delivery_proof_immutable';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "delivery_proof_guard_trg" ON "DeliveryProof";
CREATE TRIGGER "delivery_proof_guard_trg"
BEFORE UPDATE OR DELETE ON "DeliveryProof"
FOR EACH ROW EXECUTE FUNCTION public."delivery_proof_guard"();

CREATE OR REPLACE FUNCTION public."shipment_event_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Shipment event is append-only' USING ERRCODE='23514', CONSTRAINT='shipment_event_immutable';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "shipment_event_guard_trg" ON "ShipmentEvent";
CREATE TRIGGER "shipment_event_guard_trg"
BEFORE UPDATE OR DELETE ON "ShipmentEvent"
FOR EACH ROW EXECUTE FUNCTION public."shipment_event_guard"();

-- ---------------------------------------------------------------------------
-- Fleet functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public."create_vehicle"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_code text,
  p_name text,
  p_plate_number text DEFAULT NULL,
  p_status text DEFAULT 'ACTIVE',
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_id uuid;
  v_status public."FleetStatus";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_fleet');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;
  IF p_code IS NULL OR btrim(p_code) = '' OR p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'Vehicle code and name are required' USING ERRCODE='23514', CONSTRAINT='vehicle_invalid';
  END IF;
  IF p_status NOT IN ('ACTIVE','INACTIVE') THEN
    RAISE EXCEPTION 'Invalid vehicle status' USING ERRCODE='23514', CONSTRAINT='vehicle_invalid';
  END IF;
  v_status := p_status::public."FleetStatus";

  INSERT INTO public."Vehicle"("organizationId","code","name","plateNumber","status","note")
  VALUES (p_org_id, btrim(p_code), btrim(p_name), NULLIF(btrim(COALESCE(p_plate_number,'')),''), v_status, p_note)
  RETURNING "id" INTO v_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.vehicle.created', 'Vehicle', v_id::text,
    jsonb_build_object('operation', p_operation, 'vehicleId', v_id, 'status', v_status::text));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Vehicle', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."update_vehicle"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_vehicle_id uuid,
  p_code text,
  p_name text,
  p_plate_number text DEFAULT NULL,
  p_status text DEFAULT 'ACTIVE',
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_existing public."Vehicle"%ROWTYPE;
  v_status public."FleetStatus";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_fleet');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;
  SELECT * INTO v_existing FROM public."Vehicle" v WHERE v."organizationId" = p_org_id AND v."id" = p_vehicle_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vehicle not found' USING ERRCODE='23514', CONSTRAINT='vehicle_not_found';
  END IF;
  IF p_code IS NULL OR btrim(p_code) = '' OR p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'Vehicle code and name are required' USING ERRCODE='23514', CONSTRAINT='vehicle_invalid';
  END IF;
  IF p_status NOT IN ('ACTIVE','INACTIVE') THEN
    RAISE EXCEPTION 'Invalid vehicle status' USING ERRCODE='23514', CONSTRAINT='vehicle_invalid';
  END IF;
  v_status := p_status::public."FleetStatus";

  UPDATE public."Vehicle"
  SET "code" = btrim(p_code),
      "name" = btrim(p_name),
      "plateNumber" = NULLIF(btrim(COALESCE(p_plate_number,'')), ''),
      "status" = v_status,
      "note" = p_note,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_vehicle_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.vehicle.updated', 'Vehicle', p_vehicle_id::text,
    jsonb_build_object('operation', p_operation, 'vehicleId', p_vehicle_id, 'status', v_status::text, 'previousStatus', v_existing."status"::text));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Vehicle', p_vehicle_id::text);
  RETURN p_vehicle_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."create_driver"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_code text,
  p_full_name text,
  p_phone text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_status text DEFAULT 'ACTIVE',
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_id uuid;
  v_status public."FleetStatus";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_fleet');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;
  IF p_code IS NULL OR btrim(p_code) = '' OR p_full_name IS NULL OR btrim(p_full_name) = '' THEN
    RAISE EXCEPTION 'Driver code and full name are required' USING ERRCODE='23514', CONSTRAINT='driver_invalid';
  END IF;
  IF p_status NOT IN ('ACTIVE','INACTIVE') THEN
    RAISE EXCEPTION 'Invalid driver status' USING ERRCODE='23514', CONSTRAINT='driver_invalid';
  END IF;
  v_status := p_status::public."FleetStatus";

  INSERT INTO public."Driver"("organizationId","code","fullName","phone","email","status","note")
  VALUES (p_org_id, btrim(p_code), btrim(p_full_name), NULLIF(btrim(COALESCE(p_phone,'')),''), NULLIF(btrim(COALESCE(p_email,'')),''), v_status, p_note)
  RETURNING "id" INTO v_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.driver.created', 'Driver', v_id::text,
    jsonb_build_object('operation', p_operation, 'driverId', v_id, 'status', v_status::text));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Driver', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."update_driver"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_driver_id uuid,
  p_code text,
  p_full_name text,
  p_phone text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_status text DEFAULT 'ACTIVE',
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_existing public."Driver"%ROWTYPE;
  v_status public."FleetStatus";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_fleet');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;
  SELECT * INTO v_existing FROM public."Driver" d WHERE d."organizationId" = p_org_id AND d."id" = p_driver_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver not found' USING ERRCODE='23514', CONSTRAINT='driver_not_found';
  END IF;
  IF p_code IS NULL OR btrim(p_code) = '' OR p_full_name IS NULL OR btrim(p_full_name) = '' THEN
    RAISE EXCEPTION 'Driver code and full name are required' USING ERRCODE='23514', CONSTRAINT='driver_invalid';
  END IF;
  IF p_status NOT IN ('ACTIVE','INACTIVE') THEN
    RAISE EXCEPTION 'Invalid driver status' USING ERRCODE='23514', CONSTRAINT='driver_invalid';
  END IF;
  v_status := p_status::public."FleetStatus";

  UPDATE public."Driver"
  SET "code" = btrim(p_code),
      "fullName" = btrim(p_full_name),
      "phone" = NULLIF(btrim(COALESCE(p_phone,'')), ''),
      "email" = NULLIF(btrim(COALESCE(p_email,'')), ''),
      "status" = v_status,
      "note" = p_note,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_driver_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.driver.updated', 'Driver', p_driver_id::text,
    jsonb_build_object('operation', p_operation, 'driverId', p_driver_id, 'status', v_status::text, 'previousStatus', v_existing."status"::text));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Driver', p_driver_id::text);
  RETURN p_driver_id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Delivery shipment functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public."create_delivery_shipment"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_sales_shipment_id uuid,
  p_vehicle_id uuid DEFAULT NULL,
  p_driver_id uuid DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_ss public."SalesShipment"%ROWTYPE;
  v_vehicle public."Vehicle"%ROWTYPE;
  v_driver public."Driver"%ROWTYPE;
  v_id uuid;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_shipment');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_ss
  FROM public."SalesShipment" ss
  WHERE ss."organizationId" = p_org_id AND ss."id" = p_sales_shipment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sales shipment not found' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_sales_shipment_not_found';
  END IF;
  IF v_ss."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Only POSTED sales shipments can be scheduled for delivery' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_sales_shipment_not_posted';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."DeliveryShipment" ds
    WHERE ds."organizationId" = p_org_id AND ds."salesShipmentId" = p_sales_shipment_id
  ) THEN
    RAISE EXCEPTION 'Delivery shipment already exists for sales shipment' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_exists';
  END IF;

  IF p_vehicle_id IS NOT NULL THEN
    SELECT * INTO v_vehicle FROM public."Vehicle" v WHERE v."organizationId" = p_org_id AND v."id" = p_vehicle_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Vehicle not found' USING ERRCODE='23514', CONSTRAINT='vehicle_not_found';
    END IF;
  END IF;
  IF p_driver_id IS NOT NULL THEN
    SELECT * INTO v_driver FROM public."Driver" d WHERE d."organizationId" = p_org_id AND d."id" = p_driver_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Driver not found' USING ERRCODE='23514', CONSTRAINT='driver_not_found';
    END IF;
  END IF;

  INSERT INTO public."DeliveryShipment"(
    "organizationId","salesShipmentId","vehicleId","driverId","status","createdByUserId","note"
  ) VALUES (
    p_org_id, p_sales_shipment_id, p_vehicle_id, p_driver_id, 'DRAFT', p_actor_user_id, p_note
  ) RETURNING "id" INTO v_id;

  INSERT INTO public."ShipmentEvent"("organizationId","shipmentId","eventType","actorUserId","note","metadata")
  VALUES (p_org_id, v_id, 'SHIPMENT_CREATED', p_actor_user_id, p_note,
    jsonb_build_object('salesShipmentId', p_sales_shipment_id, 'vehicleId', p_vehicle_id, 'driverId', p_driver_id));

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.shipment.created', 'DeliveryShipment', v_id::text,
    jsonb_build_object('operation', p_operation, 'shipmentId', v_id, 'salesShipmentId', p_sales_shipment_id, 'vehicleId', p_vehicle_id, 'driverId', p_driver_id, 'status', 'DRAFT'));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'DeliveryShipment', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."dispatch_delivery_shipment"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_shipment_id uuid,
  p_vehicle_id uuid DEFAULT NULL,
  p_driver_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_ship public."DeliveryShipment"%ROWTYPE;
  v_vehicle_id uuid;
  v_driver_id uuid;
  v_vehicle public."Vehicle"%ROWTYPE;
  v_driver public."Driver"%ROWTYPE;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_shipment');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_ship
  FROM public."DeliveryShipment" ds
  WHERE ds."organizationId" = p_org_id AND ds."id" = p_shipment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery shipment not found' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_not_found';
  END IF;
  IF v_ship."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only DRAFT delivery shipments can be dispatched' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
  END IF;

  v_vehicle_id := COALESCE(p_vehicle_id, v_ship."vehicleId");
  v_driver_id := COALESCE(p_driver_id, v_ship."driverId");
  IF v_vehicle_id IS NULL OR v_driver_id IS NULL THEN
    RAISE EXCEPTION 'Dispatch requires assigned vehicle and driver' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_dispatch_invalid';
  END IF;

  SELECT * INTO v_vehicle FROM public."Vehicle" v WHERE v."organizationId" = p_org_id AND v."id" = v_vehicle_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vehicle not found' USING ERRCODE='23514', CONSTRAINT='vehicle_not_found';
  END IF;
  IF v_vehicle."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Vehicle must be ACTIVE for dispatch' USING ERRCODE='23514', CONSTRAINT='vehicle_inactive';
  END IF;

  SELECT * INTO v_driver FROM public."Driver" d WHERE d."organizationId" = p_org_id AND d."id" = v_driver_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver not found' USING ERRCODE='23514', CONSTRAINT='driver_not_found';
  END IF;
  IF v_driver."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Driver must be ACTIVE for dispatch' USING ERRCODE='23514', CONSTRAINT='driver_inactive';
  END IF;

  UPDATE public."DeliveryShipment"
  SET "vehicleId" = v_vehicle_id,
      "driverId" = v_driver_id,
      "status" = 'IN_TRANSIT',
      "dispatchedByUserId" = p_actor_user_id,
      "dispatchedAt" = clock_timestamp(),
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_shipment_id;

  INSERT INTO public."ShipmentEvent"("organizationId","shipmentId","eventType","actorUserId","note","metadata")
  VALUES (p_org_id, p_shipment_id, 'SHIPMENT_DISPATCHED', p_actor_user_id, NULL,
    jsonb_build_object('vehicleId', v_vehicle_id, 'driverId', v_driver_id));

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.shipment.dispatched', 'DeliveryShipment', p_shipment_id::text,
    jsonb_build_object('operation', p_operation, 'shipmentId', p_shipment_id, 'status', 'IN_TRANSIT', 'previousStatus', 'DRAFT', 'vehicleId', v_vehicle_id, 'driverId', v_driver_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'DeliveryShipment', p_shipment_id::text);
  RETURN p_shipment_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."report_delivery_exception"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_shipment_id uuid,
  p_reason text,
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_ship public."DeliveryShipment"%ROWTYPE;
  v_exception_id uuid;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_shipment');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'Exception reason is required' USING ERRCODE='23514', CONSTRAINT='delivery_exception_reason_required';
  END IF;

  SELECT * INTO v_ship
  FROM public."DeliveryShipment" ds
  WHERE ds."organizationId" = p_org_id AND ds."id" = p_shipment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery shipment not found' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_not_found';
  END IF;
  IF v_ship."status" <> 'IN_TRANSIT' THEN
    RAISE EXCEPTION 'Only IN_TRANSIT delivery shipments can report an exception' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."DeliveryException" ex
    WHERE ex."organizationId" = p_org_id AND ex."shipmentId" = p_shipment_id AND ex."status" = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'Delivery shipment already has an open exception' USING ERRCODE='23514', CONSTRAINT='delivery_exception_already_open';
  END IF;

  INSERT INTO public."DeliveryException"("organizationId","shipmentId","status","reason","reportedByUserId","reportedAt","resolutionNote")
  VALUES (p_org_id, p_shipment_id, 'OPEN', btrim(p_reason), p_actor_user_id, clock_timestamp(), p_note)
  RETURNING "id" INTO v_exception_id;

  UPDATE public."DeliveryShipment"
  SET "status" = 'EXCEPTION', "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_shipment_id;

  INSERT INTO public."ShipmentEvent"("organizationId","shipmentId","eventType","actorUserId","note","metadata")
  VALUES (p_org_id, p_shipment_id, 'EXCEPTION_REPORTED', p_actor_user_id, p_note,
    jsonb_build_object('deliveryExceptionId', v_exception_id, 'reason', btrim(p_reason)));

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.shipment.exception_reported', 'DeliveryShipment', p_shipment_id::text,
    jsonb_build_object('operation', p_operation, 'shipmentId', p_shipment_id, 'deliveryExceptionId', v_exception_id, 'status', 'EXCEPTION', 'previousStatus', 'IN_TRANSIT', 'reason', btrim(p_reason)));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'DeliveryException', v_exception_id::text);
  RETURN v_exception_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."resolve_delivery_exception"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_shipment_id uuid,
  p_resolution_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_ship public."DeliveryShipment"%ROWTYPE;
  v_ex public."DeliveryException"%ROWTYPE;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_shipment');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_ship
  FROM public."DeliveryShipment" ds
  WHERE ds."organizationId" = p_org_id AND ds."id" = p_shipment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery shipment not found' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_not_found';
  END IF;
  IF v_ship."status" <> 'EXCEPTION' THEN
    RAISE EXCEPTION 'Only EXCEPTION delivery shipments can be resolved' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
  END IF;

  SELECT * INTO v_ex
  FROM public."DeliveryException" ex
  WHERE ex."organizationId" = p_org_id AND ex."shipmentId" = p_shipment_id AND ex."status" = 'OPEN'
  ORDER BY ex."reportedAt" DESC, ex."id" DESC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No open delivery exception found' USING ERRCODE='23514', CONSTRAINT='delivery_exception_not_found';
  END IF;

  UPDATE public."DeliveryException"
  SET "status" = 'RESOLVED',
      "resolvedByUserId" = p_actor_user_id,
      "resolvedAt" = clock_timestamp(),
      "resolutionNote" = p_resolution_note,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = v_ex."id";

  UPDATE public."DeliveryShipment"
  SET "status" = 'IN_TRANSIT', "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_shipment_id;

  INSERT INTO public."ShipmentEvent"("organizationId","shipmentId","eventType","actorUserId","note","metadata")
  VALUES (p_org_id, p_shipment_id, 'EXCEPTION_RESOLVED', p_actor_user_id, p_resolution_note,
    jsonb_build_object('deliveryExceptionId', v_ex."id"));

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.shipment.exception_resolved', 'DeliveryShipment', p_shipment_id::text,
    jsonb_build_object('operation', p_operation, 'shipmentId', p_shipment_id, 'deliveryExceptionId', v_ex."id", 'status', 'IN_TRANSIT', 'previousStatus', 'EXCEPTION'));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'DeliveryException', v_ex."id"::text);
  RETURN v_ex."id";
END;
$function$;

CREATE OR REPLACE FUNCTION public."confirm_delivery_shipment"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_shipment_id uuid,
  p_recipient_name text,
  p_delivered_at timestamptz,
  p_note text DEFAULT NULL,
  p_proof_reference text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_ship public."DeliveryShipment"%ROWTYPE;
  v_proof_id uuid;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.confirm_delivery');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;
  IF p_recipient_name IS NULL OR btrim(p_recipient_name) = '' THEN
    RAISE EXCEPTION 'Recipient name is required' USING ERRCODE='23514', CONSTRAINT='delivery_proof_invalid';
  END IF;
  IF p_delivered_at IS NULL THEN
    RAISE EXCEPTION 'Delivered at is required' USING ERRCODE='23514', CONSTRAINT='delivery_proof_invalid';
  END IF;

  SELECT * INTO v_ship
  FROM public."DeliveryShipment" ds
  WHERE ds."organizationId" = p_org_id AND ds."id" = p_shipment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery shipment not found' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_not_found';
  END IF;
  IF v_ship."status" <> 'IN_TRANSIT' THEN
    RAISE EXCEPTION 'Only IN_TRANSIT delivery shipments can be confirmed delivered' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."DeliveryException" ex
    WHERE ex."organizationId" = p_org_id AND ex."shipmentId" = p_shipment_id AND ex."status" = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'Open delivery exception must be resolved before delivery confirmation' USING ERRCODE='23514', CONSTRAINT='delivery_exception_open';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."DeliveryProof" dp
    WHERE dp."organizationId" = p_org_id AND dp."shipmentId" = p_shipment_id
  ) THEN
    RAISE EXCEPTION 'Delivery proof already exists' USING ERRCODE='23514', CONSTRAINT='delivery_proof_exists';
  END IF;

  INSERT INTO public."DeliveryProof"("organizationId","shipmentId","recipientName","deliveredAt","proofReference","note","createdByUserId")
  VALUES (p_org_id, p_shipment_id, btrim(p_recipient_name), p_delivered_at, NULLIF(btrim(COALESCE(p_proof_reference,'')),''), p_note, p_actor_user_id)
  RETURNING "id" INTO v_proof_id;

  UPDATE public."DeliveryShipment"
  SET "status" = 'DELIVERED',
      "deliveredByUserId" = p_actor_user_id,
      "deliveredAt" = p_delivered_at,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_shipment_id;

  INSERT INTO public."ShipmentEvent"("organizationId","shipmentId","eventType","actorUserId","note","metadata")
  VALUES (p_org_id, p_shipment_id, 'DELIVERY_CONFIRMED', p_actor_user_id, p_note,
    jsonb_build_object('deliveryProofId', v_proof_id, 'recipientName', btrim(p_recipient_name), 'deliveredAt', p_delivered_at, 'proofReference', NULLIF(btrim(COALESCE(p_proof_reference,'')),'')));

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.shipment.delivered', 'DeliveryShipment', p_shipment_id::text,
    jsonb_build_object('operation', p_operation, 'shipmentId', p_shipment_id, 'deliveryProofId', v_proof_id, 'status', 'DELIVERED', 'previousStatus', 'IN_TRANSIT', 'recipientName', btrim(p_recipient_name), 'deliveredAt', p_delivered_at::text, 'proofReference', NULLIF(btrim(COALESCE(p_proof_reference,'')),'')));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'DeliveryProof', v_proof_id::text);
  RETURN v_proof_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."cancel_delivery_shipment"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_shipment_id uuid,
  p_reason text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_ship public."DeliveryShipment"%ROWTYPE;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'transportation.manage_shipment');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_ship
  FROM public."DeliveryShipment" ds
  WHERE ds."organizationId" = p_org_id AND ds."id" = p_shipment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery shipment not found' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_not_found';
  END IF;
  IF v_ship."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only DRAFT delivery shipments can be cancelled' USING ERRCODE='23514', CONSTRAINT='delivery_shipment_status_invalid';
  END IF;

  UPDATE public."DeliveryShipment"
  SET "status" = 'CANCELLED',
      "cancelledByUserId" = p_actor_user_id,
      "cancelledAt" = clock_timestamp(),
      "cancelReason" = p_reason,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_shipment_id;

  INSERT INTO public."ShipmentEvent"("organizationId","shipmentId","eventType","actorUserId","note","metadata")
  VALUES (p_org_id, p_shipment_id, 'SHIPMENT_CANCELLED', p_actor_user_id, p_reason,
    jsonb_build_object('previousStatus', v_ship."status"::text, 'reason', p_reason));

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'transportation.shipment.cancelled', 'DeliveryShipment', p_shipment_id::text,
    jsonb_build_object('operation', p_operation, 'shipmentId', p_shipment_id, 'status', 'CANCELLED', 'previousStatus', v_ship."status"::text, 'reason', p_reason));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'DeliveryShipment', p_shipment_id::text);
  RETURN p_shipment_id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Grants / revokes
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public."Vehicle" FROM PUBLIC;
REVOKE ALL ON TABLE public."Driver" FROM PUBLIC;
REVOKE ALL ON TABLE public."DeliveryShipment" FROM PUBLIC;
REVOKE ALL ON TABLE public."DeliveryProof" FROM PUBLIC;
REVOKE ALL ON TABLE public."DeliveryException" FROM PUBLIC;
REVOKE ALL ON TABLE public."ShipmentEvent" FROM PUBLIC;
GRANT SELECT ON TABLE public."Vehicle" TO stockflow_runtime;
GRANT SELECT ON TABLE public."Driver" TO stockflow_runtime;
GRANT SELECT ON TABLE public."DeliveryShipment" TO stockflow_runtime;
GRANT SELECT ON TABLE public."DeliveryProof" TO stockflow_runtime;
GRANT SELECT ON TABLE public."DeliveryException" TO stockflow_runtime;
GRANT SELECT ON TABLE public."ShipmentEvent" TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."delivery_shipment_guard"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."delivery_exception_guard"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."delivery_proof_guard"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."shipment_event_guard"() FROM PUBLIC;

REVOKE ALL ON FUNCTION public."create_vehicle"(uuid, uuid, text, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."create_vehicle"(uuid, uuid, text, text, text, text, text, text, text, text) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."update_vehicle"(uuid, uuid, text, text, text, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."update_vehicle"(uuid, uuid, text, text, text, uuid, text, text, text, text, text) TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."create_driver"(uuid, uuid, text, text, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."create_driver"(uuid, uuid, text, text, text, text, text, text, text, text, text) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."update_driver"(uuid, uuid, text, text, text, uuid, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."update_driver"(uuid, uuid, text, text, text, uuid, text, text, text, text, text, text) TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."create_delivery_shipment"(uuid, uuid, text, text, text, uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."create_delivery_shipment"(uuid, uuid, text, text, text, uuid, uuid, uuid, text) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."dispatch_delivery_shipment"(uuid, uuid, text, text, text, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."dispatch_delivery_shipment"(uuid, uuid, text, text, text, uuid, uuid, uuid) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."report_delivery_exception"(uuid, uuid, text, text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."report_delivery_exception"(uuid, uuid, text, text, text, uuid, text, text) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."resolve_delivery_exception"(uuid, uuid, text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."resolve_delivery_exception"(uuid, uuid, text, text, text, uuid, text) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."confirm_delivery_shipment"(uuid, uuid, text, text, text, uuid, text, timestamptz, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."confirm_delivery_shipment"(uuid, uuid, text, text, text, uuid, text, timestamptz, text, text) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."cancel_delivery_shipment"(uuid, uuid, text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."cancel_delivery_shipment"(uuid, uuid, text, text, text, uuid, text) TO stockflow_runtime;
