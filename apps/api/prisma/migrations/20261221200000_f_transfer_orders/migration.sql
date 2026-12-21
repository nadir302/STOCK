-- Slice F: TransferOrder workflow (additive).
-- Lifecycle: DRAFT -> APPROVED -> IN_TRANSIT -> PARTIALLY_RECEIVED/RECEIVED; CANCELLED before dispatch.
-- Dispatch is atomic, posts TRANSFER movements per line with per-line transferGroupId/idempotency key.
-- Partial receipt supported; no over-receipt. Discrepancies use existing TransferDiscrepancy model.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."TransferOrder" LIMIT 1
  ) THEN
    -- no-op: table exists (should not on fresh apply) but keep additive
    NULL;
  END IF;
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public."TransferOrderStatus" AS ENUM ('DRAFT','APPROVED','IN_TRANSIT','PARTIALLY_RECEIVED','RECEIVED','CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public."TransferOrder" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "transferNumber" TEXT NOT NULL,
  "sourceWarehouseId" UUID NOT NULL,
  "destinationWarehouseId" UUID NOT NULL,
  "status" public."TransferOrderStatus" NOT NULL DEFAULT 'DRAFT',
  "createdByUserId" UUID NOT NULL,
  "approvedByUserId" UUID,
  "approvedAt" TIMESTAMPTZ(6),
  "dispatchedByUserId" UUID,
  "dispatchedAt" TIMESTAMPTZ(6),
  "cancelledByUserId" UUID,
  "cancelledAt" TIMESTAMPTZ(6),
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TransferOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TransferOrder_org_id_uniq" UNIQUE ("organizationId","id"),
  CONSTRAINT "TransferOrder_org_number_uniq" UNIQUE ("organizationId","transferNumber"),
  CONSTRAINT "TransferOrder_org_fkey" FOREIGN KEY ("organizationId") REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_src_wh_fkey" FOREIGN KEY ("organizationId","sourceWarehouseId") REFERENCES public."Warehouse"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_dst_wh_fkey" FOREIGN KEY ("organizationId","destinationWarehouseId") REFERENCES public."Warehouse"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_created_by_fkey" FOREIGN KEY ("organizationId","createdByUserId") REFERENCES public."AppUser"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_approved_by_fkey" FOREIGN KEY ("organizationId","approvedByUserId") REFERENCES public."AppUser"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_dispatched_by_fkey" FOREIGN KEY ("organizationId","dispatchedByUserId") REFERENCES public."AppUser"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_cancelled_by_fkey" FOREIGN KEY ("organizationId","cancelledByUserId") REFERENCES public."AppUser"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrder_distinct_wh_chk" CHECK ("sourceWarehouseId" <> "destinationWarehouseId")
);

CREATE TABLE IF NOT EXISTS public."TransferOrderLine" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "transferOrderId" UUID NOT NULL,
  "lineNo" INTEGER NOT NULL,
  "productId" UUID NOT NULL,
  "sourceLocationId" UUID NOT NULL,
  "destinationLocationId" UUID NOT NULL,
  "lotId" UUID,
  "quantity" DECIMAL(18,6) NOT NULL,
  "shippedQuantity" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "receivedQuantity" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "dispatchMovementId" UUID,
  "receiptMovementId" UUID,
  "transferGroupId" UUID,
  "note" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TransferOrderLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TransferOrderLine_org_id_uniq" UNIQUE ("organizationId","id"),
  CONSTRAINT "TransferOrderLine_org_order_line_uniq" UNIQUE ("organizationId","transferOrderId","lineNo"),
  CONSTRAINT "TransferOrderLine_org_fkey" FOREIGN KEY ("organizationId") REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_order_fkey" FOREIGN KEY ("organizationId","transferOrderId") REFERENCES public."TransferOrder"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_product_fkey" FOREIGN KEY ("organizationId","productId") REFERENCES public."Product"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_src_loc_fkey" FOREIGN KEY ("organizationId","sourceLocationId") REFERENCES public."StorageLocation"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_dst_loc_fkey" FOREIGN KEY ("organizationId","destinationLocationId") REFERENCES public."StorageLocation"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_lot_fkey" FOREIGN KEY ("organizationId","productId","lotId") REFERENCES public."ProductLot"("organizationId","productId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_dispatch_mv_fkey" FOREIGN KEY ("organizationId","dispatchMovementId") REFERENCES public."StockMovement"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_receipt_mv_fkey" FOREIGN KEY ("organizationId","receiptMovementId") REFERENCES public."StockMovement"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "TransferOrderLine_qty_chk" CHECK ("quantity" > 0),
  CONSTRAINT "TransferOrderLine_shipped_chk" CHECK ("shippedQuantity" >= 0 AND "shippedQuantity" <= "quantity"),
  CONSTRAINT "TransferOrderLine_received_chk" CHECK ("receivedQuantity" >= 0 AND "receivedQuantity" <= "shippedQuantity")
);

CREATE INDEX IF NOT EXISTS "TransferOrder_org_status_idx" ON public."TransferOrder"("organizationId","status");
CREATE INDEX IF NOT EXISTS "TransferOrder_org_src_wh_idx" ON public."TransferOrder"("organizationId","sourceWarehouseId");
CREATE INDEX IF NOT EXISTS "TransferOrder_org_dst_wh_idx" ON public."TransferOrder"("organizationId","destinationWarehouseId");
CREATE INDEX IF NOT EXISTS "TransferOrderLine_org_order_idx" ON public."TransferOrderLine"("organizationId","transferOrderId");
CREATE INDEX IF NOT EXISTS "TransferOrderLine_org_product_idx" ON public."TransferOrderLine"("organizationId","productId");


-- Extend idempotency operations for transfer order workflow.
ALTER TABLE public."IdempotencyRecord" DROP CONSTRAINT IF EXISTS "IdempotencyRecord_operation_check";
ALTER TABLE public."IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_operation_check" CHECK ((operation = ANY (ARRAY[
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
  'create_transfer_order'::text,'add_transfer_order_line'::text,'approve_transfer_order'::text,'dispatch_transfer_order'::text,'receive_transfer_order'::text,'cancel_transfer_order'::text
])));

-- Extend audit metadata allow-list for transfer-order keys (additive superset).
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
    'transferOrderId','transferOrderLineId','lineCount','receivedQuantity','reason'
  ]::text[];
$fn$;

-- ---------------------------------------------------------------------------
-- Transfer order functions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public."create_transfer_order"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_transfer_number text, p_source_warehouse_id uuid, p_destination_warehouse_id uuid, p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_id uuid; v_src uuid; v_dst uuid;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT w."id" INTO v_src FROM public."Warehouse" w WHERE w."organizationId"=p_org_id AND w."id"=p_source_warehouse_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source warehouse not found' USING ERRCODE='23514', CONSTRAINT='warehouse_not_found'; END IF;
  SELECT w."id" INTO v_dst FROM public."Warehouse" w WHERE w."organizationId"=p_org_id AND w."id"=p_destination_warehouse_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Destination warehouse not found' USING ERRCODE='23514', CONSTRAINT='warehouse_not_found'; END IF;
  IF p_source_warehouse_id = p_destination_warehouse_id THEN
    RAISE EXCEPTION 'Source and destination warehouses must differ' USING ERRCODE='23514', CONSTRAINT='transfer_warehouse_same';
  END IF;
  INSERT INTO public."TransferOrder"("organizationId","transferNumber","sourceWarehouseId","destinationWarehouseId","status","createdByUserId","note")
  VALUES (p_org_id, btrim(p_transfer_number), p_source_warehouse_id, p_destination_warehouse_id, 'DRAFT', p_actor_user_id, p_note)
  RETURNING "id" INTO v_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_order.created', 'TransferOrder', v_id::text,
    jsonb_build_object('operation', p_operation, 'transferOrderId', v_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'TransferOrder', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."add_transfer_order_line"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_transfer_order_id uuid, p_line_no int, p_product_id uuid, p_source_location_id uuid, p_destination_location_id uuid,
  p_quantity numeric, p_lot_id uuid DEFAULT NULL, p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_order public."TransferOrder"%ROWTYPE; v_id uuid; v_src_loc_wh uuid; v_dst_loc_wh uuid; v_product uuid;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_order FROM public."TransferOrder" t WHERE t."organizationId"=p_org_id AND t."id"=p_transfer_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transfer order not found' USING ERRCODE='23514', CONSTRAINT='transfer_order_not_found'; END IF;
  IF v_order."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Transfer order is not mutable' USING ERRCODE='55000', CONSTRAINT='transfer_order_not_mutable'; END IF;
  SELECT p."id" INTO v_product FROM public."Product" p WHERE p."organizationId"=p_org_id AND p."id"=p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found' USING ERRCODE='23514', CONSTRAINT='product_not_found'; END IF;
  SELECT l."warehouseId" INTO v_src_loc_wh FROM public."StorageLocation" l WHERE l."organizationId"=p_org_id AND l."id"=p_source_location_id;
  IF NOT FOUND OR v_src_loc_wh <> v_order."sourceWarehouseId" THEN RAISE EXCEPTION 'Source location not found in source warehouse' USING ERRCODE='23514', CONSTRAINT='source_location_not_found'; END IF;
  SELECT l."warehouseId" INTO v_dst_loc_wh FROM public."StorageLocation" l WHERE l."organizationId"=p_org_id AND l."id"=p_destination_location_id;
  IF NOT FOUND OR v_dst_loc_wh <> v_order."destinationWarehouseId" THEN RAISE EXCEPTION 'Destination location not found in destination warehouse' USING ERRCODE='23514', CONSTRAINT='destination_location_not_found'; END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN RAISE EXCEPTION 'Quantity must be positive' USING ERRCODE='23514', CONSTRAINT='quantity_invalid'; END IF;
  IF p_lot_id IS NOT NULL THEN
    PERFORM 1 FROM public."ProductLot" pl WHERE pl."organizationId"=p_org_id AND pl."productId"=p_product_id AND pl."id"=p_lot_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Lot not found' USING ERRCODE='23514', CONSTRAINT='lot_not_found'; END IF;
  END IF;
  INSERT INTO public."TransferOrderLine"("organizationId","transferOrderId","lineNo","productId","sourceLocationId","destinationLocationId","lotId","quantity","note")
  VALUES (p_org_id, p_transfer_order_id, p_line_no, p_product_id, p_source_location_id, p_destination_location_id, p_lot_id, p_quantity, p_note)
  RETURNING "id" INTO v_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_order.line_added', 'TransferOrderLine', v_id::text,
    jsonb_build_object('operation', p_operation, 'transferOrderId', p_transfer_order_id, 'transferOrderLineId', v_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'TransferOrderLine', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."approve_transfer_order"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_transfer_order_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_order public."TransferOrder"%ROWTYPE; v_line_count int;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_order FROM public."TransferOrder" t WHERE t."organizationId"=p_org_id AND t."id"=p_transfer_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transfer order not found' USING ERRCODE='23514', CONSTRAINT='transfer_order_not_found'; END IF;
  IF v_order."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Invalid transfer order state transition' USING ERRCODE='55000', CONSTRAINT='transfer_order_invalid_state'; END IF;
  IF v_order."createdByUserId" = p_actor_user_id THEN RAISE EXCEPTION 'Separation of duties violation' USING ERRCODE='42501', CONSTRAINT='sod_violation'; END IF;
  SELECT COUNT(*) INTO v_line_count FROM public."TransferOrderLine" l WHERE l."organizationId"=p_org_id AND l."transferOrderId"=p_transfer_order_id;
  IF v_line_count < 1 THEN RAISE EXCEPTION 'Transfer order has no lines' USING ERRCODE='23514', CONSTRAINT='transfer_order_no_lines'; END IF;
  UPDATE public."TransferOrder" SET "status"='APPROVED', "approvedByUserId"=p_actor_user_id, "approvedAt"=clock_timestamp(), "updatedAt"=clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=p_transfer_order_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_order.approved', 'TransferOrder', p_transfer_order_id::text,
    jsonb_build_object('operation', p_operation, 'transferOrderId', p_transfer_order_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'TransferOrder', p_transfer_order_id::text);
  RETURN p_transfer_order_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."cancel_transfer_order"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_transfer_order_id uuid, p_reason text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_order public."TransferOrder"%ROWTYPE;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_order FROM public."TransferOrder" t WHERE t."organizationId"=p_org_id AND t."id"=p_transfer_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transfer order not found' USING ERRCODE='23514', CONSTRAINT='transfer_order_not_found'; END IF;
  IF v_order."status" NOT IN ('DRAFT','APPROVED') THEN
    RAISE EXCEPTION 'Transfer order cannot be cancelled after dispatch' USING ERRCODE='55000', CONSTRAINT='transfer_order_cancel_invalid_state';
  END IF;
  UPDATE public."TransferOrder" SET "status"='CANCELLED', "cancelledByUserId"=p_actor_user_id, "cancelledAt"=clock_timestamp(), "updatedAt"=clock_timestamp(),
    "note" = COALESCE(p_reason, "note")
    WHERE "organizationId"=p_org_id AND "id"=p_transfer_order_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_order.cancelled', 'TransferOrder', p_transfer_order_id::text,
    jsonb_build_object('operation', p_operation, 'transferOrderId', p_transfer_order_id, 'reasonCode', p_reason));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'TransferOrder', p_transfer_order_id::text);
  RETURN p_transfer_order_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."dispatch_transfer_order"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_transfer_order_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_order public."TransferOrder"%ROWTYPE;
  v_line RECORD;
  v_line_count int;
  v_group_id uuid;
  v_movement_id uuid;
  v_line_key text;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;

  SELECT * INTO v_order FROM public."TransferOrder" t
    WHERE t."organizationId"=p_org_id AND t."id"=p_transfer_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transfer order not found' USING ERRCODE='23514', CONSTRAINT='transfer_order_not_found'; END IF;
  IF v_order."status" <> 'APPROVED' THEN
    RAISE EXCEPTION 'Invalid transfer order state transition' USING ERRCODE='55000', CONSTRAINT='transfer_order_invalid_state';
  END IF;
  IF v_order."createdByUserId" = p_actor_user_id THEN
    RAISE EXCEPTION 'Separation of duties violation' USING ERRCODE='23514', CONSTRAINT='sod_violation';
  END IF;

  SELECT COUNT(*) INTO v_line_count FROM public."TransferOrderLine" l WHERE l."organizationId"=p_org_id AND l."transferOrderId"=p_transfer_order_id;
  IF v_line_count < 1 THEN RAISE EXCEPTION 'Transfer order has no lines' USING ERRCODE='23514', CONSTRAINT='transfer_order_no_lines'; END IF;

  FOR v_line IN
    SELECT l.* FROM public."TransferOrderLine" l
    WHERE l."organizationId"=p_org_id AND l."transferOrderId"=p_transfer_order_id
    ORDER BY l."lineNo" ASC
    FOR UPDATE
  LOOP
    IF v_line."dispatchMovementId" IS NOT NULL THEN
      RAISE EXCEPTION 'Transfer line already dispatched' USING ERRCODE='55000', CONSTRAINT='transfer_line_already_dispatched';
    END IF;
    v_group_id := gen_random_uuid();
    v_line_key := p_idempotency_key || ':dispatch:' || v_line."id"::text || ':out';
    v_movement_id := public."post_stock_movement"(
      p_org_id,
      p_actor_user_id,
      v_line_key,
      encode(sha256((p_payload_hash || ':line:' || v_line."id"::text || ':out')::bytea), 'hex'),
      'TRANSFER_OUT'::public."MovementType",
      v_line."quantity",
      v_line."productId",
      v_order."sourceWarehouseId",
      v_line."sourceLocationId",
      v_line."lotId",
      NULL,
      NULL,
      NULL,
      'ON_HAND'::public."MovementState",
      'ON_HAND'::public."MovementState",
      'TRANSFER_ORDER',
      p_transfer_order_id::text,
      v_group_id,
      NULL,
      NULL,
      NULL
    );
    PERFORM public."post_stock_movement"(
      p_org_id,
      p_actor_user_id,
      p_idempotency_key || ':dispatch:' || v_line."id"::text || ':in',
      encode(sha256((p_payload_hash || ':line:' || v_line."id"::text || ':in')::bytea), 'hex'),
      'TRANSFER_IN'::public."MovementType",
      v_line."quantity",
      v_line."productId",
      NULL,
      NULL,
      NULL,
      v_order."destinationWarehouseId",
      v_line."destinationLocationId",
      v_line."lotId",
      'ON_HAND'::public."MovementState",
      'ON_HAND'::public."MovementState",
      'TRANSFER_ORDER',
      p_transfer_order_id::text,
      v_group_id,
      NULL,
      NULL,
      NULL
    );
    UPDATE public."TransferOrderLine"
      SET "shippedQuantity" = v_line."quantity",
          "dispatchMovementId" = v_movement_id,
          "transferGroupId" = v_group_id,
          "updatedAt" = clock_timestamp()
      WHERE "organizationId"=p_org_id AND "id"=v_line."id";
  END LOOP;

  UPDATE public."TransferOrder"
    SET "status"='IN_TRANSIT', "dispatchedByUserId"=p_actor_user_id, "dispatchedAt"=clock_timestamp(), "updatedAt"=clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=p_transfer_order_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_order.dispatched', 'TransferOrder', p_transfer_order_id::text,
    jsonb_build_object('operation', p_operation, 'transferOrderId', p_transfer_order_id, 'lineCount', v_line_count));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'TransferOrder', p_transfer_order_id::text);
  RETURN p_transfer_order_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."receive_transfer_order"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_transfer_order_id uuid, p_line_id uuid, p_received_quantity numeric, p_create_discrepancy boolean DEFAULT false, p_discrepancy_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_order public."TransferOrder"%ROWTYPE;
  v_line public."TransferOrderLine"%ROWTYPE;
  v_remaining numeric;
  v_new_received numeric;
  v_delta numeric;
  v_discrepancy_id uuid;
  v_all_received boolean;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;

  SELECT * INTO v_order FROM public."TransferOrder" t WHERE t."organizationId"=p_org_id AND t."id"=p_transfer_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transfer order not found' USING ERRCODE='23514', CONSTRAINT='transfer_order_not_found'; END IF;
  IF v_order."status" NOT IN ('IN_TRANSIT','PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'Invalid transfer order state transition' USING ERRCODE='55000', CONSTRAINT='transfer_order_invalid_state';
  END IF;

  SELECT * INTO v_line FROM public."TransferOrderLine" l
    WHERE l."organizationId"=p_org_id AND l."id"=p_line_id AND l."transferOrderId"=p_transfer_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transfer order line not found' USING ERRCODE='23514', CONSTRAINT='transfer_order_line_not_found'; END IF;
  IF v_line."dispatchMovementId" IS NULL OR v_line."transferGroupId" IS NULL THEN
    RAISE EXCEPTION 'Transfer line not dispatched' USING ERRCODE='55000', CONSTRAINT='transfer_line_not_dispatched';
  END IF;
  IF p_received_quantity IS NULL OR p_received_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be positive' USING ERRCODE='23514', CONSTRAINT='quantity_invalid';
  END IF;

  v_remaining := v_line."shippedQuantity" - v_line."receivedQuantity";
  IF p_received_quantity > v_remaining THEN
    RAISE EXCEPTION 'Over-receipt not allowed' USING ERRCODE='55000', CONSTRAINT='transfer_over_receipt';
  END IF;

  v_new_received := v_line."receivedQuantity" + p_received_quantity;
  UPDATE public."TransferOrderLine"
    SET "receivedQuantity" = v_new_received, "updatedAt" = clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=p_line_id;

  v_delta := v_line."shippedQuantity" - v_new_received;
  IF p_create_discrepancy AND v_delta > 0 THEN
    -- record discrepancy for the remaining shortfall (idempotent via separate operation key by caller)
    INSERT INTO public."TransferDiscrepancy"("organizationId","transferGroupId","productId","lotId","quantity","status","resolutionNote","createdByUserId")
    VALUES (p_org_id, v_line."transferGroupId", v_line."productId", v_line."lotId", v_delta, 'OPEN', p_discrepancy_note, p_actor_user_id)
    RETURNING "id" INTO v_discrepancy_id;
    PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_discrepancy.created', 'TransferDiscrepancy', v_discrepancy_id::text,
      jsonb_build_object('operation', p_operation, 'discrepancyId', v_discrepancy_id, 'transferOrderId', p_transfer_order_id, 'transferOrderLineId', p_line_id));
  END IF;

  SELECT bool_and(l."receivedQuantity" >= l."shippedQuantity") INTO v_all_received
    FROM public."TransferOrderLine" l WHERE l."organizationId"=p_org_id AND l."transferOrderId"=p_transfer_order_id;
  UPDATE public."TransferOrder"
    SET "status" = CASE WHEN v_all_received THEN 'RECEIVED'::public."TransferOrderStatus" ELSE 'PARTIALLY_RECEIVED'::public."TransferOrderStatus" END,
        "updatedAt" = clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=p_transfer_order_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'inventory.transfer_order.received', 'TransferOrderLine', p_line_id::text,
    jsonb_build_object('operation', p_operation, 'transferOrderId', p_transfer_order_id, 'transferOrderLineId', p_line_id, 'receivedQuantity', p_received_quantity, 'discrepancyId', v_discrepancy_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'TransferOrderLine', p_line_id::text);
  RETURN p_line_id;
END;
$function$;

REVOKE ALL ON FUNCTION public."create_transfer_order"(uuid,uuid,text,text,text,text,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."add_transfer_order_line"(uuid,uuid,text,text,text,uuid,int,uuid,uuid,uuid,numeric,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."approve_transfer_order"(uuid,uuid,text,text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."cancel_transfer_order"(uuid,uuid,text,text,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."dispatch_transfer_order"(uuid,uuid,text,text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."receive_transfer_order"(uuid,uuid,text,text,text,uuid,uuid,numeric,boolean,text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public."create_transfer_order"(uuid,uuid,text,text,text,text,uuid,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."add_transfer_order_line"(uuid,uuid,text,text,text,uuid,int,uuid,uuid,uuid,numeric,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."approve_transfer_order"(uuid,uuid,text,text,text,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."cancel_transfer_order"(uuid,uuid,text,text,text,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."dispatch_transfer_order"(uuid,uuid,text,text,text,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."receive_transfer_order"(uuid,uuid,text,text,text,uuid,uuid,numeric,boolean,text) TO stockflow_runtime;






GRANT SELECT ON TABLE public."TransferOrder" TO stockflow_runtime;
GRANT SELECT ON TABLE public."TransferOrderLine" TO stockflow_runtime;
