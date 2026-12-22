-- Migration 20261221240000_d_return_disposition
-- Slice D: Customer return inspection/disposition (minimum authorized baseline).
-- Scope (explicit): QUARANTINED return, no auto-available, RESTOCK requires approved
-- QUARANTINE_RELEASE, SCRAP/RETURN_TO_SUPPLIER supported, inspector!=approver,
-- audited, transactional. No invented transitions/policies.
-- Assumptions (documented): one disposition per customer return line; disposition
-- covers full line quantity; applies only to POSTED customer returns with line
-- destinationState=QUARANTINED. RETURN_TO_SUPPLIER executes as a SUPPLIER_RETURN
-- stock movement from QUARANTINED (inventory-side effect only; no SupplierReturn
-- document is created). SCRAP executes as a SCRAP movement from QUARANTINED.

CREATE TYPE "ReturnDispositionKind" AS ENUM ('RESTOCK', 'SCRAP', 'RETURN_TO_SUPPLIER');
CREATE TYPE "ReturnDispositionStatus" AS ENUM ('PENDING', 'APPROVED');

CREATE TABLE "CustomerReturnDisposition" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "customerReturnId" UUID NOT NULL,
  "customerReturnLineId" UUID NOT NULL,
  "dispositionKind" "ReturnDispositionKind" NOT NULL,
  "status" "ReturnDispositionStatus" NOT NULL DEFAULT 'PENDING',
  "inspectedByUserId" UUID NOT NULL,
  "inspectedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedByUserId" UUID,
  "approvedAt" TIMESTAMPTZ(6),
  "movementId" UUID,
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerReturnDisposition_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CustomerReturnDisposition_org_id_uq" ON "CustomerReturnDisposition"("organizationId", "id");
CREATE UNIQUE INDEX "CustomerReturnDisposition_org_line_uq" ON "CustomerReturnDisposition"("organizationId", "customerReturnLineId");
CREATE INDEX "CustomerReturnDisposition_org_return_idx" ON "CustomerReturnDisposition"("organizationId", "customerReturnId");
CREATE INDEX "CustomerReturnDisposition_org_status_idx" ON "CustomerReturnDisposition"("organizationId", "status");

ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_org_return_fkey"
  FOREIGN KEY ("organizationId", "customerReturnId") REFERENCES "CustomerReturn"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_org_line_fkey"
  FOREIGN KEY ("organizationId", "customerReturnLineId") REFERENCES "CustomerReturnLine"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_org_inspector_fkey"
  FOREIGN KEY ("organizationId", "inspectedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_org_approver_fkey"
  FOREIGN KEY ("organizationId", "approvedByUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_org_movement_fkey"
  FOREIGN KEY ("organizationId", "movementId") REFERENCES "StockMovement"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_status_shape_chk"
  CHECK (
    ("status" = 'PENDING' AND "approvedByUserId" IS NULL AND "approvedAt" IS NULL AND "movementId" IS NULL)
    OR
    ("status" = 'APPROVED' AND "approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "movementId" IS NOT NULL)
  );
ALTER TABLE "CustomerReturnDisposition"
  ADD CONSTRAINT "CustomerReturnDisposition_sod_chk"
  CHECK ("approvedByUserId" IS NULL OR "approvedByUserId" <> "inspectedByUserId");

-- Idempotency operation allow-list additive extension (D-slice)
-- Includes all prior operations (through G) plus return disposition ops.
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
  'return_disposition.create'::text,'return_disposition.approve'::text
])));

-- Audit allow-list additive extension (based on latest F + disposition keys)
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
    'dispositionId','dispositionKind','inspectedByUserId','approvedByUserId'
  ]::text[];
$fn$;

-- Immutability guard: approved disposition is immutable; pending can only become approved.
CREATE OR REPLACE FUNCTION public."returns_guard_customer_return_disposition"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Customer return disposition is immutable' USING ERRCODE='23514', CONSTRAINT='return_disposition_immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;

  IF NEW."organizationId" <> OLD."organizationId"
     OR NEW."customerReturnId" <> OLD."customerReturnId"
     OR NEW."customerReturnLineId" <> OLD."customerReturnLineId"
     OR NEW."dispositionKind" <> OLD."dispositionKind"
     OR NEW."inspectedByUserId" <> OLD."inspectedByUserId"
     OR NEW."inspectedAt" <> OLD."inspectedAt" THEN
    RAISE EXCEPTION 'Customer return disposition identity is immutable' USING ERRCODE='23514', CONSTRAINT='return_disposition_immutable';
  END IF;

  IF OLD."status" = 'APPROVED' THEN
    RAISE EXCEPTION 'Approved customer return disposition is immutable' USING ERRCODE='23514', CONSTRAINT='return_disposition_immutable';
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" = 'APPROVED' THEN
    IF NEW."approvedByUserId" IS NULL OR NEW."approvedAt" IS NULL OR NEW."movementId" IS NULL THEN
      RAISE EXCEPTION 'Approved disposition requires approver and movement' USING ERRCODE='23514', CONSTRAINT='return_disposition_approval_invalid';
    END IF;
    IF NEW."approvedByUserId" = OLD."inspectedByUserId" THEN
      RAISE EXCEPTION 'Inspector cannot approve return disposition' USING ERRCODE='23514', CONSTRAINT='return_disposition_sod_violation';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid customer return disposition transition' USING ERRCODE='23514', CONSTRAINT='return_disposition_status_invalid';
END;
$function$;

DROP TRIGGER IF EXISTS "CustomerReturnDisposition_guard_trg" ON "CustomerReturnDisposition";
CREATE TRIGGER "CustomerReturnDisposition_guard_trg"
BEFORE UPDATE OR DELETE ON "CustomerReturnDisposition"
FOR EACH ROW EXECUTE FUNCTION public."returns_guard_customer_return_disposition"();

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public."create_customer_return_disposition"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_customer_return_line_id uuid,
  p_disposition_kind text,
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_line public."CustomerReturnLine"%ROWTYPE;
  v_cr public."CustomerReturn"%ROWTYPE;
  v_id uuid;
  v_kind public."ReturnDispositionKind";
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'returns.manage_customer_return');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  IF p_disposition_kind NOT IN ('RESTOCK','SCRAP','RETURN_TO_SUPPLIER') THEN
    RAISE EXCEPTION 'Invalid return disposition kind' USING ERRCODE='23514', CONSTRAINT='return_disposition_kind_invalid';
  END IF;
  v_kind := p_disposition_kind::public."ReturnDispositionKind";

  SELECT * INTO v_line
  FROM public."CustomerReturnLine" l
  WHERE l."organizationId" = p_org_id AND l."id" = p_customer_return_line_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer return line not found' USING ERRCODE='23514', CONSTRAINT='customer_return_line_not_found';
  END IF;

  SELECT * INTO v_cr
  FROM public."CustomerReturn" cr
  WHERE cr."organizationId" = p_org_id AND cr."id" = v_line."customerReturnId"
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer return not found' USING ERRCODE='23514', CONSTRAINT='customer_return_not_found';
  END IF;
  IF v_cr."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Only POSTED customer returns can be inspected/disposed' USING ERRCODE='23514', CONSTRAINT='return_disposition_return_not_posted';
  END IF;
  IF v_line."destinationState" <> 'QUARANTINED' THEN
    RAISE EXCEPTION 'Only QUARANTINED customer return lines can be dispositioned' USING ERRCODE='23514', CONSTRAINT='return_disposition_not_quarantined';
  END IF;
  IF v_line."movementId" IS NULL THEN
    RAISE EXCEPTION 'Customer return line has no posted movement' USING ERRCODE='23514', CONSTRAINT='return_disposition_line_not_posted';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."CustomerReturnDisposition" d
    WHERE d."organizationId" = p_org_id AND d."customerReturnLineId" = v_line."id"
  ) THEN
    RAISE EXCEPTION 'Disposition already exists for customer return line' USING ERRCODE='23514', CONSTRAINT='return_disposition_exists';
  END IF;

  INSERT INTO public."CustomerReturnDisposition"(
    "organizationId","customerReturnId","customerReturnLineId","dispositionKind","status","inspectedByUserId","inspectedAt","note"
  ) VALUES (
    p_org_id, v_cr."id", v_line."id", v_kind, 'PENDING', p_actor_user_id, clock_timestamp(), p_note
  ) RETURNING "id" INTO v_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'returns.disposition.created', 'CustomerReturnDisposition', v_id::text,
    jsonb_build_object('operation', p_operation, 'customerReturnId', v_cr."id", 'customerReturnLineId', v_line."id",
      'dispositionId', v_id, 'dispositionKind', p_disposition_kind, 'inspectedByUserId', p_actor_user_id, 'status', 'PENDING'));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'CustomerReturnDisposition', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."approve_customer_return_disposition"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_disposition_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_disp public."CustomerReturnDisposition"%ROWTYPE;
  v_line public."CustomerReturnLine"%ROWTYPE;
  v_cr public."CustomerReturn"%ROWTYPE;
  v_sl public."SalesShipmentLine"%ROWTYPE;
  v_sol public."SalesOrderLine"%ROWTYPE;
  v_product public."Product"%ROWTYPE;
  v_wh public."Warehouse"%ROWTYPE;
  v_loc public."StorageLocation"%ROWTYPE;
  v_serial_ids uuid[];
  v_movement_id uuid;
  v_type public."MovementType";
  v_source_wh uuid;
  v_source_loc uuid;
  v_source_lot uuid;
  v_dest_wh uuid;
  v_dest_loc uuid;
  v_dest_lot uuid;
  v_source_state public."MovementState";
  v_dest_state public."MovementState";
  v_ref_type text;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'returns.manage_customer_return');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN
    RETURN (v_claim->>'responseId')::uuid;
  END IF;

  SELECT * INTO v_disp
  FROM public."CustomerReturnDisposition" d
  WHERE d."organizationId" = p_org_id AND d."id" = p_disposition_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer return disposition not found' USING ERRCODE='23514', CONSTRAINT='return_disposition_not_found';
  END IF;
  IF v_disp."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Only PENDING disposition can be approved' USING ERRCODE='23514', CONSTRAINT='return_disposition_status_invalid';
  END IF;
  IF v_disp."inspectedByUserId" = p_actor_user_id THEN
    RAISE EXCEPTION 'Inspector cannot approve return disposition' USING ERRCODE='23514', CONSTRAINT='return_disposition_sod_violation';
  END IF;

  SELECT * INTO v_line
  FROM public."CustomerReturnLine" l
  WHERE l."organizationId" = p_org_id AND l."id" = v_disp."customerReturnLineId"
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer return line not found' USING ERRCODE='23514', CONSTRAINT='customer_return_line_not_found';
  END IF;

  SELECT * INTO v_cr
  FROM public."CustomerReturn" cr
  WHERE cr."organizationId" = p_org_id AND cr."id" = v_disp."customerReturnId"
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer return not found' USING ERRCODE='23514', CONSTRAINT='customer_return_not_found';
  END IF;
  IF v_cr."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Only POSTED customer returns can be dispositioned' USING ERRCODE='23514', CONSTRAINT='return_disposition_return_not_posted';
  END IF;
  IF v_line."destinationState" <> 'QUARANTINED' THEN
    RAISE EXCEPTION 'Only QUARANTINED customer return lines can be dispositioned' USING ERRCODE='23514', CONSTRAINT='return_disposition_not_quarantined';
  END IF;
  IF v_line."movementId" IS NULL THEN
    RAISE EXCEPTION 'Customer return line has no posted movement' USING ERRCODE='23514', CONSTRAINT='return_disposition_line_not_posted';
  END IF;

  SELECT * INTO v_sl FROM public."SalesShipmentLine" sl
  WHERE sl."organizationId" = p_org_id AND sl."id" = v_line."salesShipmentLineId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales shipment line not found' USING ERRCODE='23514', CONSTRAINT='sales_shipment_line_not_found'; END IF;
  SELECT * INTO v_sol FROM public."SalesOrderLine" sol
  WHERE sol."organizationId" = p_org_id AND sol."id" = v_sl."salesOrderLineId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order line not found' USING ERRCODE='23514', CONSTRAINT='sales_order_line_not_found'; END IF;

  SELECT * INTO v_product FROM public."Product" p WHERE p."organizationId" = p_org_id AND p."id" = v_sol."productId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found' USING ERRCODE='23514', CONSTRAINT='product_not_found'; END IF;
  SELECT * INTO v_wh FROM public."Warehouse" w WHERE w."organizationId" = p_org_id AND w."id" = v_sol."sourceWarehouseId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse not found' USING ERRCODE='23514', CONSTRAINT='warehouse_not_found'; END IF;
  SELECT * INTO v_loc FROM public."StorageLocation" sloc
  WHERE sloc."organizationId" = p_org_id AND sloc."warehouseId" = v_sol."sourceWarehouseId" AND sloc."id" = v_sol."sourceStorageLocationId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Location not found' USING ERRCODE='23514', CONSTRAINT='storage_location_not_found'; END IF;
  IF v_product."status" <> 'ACTIVE' OR v_wh."status" <> 'ACTIVE' OR v_loc."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Inactive master data cannot receive disposition movement' USING ERRCODE='23514', CONSTRAINT='inactive_placement';
  END IF;

  v_serial_ids := ARRAY(
    SELECT crls."productSerialId" FROM public."CustomerReturnLineSerial" crls
    WHERE crls."organizationId" = p_org_id AND crls."customerReturnLineId" = v_line."id"
    ORDER BY crls."productSerialId"
  );

  -- destination of original return is where quarantined stock sits
  v_source_wh := v_sol."sourceWarehouseId";
  v_source_loc := v_sol."sourceStorageLocationId";
  v_source_lot := v_line."lotId";

  IF v_disp."dispositionKind" = 'RESTOCK' THEN
    -- RESTOCK requires approved QUARANTINE_RELEASE (explicit baseline).
    v_type := 'QUARANTINE_RELEASE'::public."MovementType";
    v_dest_wh := v_source_wh; v_dest_loc := v_source_loc; v_dest_lot := v_source_lot;
    v_source_state := 'QUARANTINED'::public."MovementState";
    v_dest_state := 'ON_HAND'::public."MovementState";
    v_ref_type := 'CUSTOMER_RETURN_DISPOSITION_RESTOCK';
  ELSIF v_disp."dispositionKind" = 'SCRAP' THEN
    v_type := 'SCRAP'::public."MovementType";
    v_dest_wh := NULL; v_dest_loc := NULL; v_dest_lot := NULL;
    v_source_state := 'QUARANTINED'::public."MovementState";
    v_dest_state := 'ON_HAND'::public."MovementState"; -- absent-destination label per engine
    v_ref_type := 'CUSTOMER_RETURN_DISPOSITION_SCRAP';
  ELSIF v_disp."dispositionKind" = 'RETURN_TO_SUPPLIER' THEN
    -- Inventory-side effect only (no SupplierReturn document created). Assumption documented.
    v_type := 'SUPPLIER_RETURN'::public."MovementType";
    v_dest_wh := NULL; v_dest_loc := NULL; v_dest_lot := NULL;
    v_source_state := 'QUARANTINED'::public."MovementState";
    v_dest_state := 'ON_HAND'::public."MovementState"; -- absent-destination label per engine
    v_ref_type := 'CUSTOMER_RETURN_DISPOSITION_RETURN_TO_SUPPLIER';
  ELSE
    RAISE EXCEPTION 'Invalid return disposition kind' USING ERRCODE='23514', CONSTRAINT='return_disposition_kind_invalid';
  END IF;

  PERFORM public."inventory_acquire_sorted_locks"(
    ARRAY[]::text[],
    ARRAY[public."inventory_balance_key_locks"(p_org_id, v_sol."productId", v_source_wh, v_source_loc, v_source_lot)]
  );

  v_movement_id := public."inventory_apply_movement"(
    p_org_id,
    p_actor_user_id,
    p_operation,
    p_idempotency_key,
    1, -- leg
    v_type,
    v_line."returnedQuantity",
    v_sol."productId",
    v_sol."baseUnitId",
    v_source_wh,
    v_source_loc,
    v_source_lot,
    v_dest_wh,
    v_dest_loc,
    v_dest_lot,
    v_source_state,
    v_dest_state,
    v_ref_type,
    v_disp."id"::text,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    CASE WHEN v_product."trackSerials" THEN v_serial_ids ELSE NULL END,
    0::numeric,
    false,
    'return_disposition_insufficient_stock',
    'return_disposition_stock_not_found'
  );

  UPDATE public."CustomerReturnDisposition"
  SET "status" = 'APPROVED',
      "approvedByUserId" = p_actor_user_id,
      "approvedAt" = clock_timestamp(),
      "movementId" = v_movement_id,
      "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = v_disp."id";

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'returns.disposition.approved', 'CustomerReturnDisposition', v_disp."id"::text,
    jsonb_build_object('operation', p_operation, 'customerReturnId', v_cr."id", 'customerReturnLineId', v_line."id",
      'dispositionId', v_disp."id", 'dispositionKind', v_disp."dispositionKind"::text,
      'inspectedByUserId', v_disp."inspectedByUserId", 'approvedByUserId', p_actor_user_id,
      'movementId', v_movement_id, 'status', 'APPROVED', 'previousStatus', 'PENDING'));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'CustomerReturnDisposition', v_disp."id"::text);
  RETURN v_disp."id";
END;
$function$;

REVOKE ALL ON FUNCTION public."create_customer_return_disposition"(uuid, uuid, text, text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."create_customer_return_disposition"(uuid, uuid, text, text, text, uuid, text, text) TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."approve_customer_return_disposition"(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."approve_customer_return_disposition"(uuid, uuid, text, text, text, uuid) TO stockflow_runtime;

REVOKE ALL ON TABLE public."CustomerReturnDisposition" FROM PUBLIC;
GRANT SELECT ON TABLE public."CustomerReturnDisposition" TO stockflow_runtime;
