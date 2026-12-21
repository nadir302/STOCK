-- Slice I: weighted-average costing (additive).
-- Adds ProductCost, unitCost on GoodsReceiptLine/StockMovement, valuation support.
-- Replaces record_goods_receipt_line and post_goods_receipt (backward compatible: unitCost optional).

ALTER TABLE public."GoodsReceiptLine" ADD COLUMN IF NOT EXISTS "unitCost" NUMERIC(18,6);
ALTER TABLE public."GoodsReceiptLine" DROP CONSTRAINT IF EXISTS "GoodsReceiptLine_unitCost_nonneg";
ALTER TABLE public."GoodsReceiptLine" ADD CONSTRAINT "GoodsReceiptLine_unitCost_nonneg" CHECK ("unitCost" IS NULL OR "unitCost" >= 0);

ALTER TABLE public."StockMovement" ADD COLUMN IF NOT EXISTS "unitCost" NUMERIC(18,6);
ALTER TABLE public."StockMovement" ADD COLUMN IF NOT EXISTS "totalCost" NUMERIC(18,6);

CREATE TABLE IF NOT EXISTS public."ProductCost" (
  "organizationId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "averageCost" NUMERIC(18,6) NOT NULL DEFAULT 0,
  "lastReceiptCost" NUMERIC(18,6),
  "totalQty" NUMERIC(18,6) NOT NULL DEFAULT 0,
  "totalValue" NUMERIC(18,6) NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductCost_pkey" PRIMARY KEY ("organizationId","productId"),
  CONSTRAINT "ProductCost_org_fkey" FOREIGN KEY ("organizationId") REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ProductCost_product_fkey" FOREIGN KEY ("organizationId","productId") REFERENCES public."Product"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ProductCost_avg_nonneg" CHECK ("averageCost" >= 0),
  CONSTRAINT "ProductCost_qty_nonneg" CHECK ("totalQty" >= 0)
);
GRANT SELECT ON TABLE public."ProductCost" TO stockflow_runtime;

CREATE OR REPLACE FUNCTION public."record_goods_receipt_line"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_goods_receipt_id uuid, p_purchase_order_line_id uuid, p_line_no int, p_received_quantity numeric,
  p_destination_state public."MovementState" DEFAULT 'ON_HAND', p_lot_id uuid DEFAULT NULL, p_note text DEFAULT NULL,
  p_unit_cost numeric DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_gr public."GoodsReceipt"%ROWTYPE; v_pol public."PurchaseOrderLine"%ROWTYPE; v_id uuid;
BEGIN
  PERFORM public."purchasing_assert_permission"(p_org_id, p_actor_user_id, 'purchasing.receive_po');
  IF p_unit_cost IS NOT NULL AND p_unit_cost < 0 THEN
    RAISE EXCEPTION 'Unit cost cannot be negative' USING ERRCODE='23514', CONSTRAINT='unit_cost_invalid';
  END IF;
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_gr FROM public."GoodsReceipt" gr WHERE gr."organizationId"=p_org_id AND gr."id"=p_goods_receipt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Goods receipt not found' USING ERRCODE='23514', CONSTRAINT='goods_receipt_not_found'; END IF;
  IF v_gr."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Receipt is not editable' USING ERRCODE='23514', CONSTRAINT='goods_receipt_status_invalid'; END IF;
  SELECT * INTO v_pol FROM public."PurchaseOrderLine" pol WHERE pol."organizationId"=p_org_id AND pol."id"=p_purchase_order_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PO line not found' USING ERRCODE='23514', CONSTRAINT='purchase_order_line_not_found'; END IF;
  IF v_pol."purchaseOrderId" <> v_gr."purchaseOrderId" THEN RAISE EXCEPTION 'PO line does not belong to receipt PO' USING ERRCODE='23514', CONSTRAINT='goods_receipt_po_line_mismatch'; END IF;
  INSERT INTO public."GoodsReceiptLine"("organizationId","goodsReceiptId","purchaseOrderLineId","lineNo","receivedQuantity","destinationState","lotId","note","unitCost")
  VALUES (p_org_id, p_goods_receipt_id, p_purchase_order_line_id, p_line_no, p_received_quantity, p_destination_state, p_lot_id, p_note, p_unit_cost)
  RETURNING "id" INTO v_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'purchasing.receipt.created', 'GoodsReceiptLine', v_id::text,
    jsonb_build_object('operation',p_operation,'goodsReceiptId',p_goods_receipt_id,'goodsReceiptLineId',v_id,'purchaseOrderLineId',p_purchase_order_line_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'GoodsReceiptLine', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."post_goods_receipt"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_goods_receipt_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_gr public."GoodsReceipt"%ROWTYPE;
  v_po public."PurchaseOrder"%ROWTYPE;
  v_line record;
  v_pol public."PurchaseOrderLine"%ROWTYPE;
  v_product public."Product"%ROWTYPE;
  v_loc public."StorageLocation"%ROWTYPE;
  v_wh public."Warehouse"%ROWTYPE;
  v_movement_id uuid;
  v_leg int := 0;
  v_new_received numeric;
  v_all_received boolean;
  v_serial record;
  v_line_unit_cost numeric(18,6);
  v_old_total_qty numeric(18,6);
  v_old_total_value numeric(18,6);
  v_new_total_qty numeric(18,6);
  v_new_total_value numeric(18,6);
BEGIN
  PERFORM public."purchasing_assert_permission"(p_org_id, p_actor_user_id, 'purchasing.receive_po');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;

  SELECT * INTO v_gr FROM public."GoodsReceipt" gr WHERE gr."organizationId"=p_org_id AND gr."id"=p_goods_receipt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Goods receipt not found' USING ERRCODE='23514', CONSTRAINT='goods_receipt_not_found'; END IF;
  IF v_gr."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Receipt is not postable' USING ERRCODE='23514', CONSTRAINT='goods_receipt_status_invalid'; END IF;

  PERFORM public."purchasing_lock_po"(p_org_id, v_gr."purchaseOrderId");
  SELECT * INTO v_po FROM public."PurchaseOrder" po WHERE po."organizationId"=p_org_id AND po."id"=v_gr."purchaseOrderId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found' USING ERRCODE='23514', CONSTRAINT='purchase_order_not_found'; END IF;
  IF v_po."status" NOT IN ('APPROVED','PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'PO is not receivable in status %', v_po."status" USING ERRCODE='23514', CONSTRAINT='purchase_order_status_invalid';
  END IF;

  v_leg := 0;
  FOR v_line IN
    SELECT l.* FROM public."GoodsReceiptLine" l
    WHERE l."organizationId"=p_org_id AND l."goodsReceiptId"=p_goods_receipt_id
    ORDER BY l."lineNo" ASC, l."id" ASC
    FOR UPDATE
  LOOP
    SELECT * INTO v_pol FROM public."PurchaseOrderLine" pol
    WHERE pol."organizationId"=p_org_id AND pol."id"=v_line."purchaseOrderLineId" FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PO line not found' USING ERRCODE='23514', CONSTRAINT='purchase_order_line_not_found'; END IF;
    IF v_pol."purchaseOrderId" <> v_po."id" THEN RAISE EXCEPTION 'PO line does not belong to receipt PO' USING ERRCODE='23514', CONSTRAINT='goods_receipt_po_line_mismatch'; END IF;

    v_new_received := v_pol."receivedQuantity" + v_line."receivedQuantity";
    IF v_new_received > (v_pol."orderedQuantity" + v_pol."overReceiptTolerance") THEN
      RAISE EXCEPTION 'Over receipt not allowed' USING ERRCODE='23514', CONSTRAINT='po_over_receipt';
    END IF;

    SELECT * INTO v_product FROM public."Product" p WHERE p."organizationId"=p_org_id AND p."id"=v_pol."productId";
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found' USING ERRCODE='23514', CONSTRAINT='product_not_found'; END IF;
    SELECT * INTO v_wh FROM public."Warehouse" w WHERE w."organizationId"=p_org_id AND w."id"=v_pol."destinationWarehouseId";
    IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse not found' USING ERRCODE='23514', CONSTRAINT='warehouse_not_found'; END IF;
    SELECT * INTO v_loc FROM public."StorageLocation" sl WHERE sl."organizationId"=p_org_id AND sl."warehouseId"=v_pol."destinationWarehouseId" AND sl."id"=v_pol."destinationStorageLocationId";
    IF NOT FOUND THEN RAISE EXCEPTION 'Location not found' USING ERRCODE='23514', CONSTRAINT='storage_location_not_found'; END IF;

    -- DEF-15
    IF v_product."status" <> 'ACTIVE' OR v_wh."status" <> 'ACTIVE' OR v_loc."status" <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Inactive master data cannot receive stock' USING ERRCODE='23514', CONSTRAINT='inactive_placement';
    END IF;

    -- lot resolve/create inside wrapper (D7)
    IF v_product."trackLots" THEN
      IF v_line."lotId" IS NULL THEN
        -- auto-create lot for tracked product when not provided
        INSERT INTO public."ProductLot"("organizationId","productId","lotNumber")
        VALUES (p_org_id, v_pol."productId", 'RCV-' || substr(v_line."id"::text,1,8))
        ON CONFLICT ("organizationId","productId","lotNumber") DO UPDATE SET "updatedAt"=clock_timestamp()
        RETURNING "id" INTO v_line."lotId";
        UPDATE public."GoodsReceiptLine" SET "lotId"=v_line."lotId", "updatedAt"=clock_timestamp() WHERE "organizationId"=p_org_id AND "id"=v_line."id";
      ELSE
        IF NOT EXISTS (SELECT 1 FROM public."ProductLot" pl WHERE pl."organizationId"=p_org_id AND pl."productId"=v_pol."productId" AND pl."id"=v_line."lotId") THEN
          RAISE EXCEPTION 'Lot not found for product' USING ERRCODE='23514', CONSTRAINT='lot_not_found';
        END IF;
      END IF;
    ELSE
      IF v_line."lotId" IS NOT NULL THEN
        RAISE EXCEPTION 'Lot not allowed for non-lot-tracked product' USING ERRCODE='23514', CONSTRAINT='lot_not_allowed';
      END IF;
    END IF;

    -- lock balance key (xact advisory lock)
    PERFORM pg_advisory_xact_lock(hashtext('bal'), hashtext(p_org_id::text || ':' || v_pol."productId"::text || ':' || v_pol."destinationWarehouseId"::text || ':' || v_pol."destinationStorageLocationId"::text || ':' || COALESCE(v_line."lotId"::text,'00000000-0000-0000-0000-000000000000')));

    -- ensure balance row exists
    IF v_line."lotId" IS NULL THEN
      INSERT INTO public."StockBalance"("organizationId","productId","warehouseId","storageLocationId","lotId","onHandQuantity","reservedQuantity","quarantinedQuantity")
      VALUES (p_org_id, v_pol."productId", v_pol."destinationWarehouseId", v_pol."destinationStorageLocationId", NULL, 0, 0, 0)
      ON CONFLICT ("organizationId","productId","warehouseId","storageLocationId") WHERE "lotId" IS NULL DO NOTHING;
    ELSE
      INSERT INTO public."StockBalance"("organizationId","productId","warehouseId","storageLocationId","lotId","onHandQuantity","reservedQuantity","quarantinedQuantity")
      VALUES (p_org_id, v_pol."productId", v_pol."destinationWarehouseId", v_pol."destinationStorageLocationId", v_line."lotId", 0, 0, 0)
      ON CONFLICT ("organizationId","productId","warehouseId","storageLocationId","lotId") WHERE "lotId" IS NOT NULL DO NOTHING;
    END IF;

    -- serial handling (D7): resolve/create in wrapper, then transition
    IF v_product."trackSerials" THEN
      IF v_line."receivedQuantity" <> trunc(v_line."receivedQuantity") THEN
        RAISE EXCEPTION 'Serial-tracked receipt quantity must be integer' USING ERRCODE='23514', CONSTRAINT='serial_quantity_invalid';
      END IF;
      PERFORM set_config('stockflow.serial_transition', 'on', true);
      -- auto-create serials+links when none provided (wrapper creation path)
      IF NOT EXISTS (SELECT 1 FROM public."GoodsReceiptLineSerial" gls WHERE gls."organizationId"=p_org_id AND gls."goodsReceiptLineId"=v_line."id") THEN
        FOR i IN 1..(v_line."receivedQuantity"::int) LOOP
          INSERT INTO public."ProductSerial"("organizationId","productId","lotId","serialNumber","status")
          VALUES (p_org_id, v_pol."productId", v_line."lotId", 'SN-' || substr(v_line."id"::text,1,8) || '-' || i::text, 'RECEIVED')
          RETURNING "id" INTO v_movement_id; -- temp reuse var
          INSERT INTO public."GoodsReceiptLineSerial"("organizationId","goodsReceiptLineId","productSerialId")
          VALUES (p_org_id, v_line."id", v_movement_id);
        END LOOP;
        v_movement_id := NULL;
      END IF;
      FOR v_serial IN
        SELECT s.* FROM public."GoodsReceiptLineSerial" gls
        JOIN public."ProductSerial" s ON s."organizationId"=gls."organizationId" AND s."id"=gls."productSerialId"
        WHERE gls."organizationId"=p_org_id AND gls."goodsReceiptLineId"=v_line."id"
        FOR UPDATE OF s
      LOOP
        IF v_serial."productId" <> v_pol."productId" THEN
          RAISE EXCEPTION 'Serial belongs to different product' USING ERRCODE='23514', CONSTRAINT='serial_product_mismatch';
        END IF;
        IF v_serial."status" NOT IN ('RECEIVED','RETURNED','IN_TRANSIT','IN_STOCK') THEN
          RAISE EXCEPTION 'Serial cannot transition on receipt' USING ERRCODE='23514', CONSTRAINT='serial_transition_invalid';
        END IF;
        UPDATE public."ProductSerial" SET "status"='IN_STOCK', "lotId"=COALESCE(v_serial."lotId", v_line."lotId"), "updatedAt"=clock_timestamp()
        WHERE "organizationId"=p_org_id AND "id"=v_serial."id";
      END LOOP;
      -- DEF-16: count must match quantity
      IF (SELECT count(*) FROM public."GoodsReceiptLineSerial" gls WHERE gls."organizationId"=p_org_id AND gls."goodsReceiptLineId"=v_line."id") <> v_line."receivedQuantity"::int THEN
        RAISE EXCEPTION 'Serial count mismatch' USING ERRCODE='23514', CONSTRAINT='serial_count_mismatch';
      END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM public."GoodsReceiptLineSerial" gls WHERE gls."organizationId"=p_org_id AND gls."goodsReceiptLineId"=v_line."id") THEN
        RAISE EXCEPTION 'Serials not allowed for non-serial-tracked product' USING ERRCODE='23514', CONSTRAINT='serial_not_allowed';
      END IF;
    END IF;

    -- apply balance delta (RECEIPT destination side)
    PERFORM public."inventory_apply_sides_delta"(
      p_org_id,
      v_pol."productId",
      v_line."receivedQuantity",
      NULL, NULL, NULL, 'ON_HAND',
      v_pol."destinationWarehouseId", v_pol."destinationStorageLocationId", v_line."lotId", v_line."destinationState",
      0, true, 'insufficient_stock', 'balance_not_found'
    );

    -- insert movement (D6: operation post_goods_receipt, legNo)
    INSERT INTO public."StockMovement"(
      "organizationId","movementType","operation","idempotencyKey","legNo","quantity",
      "productId","baseUnitId","sourceWarehouseId","sourceLocationId","sourceLotId",
      "destinationWarehouseId","destinationLocationId","destinationLotId",
      "sourceState","destinationState","businessReferenceType","businessReferenceId",
      "occurredAt","actorUserId","unitCost","totalCost"
    ) VALUES (
      p_org_id,'RECEIPT',p_operation,p_idempotency_key,v_leg,v_line."receivedQuantity",
      v_pol."productId",v_pol."baseUnitId",NULL,NULL,NULL,
      v_pol."destinationWarehouseId",v_pol."destinationStorageLocationId",v_line."lotId",
      'ON_HAND',v_line."destinationState",'PURCHASE_RECEIPT',p_goods_receipt_id::text,
      clock_timestamp(),p_actor_user_id,
      v_line."unitCost",
      CASE WHEN v_line."unitCost" IS NULL THEN NULL ELSE (v_line."receivedQuantity" * v_line."unitCost") END
    ) RETURNING "id" INTO v_movement_id;

    -- serial movement links
    IF v_product."trackSerials" THEN
      INSERT INTO public."StockMovementSerial"("organizationId","movementId","serialId","serialStatusBefore","serialStatusAfter")
      SELECT p_org_id, v_movement_id, gls."productSerialId", 'RECEIVED'::public."SerialStatus", 'IN_STOCK'::public."SerialStatus"
      FROM public."GoodsReceiptLineSerial" gls
      WHERE gls."organizationId"=p_org_id AND gls."goodsReceiptLineId"=v_line."id";
    END IF;

    UPDATE public."GoodsReceiptLine" SET "movementId"=v_movement_id, "updatedAt"=clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=v_line."id";

    -- Slice I: weighted-average costing (when unitCost provided)
    v_line_unit_cost := v_line."unitCost";
    IF v_line_unit_cost IS NOT NULL THEN
      IF v_line_unit_cost < 0 THEN
        RAISE EXCEPTION 'Unit cost cannot be negative' USING ERRCODE='23514', CONSTRAINT='unit_cost_invalid';
      END IF;
      INSERT INTO public."ProductCost"("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue")
      VALUES (p_org_id, v_pol."productId", v_line_unit_cost, v_line_unit_cost, 0, 0)
      ON CONFLICT ("organizationId","productId") DO NOTHING;
      SELECT pc."totalQty", pc."totalValue" INTO v_old_total_qty, v_old_total_value
      FROM public."ProductCost" pc
      WHERE pc."organizationId"=p_org_id AND pc."productId"=v_pol."productId"
      FOR UPDATE;
      v_new_total_qty := COALESCE(v_old_total_qty,0) + v_line."receivedQuantity";
      v_new_total_value := COALESCE(v_old_total_value,0) + (v_line."receivedQuantity" * v_line_unit_cost);
      UPDATE public."ProductCost"
      SET "totalQty" = v_new_total_qty,
          "totalValue" = v_new_total_value,
          "averageCost" = CASE WHEN v_new_total_qty > 0 THEN v_new_total_value / v_new_total_qty ELSE 0 END,
          "lastReceiptCost" = v_line_unit_cost,
          "updatedAt" = clock_timestamp()
      WHERE "organizationId"=p_org_id AND "productId"=v_pol."productId";
      -- cost captured via ProductCost + GoodsReceiptLine.unitCost; StockMovement is append-only
    END IF;

    UPDATE public."PurchaseOrderLine" SET "receivedQuantity" = v_new_received, "updatedAt"=clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=v_pol."id";

    v_leg := v_leg + 1;
  END LOOP;

  IF v_leg = 0 THEN RAISE EXCEPTION 'Receipt has no lines' USING ERRCODE='23514', CONSTRAINT='goods_receipt_no_lines'; END IF;

  -- recompute PO status
  SELECT bool_and(pol."receivedQuantity" >= pol."orderedQuantity") INTO v_all_received
  FROM public."PurchaseOrderLine" pol WHERE pol."organizationId"=p_org_id AND pol."purchaseOrderId"=v_po."id";
  UPDATE public."PurchaseOrder"
  SET "status" = CASE WHEN COALESCE(v_all_received,false) THEN 'RECEIVED'::public."PurchaseOrderStatus" ELSE 'PARTIALLY_RECEIVED'::public."PurchaseOrderStatus" END,
      "updatedAt"=clock_timestamp()
  WHERE "organizationId"=p_org_id AND "id"=v_po."id";

  UPDATE public."GoodsReceipt" SET "status"='POSTED', "postedAt"=clock_timestamp(), "postedByUserId"=p_actor_user_id, "updatedAt"=clock_timestamp()
  WHERE "organizationId"=p_org_id AND "id"=p_goods_receipt_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'purchasing.receipt.posted', 'GoodsReceipt', p_goods_receipt_id::text,
    jsonb_build_object('operation',p_operation,'goodsReceiptId',p_goods_receipt_id,'purchaseOrderId',v_po."id"));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'GoodsReceipt', p_goods_receipt_id::text);
  RETURN p_goods_receipt_id;
END;
$function$;

REVOKE ALL ON FUNCTION public."record_goods_receipt_line"(uuid, uuid, text, text, text, uuid, uuid, int, numeric, public."MovementState", uuid, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."record_goods_receipt_line"(uuid, uuid, text, text, text, uuid, uuid, int, numeric, public."MovementState", uuid, text, numeric) TO stockflow_runtime;
REVOKE ALL ON FUNCTION public."post_goods_receipt"(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."post_goods_receipt"(uuid, uuid, text, text, text, uuid) TO stockflow_runtime;
