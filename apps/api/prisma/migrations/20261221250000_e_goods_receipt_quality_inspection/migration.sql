-- Migration 20261221250000_e_goods_receipt_quality_inspection
-- Slice E: Goods Receipt Quality Inspection (minimum authorized scope).
-- Additive only. Preserves prior migrations, DB functions, idempotency
-- operations, and audit allow-lists (rebuilt from the latest Slice D state,
-- never a stale snapshot).
--
-- Baseline semantics (documented):
-- * One QualityInspection per goods receipt; one InspectionItem per
--   GoodsReceiptLine whose destinationState is QUARANTINED, covering the full
--   line quantity. Only POSTED goods receipts are inspectable.
-- * InspectionItem decision: PENDING -> PASSED | FAILED | QUARANTINED.
--   FAILED requires dispositionKind SCRAP or RETURN_TO_SUPPLIER.
-- * PASSED releases quarantined stock only when the inspection is approved by a
--   different actor, using a QUARANTINE_RELEASE movement (QUARANTINED->ON_HAND,
--   same warehouse/location/lot). Recording PASSED alone does not move stock.
-- * FAILED approval executes SCRAP or SUPPLIER_RETURN from QUARANTINED.
--   RETURN_TO_SUPPLIER is an inventory-side movement only (no SupplierReturn
--   document is created) -- same documented assumption as Slice D.
-- * QUARANTINED items remain in quarantine after approval (no movement).
-- * Approval status: FAILED if any FAILED item; else QUARANTINED if any
--   QUARANTINED item; else PASSED. Approver must differ from the inspection
--   creator and from every item decision recorder (SoD, DB + trigger).

CREATE TYPE "QualityInspectionStatus" AS ENUM ('PENDING', 'PASSED', 'FAILED', 'QUARANTINED');
CREATE TYPE "InspectionDispositionKind" AS ENUM ('SCRAP', 'RETURN_TO_SUPPLIER');

CREATE TABLE "QualityInspection" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "goodsReceiptId" UUID NOT NULL,
  "status" "QualityInspectionStatus" NOT NULL DEFAULT 'PENDING',
  "inspectedByUserId" UUID NOT NULL,
  "inspectedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedByUserId" UUID,
  "approvedAt" TIMESTAMPTZ(6),
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "QualityInspection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "QualityInspection_org_id_uq" ON "QualityInspection"("organizationId", "id");
CREATE UNIQUE INDEX "QualityInspection_org_receipt_uq" ON "QualityInspection"("organizationId", "goodsReceiptId");
CREATE INDEX "QualityInspection_org_status_idx" ON "QualityInspection"("organizationId", "status");

ALTER TABLE "QualityInspection"
  ADD CONSTRAINT "QualityInspection_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "QualityInspection"
  ADD CONSTRAINT "QualityInspection_org_receipt_fkey"
  FOREIGN KEY ("organizationId", "goodsReceiptId") REFERENCES "GoodsReceipt"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "QualityInspection"
  ADD CONSTRAINT "QualityInspection_org_inspector_fkey"
  FOREIGN KEY ("organizationId", "inspectedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "QualityInspection"
  ADD CONSTRAINT "QualityInspection_org_approver_fkey"
  FOREIGN KEY ("organizationId", "approvedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "QualityInspection"
  ADD CONSTRAINT "QualityInspection_status_shape_chk"
  CHECK (
    ("status" = 'PENDING' AND "approvedByUserId" IS NULL AND "approvedAt" IS NULL)
    OR
    ("status" <> 'PENDING' AND "approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL)
  );
ALTER TABLE "QualityInspection"
  ADD CONSTRAINT "QualityInspection_sod_chk"
  CHECK ("approvedByUserId" IS NULL OR "approvedByUserId" <> "inspectedByUserId");

CREATE TABLE "InspectionItem" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "qualityInspectionId" UUID NOT NULL,
  "goodsReceiptLineId" UUID NOT NULL,
  "status" "QualityInspectionStatus" NOT NULL DEFAULT 'PENDING',
  "dispositionKind" "InspectionDispositionKind",
  "recordedByUserId" UUID NOT NULL,
  "movementId" UUID,
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InspectionItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InspectionItem_org_id_uq" ON "InspectionItem"("organizationId", "id");
CREATE UNIQUE INDEX "InspectionItem_org_inspection_line_uq" ON "InspectionItem"("organizationId", "qualityInspectionId", "goodsReceiptLineId");
CREATE UNIQUE INDEX "InspectionItem_org_line_uq" ON "InspectionItem"("organizationId", "goodsReceiptLineId");
CREATE INDEX "InspectionItem_org_inspection_idx" ON "InspectionItem"("organizationId", "qualityInspectionId");
CREATE INDEX "InspectionItem_org_status_idx" ON "InspectionItem"("organizationId", "status");

ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_org_inspection_fkey"
  FOREIGN KEY ("organizationId", "qualityInspectionId") REFERENCES "QualityInspection"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_org_line_fkey"
  FOREIGN KEY ("organizationId", "goodsReceiptLineId") REFERENCES "GoodsReceiptLine"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_org_recorder_fkey"
  FOREIGN KEY ("organizationId", "recordedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_org_movement_fkey"
  FOREIGN KEY ("organizationId", "movementId") REFERENCES "StockMovement"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_status_disposition_chk"
  CHECK (
    ("status" = 'FAILED' AND "dispositionKind" IS NOT NULL)
    OR
    ("status" <> 'FAILED' AND "dispositionKind" IS NULL)
  );
ALTER TABLE "InspectionItem"
  ADD CONSTRAINT "InspectionItem_movement_shape_chk"
  CHECK ("status" IN ('PASSED', 'FAILED') OR "movementId" IS NULL);

-- Idempotency operation allow-list additive extension (E-slice).
-- Includes all prior operations (through D) plus quality inspection ops.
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
  'quality_inspection.create'::text,'quality_inspection.record_item'::text,'quality_inspection.approve'::text
])));

-- Audit allow-list additive extension (based on latest D + quality keys).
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
    'qualityInspectionId','inspectionItemId','recordedByUserId'
  ]::text[];
$fn$;

-- ---------------------------------------------------------------------------
-- Permission seeds (minimum quality permissions)
-- ---------------------------------------------------------------------------
INSERT INTO public."Permission" ("code", "module", "description")
VALUES
  ('quality.read', 'quality', 'Read goods receipt quality inspections'),
  ('quality.inspect', 'quality', 'Create quality inspections and record inspection item decisions'),
  ('quality.approve', 'quality', 'Approve quality inspections and execute quarantine release or failed disposition')
ON CONFLICT ("code") DO UPDATE SET "module" = EXCLUDED."module", "description" = EXCLUDED."description";

INSERT INTO public."RolePermission" ("organizationId", "roleId", "permissionCode")
SELECT r."organizationId", r."id", p."code"
FROM public."Role" r
JOIN public."Permission" p ON p."code" IN ('quality.read','quality.inspect','quality.approve')
WHERE r."code" = 'ORG_ADMIN'
ON CONFLICT ("organizationId", "roleId", "permissionCode") DO NOTHING;

-- ---------------------------------------------------------------------------
-- Guards / triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public."quality_guard_inspection"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_items int;
  v_pending int;
  v_failed int;
  v_quarantined int;
  v_non_passed int;
  v_bad_movement int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Quality inspection is immutable' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."approvedByUserId" IS NOT NULL OR NEW."approvedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'New quality inspection must be PENDING' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW."organizationId" <> OLD."organizationId"
     OR NEW."goodsReceiptId" <> OLD."goodsReceiptId"
     OR NEW."inspectedByUserId" <> OLD."inspectedByUserId"
     OR NEW."inspectedAt" <> OLD."inspectedAt"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Quality inspection identity is immutable' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;

  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Approved quality inspection is immutable' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;

  IF NEW."status" NOT IN ('PASSED','FAILED','QUARANTINED') THEN
    RAISE EXCEPTION 'Invalid quality inspection transition' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
  END IF;
  IF NEW."approvedByUserId" IS NULL OR NEW."approvedAt" IS NULL THEN
    RAISE EXCEPTION 'Approved quality inspection requires approver and approvedAt' USING ERRCODE='23514', CONSTRAINT='quality_inspection_approval_invalid';
  END IF;
  IF NEW."approvedByUserId" = OLD."inspectedByUserId" THEN
    RAISE EXCEPTION 'Inspector cannot approve quality inspection' USING ERRCODE='23514', CONSTRAINT='quality_inspection_sod_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."InspectionItem" i
    WHERE i."organizationId" = OLD."organizationId"
      AND i."qualityInspectionId" = OLD."id"
      AND i."recordedByUserId" = NEW."approvedByUserId"
  ) THEN
    RAISE EXCEPTION 'Inspection recorder cannot approve quality inspection' USING ERRCODE='23514', CONSTRAINT='quality_inspection_sod_violation';
  END IF;

  SELECT count(*)::int,
         count(*) FILTER (WHERE "status" = 'PENDING')::int,
         count(*) FILTER (WHERE "status" = 'FAILED')::int,
         count(*) FILTER (WHERE "status" = 'QUARANTINED')::int,
         count(*) FILTER (WHERE "status" <> 'PASSED')::int
  INTO v_items, v_pending, v_failed, v_quarantined, v_non_passed
  FROM public."InspectionItem" i
  WHERE i."organizationId" = OLD."organizationId"
    AND i."qualityInspectionId" = OLD."id";

  IF v_items = 0 THEN
    RAISE EXCEPTION 'Quality inspection has no items' USING ERRCODE='23514', CONSTRAINT='quality_inspection_no_items';
  END IF;
  IF v_pending > 0 THEN
    RAISE EXCEPTION 'Quality inspection has undecided items' USING ERRCODE='23514', CONSTRAINT='quality_inspection_incomplete';
  END IF;

  IF NEW."status" = 'PASSED' AND v_non_passed > 0 THEN
    RAISE EXCEPTION 'PASSED inspection requires all items PASSED' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
  ELSIF NEW."status" = 'FAILED' AND v_failed = 0 THEN
    RAISE EXCEPTION 'FAILED inspection requires at least one FAILED item' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
  ELSIF NEW."status" = 'QUARANTINED' AND (v_failed > 0 OR v_quarantined = 0) THEN
    RAISE EXCEPTION 'QUARANTINED inspection requires quarantined items and no failed items' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
  END IF;

  SELECT count(*)::int INTO v_bad_movement
  FROM public."InspectionItem" i
  WHERE i."organizationId" = OLD."organizationId"
    AND i."qualityInspectionId" = OLD."id"
    AND (
      (i."status" IN ('PASSED','FAILED') AND i."movementId" IS NULL)
      OR (i."status" = 'QUARANTINED' AND i."movementId" IS NOT NULL)
    );
  IF v_bad_movement > 0 THEN
    RAISE EXCEPTION 'Inspection items are missing execution movements' USING ERRCODE='23514', CONSTRAINT='quality_inspection_approval_invalid';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "QualityInspection_guard_trg" ON "QualityInspection";
CREATE TRIGGER "QualityInspection_guard_trg"
BEFORE INSERT OR UPDATE OR DELETE ON "QualityInspection"
FOR EACH ROW EXECUTE FUNCTION public."quality_guard_inspection"();

CREATE OR REPLACE FUNCTION public."quality_guard_inspection_item"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_status public."QualityInspectionStatus";
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Inspection item is immutable' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."dispositionKind" IS NOT NULL OR NEW."movementId" IS NOT NULL THEN
      RAISE EXCEPTION 'New inspection item must be PENDING' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_invalid';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW."organizationId" <> OLD."organizationId"
     OR NEW."qualityInspectionId" <> OLD."qualityInspectionId"
     OR NEW."goodsReceiptLineId" <> OLD."goodsReceiptLineId"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Inspection item identity is immutable' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;

  SELECT q."status" INTO v_status
  FROM public."QualityInspection" q
  WHERE q."organizationId" = OLD."organizationId" AND q."id" = OLD."qualityInspectionId";
  IF NOT FOUND OR v_status <> 'PENDING' THEN
    RAISE EXCEPTION 'Inspection item belongs to a finalized inspection' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;

  IF OLD."status" = 'PENDING' THEN
    IF NEW."status" NOT IN ('PASSED','FAILED','QUARANTINED') THEN
      RAISE EXCEPTION 'Invalid inspection item decision' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_invalid';
    END IF;
    IF NEW."movementId" IS NOT NULL THEN
      RAISE EXCEPTION 'Item decision cannot set movement before approval' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_invalid';
    END IF;
    IF NEW."status" = 'FAILED' AND NEW."dispositionKind" IS NULL THEN
      RAISE EXCEPTION 'FAILED inspection item requires disposition' USING ERRCODE='23514', CONSTRAINT='quality_inspection_disposition_invalid';
    END IF;
    IF NEW."status" <> 'FAILED' AND NEW."dispositionKind" IS NOT NULL THEN
      RAISE EXCEPTION 'Disposition is only allowed for FAILED inspection item' USING ERRCODE='23514', CONSTRAINT='quality_inspection_disposition_invalid';
    END IF;
    RETURN NEW;
  END IF;

  -- Decided item: only approval may set movementId (once, non-null).
  IF NEW."status" <> OLD."status"
     OR NEW."dispositionKind" IS DISTINCT FROM OLD."dispositionKind"
     OR NEW."recordedByUserId" <> OLD."recordedByUserId"
     OR NEW."note" IS DISTINCT FROM OLD."note" THEN
    RAISE EXCEPTION 'Decided inspection item is immutable' USING ERRCODE='23514', CONSTRAINT='quality_inspection_immutable';
  END IF;
  IF OLD."movementId" IS NOT NULL OR NEW."movementId" IS NULL THEN
    RAISE EXCEPTION 'Inspection item movement can only be set once at approval' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_invalid';
  END IF;
  IF OLD."status" = 'QUARANTINED' THEN
    RAISE EXCEPTION 'Quarantined item cannot receive a movement' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_invalid';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS "InspectionItem_guard_trg" ON "InspectionItem";
CREATE TRIGGER "InspectionItem_guard_trg"
BEFORE INSERT OR UPDATE OR DELETE ON "InspectionItem"
FOR EACH ROW EXECUTE FUNCTION public."quality_guard_inspection_item"();

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public."create_quality_inspection"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_goods_receipt_id uuid,
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_gr public."GoodsReceipt"%ROWTYPE;
  v_line record;
  v_id uuid;
  v_line_count int := 0;
  v_null_movement int := 0;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'quality.inspect');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_gr
  FROM public."GoodsReceipt" gr
  WHERE gr."organizationId" = p_org_id AND gr."id" = p_goods_receipt_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Goods receipt not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_goods_receipt_not_found';
  END IF;
  IF v_gr."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Only POSTED goods receipts can be inspected' USING ERRCODE='23514', CONSTRAINT='quality_inspection_receipt_not_posted';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."QualityInspection" q
    WHERE q."organizationId" = p_org_id AND q."goodsReceiptId" = p_goods_receipt_id
  ) THEN
    RAISE EXCEPTION 'Quality inspection already exists for goods receipt' USING ERRCODE='23514', CONSTRAINT='quality_inspection_exists';
  END IF;

  SELECT count(*)::int,
         count(*) FILTER (WHERE l."movementId" IS NULL)::int
  INTO v_line_count, v_null_movement
  FROM public."GoodsReceiptLine" l
  WHERE l."organizationId" = p_org_id
    AND l."goodsReceiptId" = p_goods_receipt_id
    AND l."destinationState" = 'QUARANTINED';
  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'Goods receipt has no QUARANTINED lines' USING ERRCODE='23514', CONSTRAINT='quality_inspection_no_quarantined_lines';
  END IF;
  IF v_null_movement > 0 THEN
    RAISE EXCEPTION 'Goods receipt line has no posted movement' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_not_posted';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."InspectionItem" ii
    WHERE ii."organizationId" = p_org_id
      AND ii."goodsReceiptLineId" IN (
        SELECT l."id" FROM public."GoodsReceiptLine" l
        WHERE l."organizationId" = p_org_id
          AND l."goodsReceiptId" = p_goods_receipt_id
          AND l."destinationState" = 'QUARANTINED'
      )
  ) THEN
    RAISE EXCEPTION 'Inspection item already exists for goods receipt line' USING ERRCODE='23514', CONSTRAINT='quality_inspection_exists';
  END IF;

  INSERT INTO public."QualityInspection"(
    "organizationId","goodsReceiptId","status","inspectedByUserId","inspectedAt","note"
  ) VALUES (
    p_org_id, p_goods_receipt_id, 'PENDING', p_actor_user_id, clock_timestamp(), p_note
  ) RETURNING "id" INTO v_id;

  FOR v_line IN
    SELECT l.* FROM public."GoodsReceiptLine" l
    WHERE l."organizationId" = p_org_id
      AND l."goodsReceiptId" = p_goods_receipt_id
      AND l."destinationState" = 'QUARANTINED'
    ORDER BY l."lineNo" ASC, l."id" ASC
    FOR UPDATE
  LOOP
    INSERT INTO public."InspectionItem"(
      "organizationId","qualityInspectionId","goodsReceiptLineId","status","recordedByUserId","note"
    ) VALUES (
      p_org_id, v_id, v_line."id", 'PENDING', p_actor_user_id, NULL
    );
  END LOOP;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'quality.inspection.created', 'QualityInspection', v_id::text,
    jsonb_build_object('operation', p_operation, 'qualityInspectionId', v_id, 'goodsReceiptId', p_goods_receipt_id,
      'status', 'PENDING', 'inspectedByUserId', p_actor_user_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'QualityInspection', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."record_inspection_item"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_item_id uuid,
  p_status text,
  p_disposition_kind text DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_item public."InspectionItem"%ROWTYPE;
  v_insp public."QualityInspection"%ROWTYPE;
  v_line public."GoodsReceiptLine"%ROWTYPE;
  v_disposition public."InspectionDispositionKind";
  v_prev public."QualityInspectionStatus";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'quality.inspect');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  IF p_status NOT IN ('PASSED','FAILED','QUARANTINED') THEN
    RAISE EXCEPTION 'Invalid inspection item status' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_invalid';
  END IF;
  IF p_status = 'FAILED' THEN
    IF p_disposition_kind IS NULL OR p_disposition_kind NOT IN ('SCRAP','RETURN_TO_SUPPLIER') THEN
      RAISE EXCEPTION 'FAILED item requires disposition SCRAP or RETURN_TO_SUPPLIER' USING ERRCODE='23514', CONSTRAINT='quality_inspection_disposition_invalid';
    END IF;
    v_disposition := p_disposition_kind::public."InspectionDispositionKind";
  ELSE
    IF p_disposition_kind IS NOT NULL THEN
      RAISE EXCEPTION 'Disposition is only allowed for FAILED items' USING ERRCODE='23514', CONSTRAINT='quality_inspection_disposition_invalid';
    END IF;
    v_disposition := NULL;
  END IF;

  SELECT * INTO v_item
  FROM public."InspectionItem" ii
  WHERE ii."organizationId" = p_org_id AND ii."id" = p_item_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inspection item not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_not_found';
  END IF;

  SELECT * INTO v_insp
  FROM public."QualityInspection" q
  WHERE q."organizationId" = p_org_id AND q."id" = v_item."qualityInspectionId"
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quality inspection not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_not_found';
  END IF;
  IF v_insp."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Quality inspection is not PENDING' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
  END IF;
  IF v_item."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Inspection item decision already recorded' USING ERRCODE='23514', CONSTRAINT='quality_inspection_item_already_recorded';
  END IF;

  SELECT * INTO v_line
  FROM public."GoodsReceiptLine" l
  WHERE l."organizationId" = p_org_id AND l."id" = v_item."goodsReceiptLineId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Goods receipt line not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_not_found';
  END IF;
  IF v_line."goodsReceiptId" <> v_insp."goodsReceiptId" THEN
    RAISE EXCEPTION 'Inspection item line does not belong to receipt' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_mismatch';
  END IF;
  IF v_line."destinationState" <> 'QUARANTINED' THEN
    RAISE EXCEPTION 'Only QUARANTINED goods receipt lines can be inspected' USING ERRCODE='23514', CONSTRAINT='quality_inspection_not_quarantined';
  END IF;
  IF v_line."movementId" IS NULL THEN
    RAISE EXCEPTION 'Goods receipt line has no posted movement' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_not_posted';
  END IF;

  v_prev := v_item."status";
  UPDATE public."InspectionItem"
  SET "status" = p_status::public."QualityInspectionStatus",
      "dispositionKind" = v_disposition,
      "recordedByUserId" = p_actor_user_id,
      "note" = p_note,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = v_item."id";

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'quality.inspection.item_recorded', 'InspectionItem', v_item."id"::text,
    jsonb_build_object('operation', p_operation, 'qualityInspectionId', v_insp."id", 'inspectionItemId', v_item."id",
      'goodsReceiptId', v_insp."goodsReceiptId", 'goodsReceiptLineId', v_item."goodsReceiptLineId",
      'status', p_status, 'previousStatus', v_prev::text, 'dispositionKind', COALESCE(v_disposition::text, NULL),
      'inspectedByUserId', p_actor_user_id, 'recordedByUserId', p_actor_user_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'InspectionItem', v_item."id"::text);
  RETURN v_item."id";
END;
$function$;

CREATE OR REPLACE FUNCTION public."approve_quality_inspection"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_inspection_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_insp public."QualityInspection"%ROWTYPE;
  v_gr public."GoodsReceipt"%ROWTYPE;
  v_item record;
  v_line public."GoodsReceiptLine"%ROWTYPE;
  v_pol public."PurchaseOrderLine"%ROWTYPE;
  v_product public."Product"%ROWTYPE;
  v_wh public."Warehouse"%ROWTYPE;
  v_loc public."StorageLocation"%ROWTYPE;
  v_serial_ids uuid[];
  v_movement_id uuid;
  v_type public."MovementType";
  v_dest_wh uuid;
  v_dest_loc uuid;
  v_dest_lot uuid;
  v_source_state public."MovementState";
  v_dest_state public."MovementState";
  v_ref_type text;
  v_leg int := 0;
  v_item_count int := 0;
  v_any_failed boolean := false;
  v_any_quarantined boolean := false;
  v_final public."QualityInspectionStatus";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'quality.approve');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_insp
  FROM public."QualityInspection" q
  WHERE q."organizationId" = p_org_id AND q."id" = p_inspection_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quality inspection not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_not_found';
  END IF;
  IF v_insp."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Only PENDING quality inspection can be approved' USING ERRCODE='23514', CONSTRAINT='quality_inspection_status_invalid';
  END IF;
  IF v_insp."inspectedByUserId" = p_actor_user_id THEN
    RAISE EXCEPTION 'Inspector cannot approve quality inspection' USING ERRCODE='23514', CONSTRAINT='quality_inspection_sod_violation';
  END IF;

  SELECT * INTO v_gr
  FROM public."GoodsReceipt" gr
  WHERE gr."organizationId" = p_org_id AND gr."id" = v_insp."goodsReceiptId"
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Goods receipt not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_goods_receipt_not_found';
  END IF;
  IF v_gr."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Only POSTED goods receipts can be approved for inspection' USING ERRCODE='23514', CONSTRAINT='quality_inspection_receipt_not_posted';
  END IF;

  FOR v_item IN
    SELECT ii.* FROM public."InspectionItem" ii
    WHERE ii."organizationId" = p_org_id AND ii."qualityInspectionId" = p_inspection_id
    ORDER BY ii."createdAt" ASC, ii."id" ASC
    FOR UPDATE
  LOOP
    v_item_count := v_item_count + 1;

    IF v_item."status" = 'PENDING' THEN
      RAISE EXCEPTION 'Quality inspection has undecided item' USING ERRCODE='23514', CONSTRAINT='quality_inspection_incomplete';
    END IF;
    IF v_item."recordedByUserId" = p_actor_user_id THEN
      RAISE EXCEPTION 'Inspection recorder cannot approve quality inspection' USING ERRCODE='23514', CONSTRAINT='quality_inspection_sod_violation';
    END IF;

    SELECT * INTO v_line
    FROM public."GoodsReceiptLine" l
    WHERE l."organizationId" = p_org_id AND l."id" = v_item."goodsReceiptLineId"
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Goods receipt line not found' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_not_found';
    END IF;
    IF v_line."goodsReceiptId" <> v_insp."goodsReceiptId" THEN
      RAISE EXCEPTION 'Inspection item line does not belong to receipt' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_mismatch';
    END IF;
    IF v_line."destinationState" <> 'QUARANTINED' THEN
      RAISE EXCEPTION 'Only QUARANTINED goods receipt lines can be dispositioned' USING ERRCODE='23514', CONSTRAINT='quality_inspection_not_quarantined';
    END IF;
    IF v_line."movementId" IS NULL THEN
      RAISE EXCEPTION 'Goods receipt line has no posted movement' USING ERRCODE='23514', CONSTRAINT='quality_inspection_line_not_posted';
    END IF;

    IF v_item."status" = 'QUARANTINED' THEN
      v_any_quarantined := true;
      CONTINUE;
    END IF;

    IF v_item."status" = 'FAILED' THEN
      v_any_failed := true;
    END IF;

    SELECT * INTO v_pol
    FROM public."PurchaseOrderLine" pol
    WHERE pol."organizationId" = p_org_id AND pol."id" = v_line."purchaseOrderLineId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PO line not found' USING ERRCODE='23514', CONSTRAINT='purchase_order_line_not_found';
    END IF;
    SELECT * INTO v_product FROM public."Product" p
    WHERE p."organizationId" = p_org_id AND p."id" = v_pol."productId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product not found' USING ERRCODE='23514', CONSTRAINT='product_not_found';
    END IF;
    SELECT * INTO v_wh FROM public."Warehouse" w
    WHERE w."organizationId" = p_org_id AND w."id" = v_pol."destinationWarehouseId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Warehouse not found' USING ERRCODE='23514', CONSTRAINT='warehouse_not_found';
    END IF;
    SELECT * INTO v_loc FROM public."StorageLocation" sloc
    WHERE sloc."organizationId" = p_org_id
      AND sloc."warehouseId" = v_pol."destinationWarehouseId"
      AND sloc."id" = v_pol."destinationStorageLocationId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Location not found' USING ERRCODE='23514', CONSTRAINT='storage_location_not_found';
    END IF;
    IF v_product."status" <> 'ACTIVE' OR v_wh."status" <> 'ACTIVE' OR v_loc."status" <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Inactive master data cannot receive inspection movement' USING ERRCODE='23514', CONSTRAINT='inactive_placement';
    END IF;

    v_serial_ids := ARRAY(
      SELECT gls."productSerialId" FROM public."GoodsReceiptLineSerial" gls
      WHERE gls."organizationId" = p_org_id AND gls."goodsReceiptLineId" = v_line."id"
      ORDER BY gls."productSerialId"
    );

    IF v_item."status" = 'PASSED' THEN
      -- Explicit authorized passing decision releases quarantined stock.
      v_type := 'QUARANTINE_RELEASE'::public."MovementType";
      v_dest_wh := v_pol."destinationWarehouseId";
      v_dest_loc := v_pol."destinationStorageLocationId";
      v_dest_lot := v_line."lotId";
      v_source_state := 'QUARANTINED'::public."MovementState";
      v_dest_state := 'ON_HAND'::public."MovementState";
      v_ref_type := 'QUALITY_INSPECTION_PASS';
    ELSIF v_item."status" = 'FAILED' AND v_item."dispositionKind" = 'SCRAP' THEN
      v_type := 'SCRAP'::public."MovementType";
      v_dest_wh := NULL; v_dest_loc := NULL; v_dest_lot := NULL;
      v_source_state := 'QUARANTINED'::public."MovementState";
      v_dest_state := 'ON_HAND'::public."MovementState";
      v_ref_type := 'QUALITY_INSPECTION_SCRAP';
    ELSIF v_item."status" = 'FAILED' AND v_item."dispositionKind" = 'RETURN_TO_SUPPLIER' THEN
      -- Inventory-side effect only (no SupplierReturn document created). Documented assumption.
      v_type := 'SUPPLIER_RETURN'::public."MovementType";
      v_dest_wh := NULL; v_dest_loc := NULL; v_dest_lot := NULL;
      v_source_state := 'QUARANTINED'::public."MovementState";
      v_dest_state := 'ON_HAND'::public."MovementState";
      v_ref_type := 'QUALITY_INSPECTION_RETURN_TO_SUPPLIER';
    ELSE
      RAISE EXCEPTION 'Invalid inspection item disposition' USING ERRCODE='23514', CONSTRAINT='quality_inspection_disposition_invalid';
    END IF;

    PERFORM public."inventory_acquire_sorted_locks"(
      ARRAY[]::text[],
      ARRAY[public."inventory_balance_key_locks"(p_org_id, v_pol."productId", v_pol."destinationWarehouseId", v_pol."destinationStorageLocationId", v_line."lotId")]
    );

    v_leg := v_leg + 1;
    BEGIN
      v_movement_id := public."inventory_apply_movement"(
        p_org_id,
        p_actor_user_id,
        p_operation,
        p_idempotency_key,
        v_leg,
        v_type,
        v_line."receivedQuantity",
        v_pol."productId",
        v_pol."baseUnitId",
        v_pol."destinationWarehouseId",
        v_pol."destinationStorageLocationId",
        v_line."lotId",
        v_dest_wh,
        v_dest_loc,
        v_dest_lot,
        v_source_state,
        v_dest_state,
        v_ref_type,
        v_item."id"::text,
        NULL::uuid,
        NULL::uuid,
        NULL::uuid,
        NULL::uuid,
        CASE WHEN v_product."trackSerials" THEN v_serial_ids ELSE NULL END,
        0::numeric,
        false,
        'quality_inspection_insufficient_stock',
        'quality_inspection_stock_not_found'
      );
    EXCEPTION WHEN SQLSTATE '23514' THEN
      -- Deterministic quality-specific errors even when the PG adapter drops
      -- the CONSTRAINT field: re-raise the engine guards with our own markers.
      IF SQLERRM LIKE 'Stock balance delta would violate invariants%' THEN
        RAISE EXCEPTION 'Insufficient quarantined stock for quality inspection'
          USING ERRCODE='23514', CONSTRAINT='quality_inspection_insufficient_stock';
      ELSIF SQLERRM LIKE 'Stock balance row is missing%' THEN
        RAISE EXCEPTION 'Stock balance row missing for quality inspection'
          USING ERRCODE='23514', CONSTRAINT='quality_inspection_stock_not_found';
      ELSE
        RAISE;
      END IF;
    END;

    UPDATE public."InspectionItem"
    SET "movementId" = v_movement_id,
        "updatedAt" = clock_timestamp()
    WHERE "organizationId" = p_org_id AND "id" = v_item."id";

    PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'quality.inspection.item_executed', 'InspectionItem', v_item."id"::text,
      jsonb_build_object('operation', p_operation, 'qualityInspectionId', v_insp."id", 'inspectionItemId', v_item."id",
        'goodsReceiptId', v_insp."goodsReceiptId", 'goodsReceiptLineId', v_item."goodsReceiptLineId",
        'status', v_item."status"::text, 'dispositionKind', COALESCE(v_item."dispositionKind"::text, NULL),
        'movementId', v_movement_id, 'movementType', v_type::text, 'approvedByUserId', p_actor_user_id));
  END LOOP;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'Quality inspection has no items' USING ERRCODE='23514', CONSTRAINT='quality_inspection_no_items';
  END IF;

  IF v_any_failed THEN
    v_final := 'FAILED';
  ELSIF v_any_quarantined THEN
    v_final := 'QUARANTINED';
  ELSE
    v_final := 'PASSED';
  END IF;

  UPDATE public."QualityInspection"
  SET "status" = v_final,
      "approvedByUserId" = p_actor_user_id,
      "approvedAt" = clock_timestamp(),
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = v_insp."id";

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'quality.inspection.approved', 'QualityInspection', v_insp."id"::text,
    jsonb_build_object('operation', p_operation, 'qualityInspectionId', v_insp."id", 'goodsReceiptId', v_insp."goodsReceiptId",
      'status', v_final::text, 'previousStatus', 'PENDING', 'inspectedByUserId', v_insp."inspectedByUserId",
      'approvedByUserId', p_actor_user_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'QualityInspection', v_insp."id"::text);
  RETURN v_insp."id";
END;
$function$;

-- ---------------------------------------------------------------------------
-- Grants / revokes
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public."QualityInspection" FROM PUBLIC;
REVOKE ALL ON TABLE public."InspectionItem" FROM PUBLIC;
GRANT SELECT ON TABLE public."QualityInspection" TO stockflow_runtime;
GRANT SELECT ON TABLE public."InspectionItem" TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."quality_guard_inspection"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."quality_guard_inspection_item"() FROM PUBLIC;

REVOKE ALL ON FUNCTION public."create_quality_inspection"(uuid, uuid, text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."create_quality_inspection"(uuid, uuid, text, text, text, uuid, text) TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."record_inspection_item"(uuid, uuid, text, text, text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."record_inspection_item"(uuid, uuid, text, text, text, uuid, text, text, text) TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."approve_quality_inspection"(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."approve_quality_inspection"(uuid, uuid, text, text, text, uuid) TO stockflow_runtime;
