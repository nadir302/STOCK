-- Slice I completion: production consumption costing (additive).
-- Adds StockMovementCost sidecar (append-only) and replaces post_production_order
-- to stamp weighted-average consumption costs at posting time.

CREATE TABLE IF NOT EXISTS public."StockMovementCost" (
  "organizationId" UUID NOT NULL,
  "movementId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "unitCost" NUMERIC(18,6) NOT NULL DEFAULT 0,
  "totalCost" NUMERIC(18,6) NOT NULL DEFAULT 0,
  "costMethod" TEXT NOT NULL DEFAULT 'WEIGHTED_AVERAGE',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockMovementCost_pkey" PRIMARY KEY ("organizationId","movementId"),
  CONSTRAINT "StockMovementCost_org_fkey" FOREIGN KEY ("organizationId") REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE OR REPLACE FUNCTION public."stock_movement_cost_block_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'StockMovementCost is append-only: % is not permitted', TG_OP
    USING ERRCODE = '55000', CONSTRAINT = 'stock_movement_cost_immutable';
END;
$$;

DROP TRIGGER IF EXISTS "StockMovementCost_block_update" ON public."StockMovementCost";
CREATE TRIGGER "StockMovementCost_block_update"
BEFORE UPDATE ON public."StockMovementCost"
FOR EACH ROW EXECUTE FUNCTION public."stock_movement_cost_block_mutation"();
DROP TRIGGER IF EXISTS "StockMovementCost_block_delete" ON public."StockMovementCost";
CREATE TRIGGER "StockMovementCost_block_delete"
BEFORE DELETE ON public."StockMovementCost"
FOR EACH ROW EXECUTE FUNCTION public."stock_movement_cost_block_mutation"();

REVOKE ALL ON TABLE public."StockMovementCost" FROM PUBLIC;
GRANT SELECT ON TABLE public."StockMovementCost" TO stockflow_runtime;
GRANT INSERT ON TABLE public."StockMovementCost" TO stockflow_runtime;

CREATE OR REPLACE FUNCTION public."post_production_order"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text,
  p_idempotency_key text, p_payload_hash text, p_order_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_order public."ProductionOrder"%ROWTYPE;
  v_bom_line public."BillOfMaterialLine"%ROWTYPE;
  v_component public."ProductionOrderComponent"%ROWTYPE;
  v_product public."Product"%ROWTYPE;
  v_comp public."Product"%ROWTYPE;
  v_wh public."Warehouse"%ROWTYPE;
  v_loc public."StorageLocation"%ROWTYPE;
  v_serial record;
  v_bom_line_count integer := 0;
  v_component_count integer := 0;
  v_count integer;
  v_i integer;
  v_index integer := 0;
  v_output_lot_id uuid;
  v_output_serial_ids uuid[] := ARRAY[]::uuid[];
  v_serial_ids uuid[] := ARRAY[]::uuid[];
  v_consumptions jsonb := '[]'::jsonb;
  v_outputs jsonb;
  v_movement_ids uuid[];
  v_output_movement_id uuid;
  v_new_id uuid;
  v_serial_number text;
  v_nested_key text;
  v_avg_cost numeric(18,6);
  v_unit_cost numeric(18,6);
  v_total_cost numeric(18,6);
  v_comp_cost record;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'manufacturing.manage_production');
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'inventory.create_movement');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;

  PERFORM public."manufacturing_lock_mo"(p_org_id, p_order_id);
  SELECT * INTO v_order FROM public."ProductionOrder" o
  WHERE o."organizationId" = p_org_id AND o."id" = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found' USING ERRCODE='23514', CONSTRAINT='production_order_not_found';
  END IF;
  IF v_order."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'Production order is not postable' USING ERRCODE='23514', CONSTRAINT='production_order_status_invalid';
  END IF;

  -- BOM fidelity / completeness
  SELECT count(*)::int INTO v_bom_line_count FROM public."BillOfMaterialLine" bl
  WHERE bl."organizationId" = p_org_id AND bl."billOfMaterialId" = v_order."billOfMaterialId";
  IF v_bom_line_count = 0 THEN
    RAISE EXCEPTION 'Production order has no components' USING ERRCODE='23514', CONSTRAINT='production_order_incomplete';
  END IF;
  FOR v_bom_line IN
    SELECT * FROM public."BillOfMaterialLine" bl
    WHERE bl."organizationId" = p_org_id AND bl."billOfMaterialId" = v_order."billOfMaterialId"
    ORDER BY bl."lineNo" ASC, bl."id" ASC
  LOOP
    SELECT * INTO v_component FROM public."ProductionOrderComponent" c
    WHERE c."organizationId" = p_org_id AND c."productionOrderId" = p_order_id
      AND c."componentProductId" = v_bom_line."componentProductId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Production order is missing component %', v_bom_line."componentProductId"
        USING ERRCODE='23514', CONSTRAINT='production_order_incomplete';
    END IF;
    IF v_component."requiredQuantity" <> v_bom_line."quantity" THEN
      RAISE EXCEPTION 'Component quantity does not match BOM requirement' USING ERRCODE='23514', CONSTRAINT='component_quantity_mismatch';
    END IF;
    v_component_count := v_component_count + 1;
  END LOOP;
  SELECT count(*)::int INTO v_i FROM public."ProductionOrderComponent" c
  WHERE c."organizationId" = p_org_id AND c."productionOrderId" = p_order_id;
  IF v_i <> v_bom_line_count THEN
    RAISE EXCEPTION 'Production order contains components outside its BOM' USING ERRCODE='23514', CONSTRAINT='component_not_in_bom';
  END IF;

  -- Output product / destination validation (DEF-15)
  SELECT * INTO v_product FROM public."Product" p
  WHERE p."organizationId" = p_org_id AND p."id" = v_order."productId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE='23503', CONSTRAINT='ProductionOrder_organizationId_productId_fkey';
  END IF;
  SELECT * INTO v_wh FROM public."Warehouse" w
  WHERE w."organizationId" = p_org_id AND w."id" = v_order."destinationWarehouseId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Destination warehouse not found' USING ERRCODE='23503', CONSTRAINT='ProductionOrder_organizationId_destinationWarehouseId_fkey';
  END IF;
  SELECT * INTO v_loc FROM public."StorageLocation" sl
  WHERE sl."organizationId" = p_org_id AND sl."warehouseId" = v_order."destinationWarehouseId"
    AND sl."id" = v_order."destinationLocationId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Destination location not found' USING ERRCODE='23503', CONSTRAINT='ProductionOrder_organizationId_destinationWarehouseId_dest_fkey';
  END IF;
  IF v_product."status" <> 'ACTIVE' OR v_wh."status" <> 'ACTIVE' OR v_loc."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Inactive master data cannot receive production output' USING ERRCODE='23514', CONSTRAINT='inactive_placement';
  END IF;

  -- Output lot resolution / auto-creation
  IF v_product."trackLots" THEN
    IF v_order."outputLotId" IS NULL THEN
      v_output_lot_id := gen_random_uuid();
      INSERT INTO public."ProductLot" ("id","organizationId","productId","lotNumber")
      VALUES (v_output_lot_id, p_org_id, v_order."productId",
        'PRD-' || upper(substr(replace(v_order."id"::text, '-', ''), 1, 12)));
      UPDATE public."ProductionOrder"
      SET "outputLotId" = v_output_lot_id, "updatedAt" = clock_timestamp()
      WHERE "organizationId" = p_org_id AND "id" = p_order_id;
    ELSE
      SELECT pl."id" INTO v_output_lot_id
      FROM public."ProductLot" pl
      WHERE pl."organizationId" = p_org_id AND pl."productId" = v_order."productId"
        AND pl."id" = v_order."outputLotId";
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Output lot not found for product' USING ERRCODE='23514', CONSTRAINT='lot_not_found';
      END IF;
    END IF;
  ELSE
    IF v_order."outputLotId" IS NOT NULL THEN
      RAISE EXCEPTION 'Lot not allowed for non-lot-tracked product' USING ERRCODE='23514', CONSTRAINT='lot_not_allowed';
    END IF;
    v_output_lot_id := NULL;
  END IF;

  -- Output serial resolution / auto-creation
  IF v_product."trackSerials" THEN
    IF v_order."outputQuantity" <> trunc(v_order."outputQuantity") THEN
      RAISE EXCEPTION 'Serial-tracked output quantity must be integer' USING ERRCODE='23514', CONSTRAINT='serial_quantity_invalid';
    END IF;
    SELECT count(*)::int INTO v_count FROM public."ProductionOrderOutputSerial" os
    WHERE os."organizationId" = p_org_id AND os."productionOrderId" = p_order_id;
    IF v_count = 0 THEN
      FOR v_i IN 1..(v_order."outputQuantity"::int) LOOP
        v_new_id := gen_random_uuid();
        v_serial_number := 'SN-MO-' || upper(substr(replace(v_order."id"::text, '-', ''), 1, 8)) || '-' || v_i::text;
        INSERT INTO public."ProductSerial" ("id","organizationId","productId","lotId","serialNumber","status")
        VALUES (v_new_id, p_org_id, v_order."productId", v_output_lot_id, v_serial_number, 'RECEIVED');
        INSERT INTO public."ProductionOrderOutputSerial" ("organizationId","productionOrderId","productSerialId")
        VALUES (p_org_id, p_order_id, v_new_id);
        v_output_serial_ids := array_append(v_output_serial_ids, v_new_id);
      END LOOP;
    ELSE
      IF v_count <> v_order."outputQuantity"::int THEN
        RAISE EXCEPTION 'Serial count mismatch' USING ERRCODE='23514', CONSTRAINT='serial_count_mismatch';
      END IF;
      SELECT COALESCE(array_agg(os."productSerialId" ORDER BY s."serialNumber", os."productSerialId"), ARRAY[]::uuid[])
      INTO v_output_serial_ids
      FROM public."ProductionOrderOutputSerial" os
      JOIN public."ProductSerial" s
        ON s."organizationId" = os."organizationId" AND s."id" = os."productSerialId"
      WHERE os."organizationId" = p_org_id AND os."productionOrderId" = p_order_id;
      FOR v_serial IN
        SELECT s."id", s."productId", s."lotId", s."status"::text AS status
        FROM public."ProductSerial" s
        WHERE s."organizationId" = p_org_id AND s."id" = ANY(v_output_serial_ids)
      LOOP
        IF v_serial."productId" <> v_order."productId" THEN
          RAISE EXCEPTION 'Serial belongs to different product' USING ERRCODE='23514', CONSTRAINT='serial_product_mismatch';
        END IF;
        IF v_serial."lotId" IS DISTINCT FROM v_output_lot_id THEN
          RAISE EXCEPTION 'Serial lot does not match output lot' USING ERRCODE='23514', CONSTRAINT='serial_lot_mismatch';
        END IF;
        IF v_serial."status" <> 'RECEIVED' THEN
          RAISE EXCEPTION 'Output serial must be RECEIVED before posting' USING ERRCODE='23514', CONSTRAINT='serial_transition_invalid';
        END IF;
      END LOOP;
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public."ProductionOrderOutputSerial" os
      WHERE os."organizationId" = p_org_id AND os."productionOrderId" = p_order_id
    ) THEN
      RAISE EXCEPTION 'Serials not allowed for non-serial-tracked product' USING ERRCODE='23514', CONSTRAINT='serial_not_allowed';
    END IF;
    v_output_serial_ids := ARRAY[]::uuid[];
  END IF;

  -- Components -> consumptions JSON (stable lineNo order)
  v_component_count := 0;
  v_consumptions := '[]'::jsonb;
  FOR v_component IN
    SELECT * FROM public."ProductionOrderComponent" c
    WHERE c."organizationId" = p_org_id AND c."productionOrderId" = p_order_id
    ORDER BY c."lineNo" ASC, c."id" ASC
  LOOP
    SELECT * INTO v_comp FROM public."Product" p
    WHERE p."organizationId" = p_org_id AND p."id" = v_component."componentProductId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Component product not found' USING ERRCODE='23514', CONSTRAINT='product_not_found';
    END IF;
    SELECT * INTO v_wh FROM public."Warehouse" w
    WHERE w."organizationId" = p_org_id AND w."id" = v_component."sourceWarehouseId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Source warehouse not found' USING ERRCODE='23514', CONSTRAINT='warehouse_not_found';
    END IF;
    SELECT * INTO v_loc FROM public."StorageLocation" sl
    WHERE sl."organizationId" = p_org_id AND sl."warehouseId" = v_component."sourceWarehouseId"
      AND sl."id" = v_component."sourceLocationId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Source location not found' USING ERRCODE='23514', CONSTRAINT='storage_location_not_found';
    END IF;
    IF v_comp."status" <> 'ACTIVE' OR v_wh."status" <> 'ACTIVE' OR v_loc."status" <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Inactive master data cannot be consumed' USING ERRCODE='23514', CONSTRAINT='inactive_placement';
    END IF;

    IF v_comp."trackLots" THEN
      IF v_component."lotId" IS NULL THEN
        RAISE EXCEPTION 'Lot is required for lot-tracked component' USING ERRCODE='23514', CONSTRAINT='lot_required';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public."ProductLot" pl
        WHERE pl."organizationId" = p_org_id AND pl."productId" = v_component."componentProductId"
          AND pl."id" = v_component."lotId"
      ) THEN
        RAISE EXCEPTION 'Lot not found for component product' USING ERRCODE='23514', CONSTRAINT='lot_not_found';
      END IF;
    ELSE
      IF v_component."lotId" IS NOT NULL THEN
        RAISE EXCEPTION 'Lot not allowed for non-lot-tracked product' USING ERRCODE='23514', CONSTRAINT='lot_not_allowed';
      END IF;
    END IF;

    v_serial_ids := ARRAY[]::uuid[];
    IF v_comp."trackSerials" THEN
      IF v_component."requiredQuantity" <> trunc(v_component."requiredQuantity") THEN
        RAISE EXCEPTION 'Serial-tracked component quantity must be integer' USING ERRCODE='23514', CONSTRAINT='serial_quantity_invalid';
      END IF;
      SELECT count(*)::int INTO v_count FROM public."ProductionOrderComponentSerial" cs
      WHERE cs."organizationId" = p_org_id AND cs."productionComponentId" = v_component."id";
      SELECT COALESCE(array_agg(cs."productSerialId" ORDER BY s."serialNumber", cs."productSerialId"), ARRAY[]::uuid[])
      INTO v_serial_ids
      FROM public."ProductionOrderComponentSerial" cs
      JOIN public."ProductSerial" s
        ON s."organizationId" = cs."organizationId" AND s."id" = cs."productSerialId"
      WHERE cs."organizationId" = p_org_id AND cs."productionComponentId" = v_component."id";
      IF v_count <> v_component."requiredQuantity"::int
         OR COALESCE(array_length(v_serial_ids, 1), 0) <> v_count THEN
        RAISE EXCEPTION 'Serial count mismatch' USING ERRCODE='23514', CONSTRAINT='serial_count_mismatch';
      END IF;
      FOR v_serial IN
        SELECT s."id", s."productId", s."lotId", s."status"::text AS status
        FROM public."ProductSerial" s
        WHERE s."organizationId" = p_org_id AND s."id" = ANY(v_serial_ids)
        ORDER BY s."id"
      LOOP
        IF v_serial."productId" <> v_component."componentProductId" THEN
          RAISE EXCEPTION 'Serial belongs to different product' USING ERRCODE='23514', CONSTRAINT='serial_product_mismatch';
        END IF;
        IF v_serial."lotId" IS DISTINCT FROM v_component."lotId" THEN
          RAISE EXCEPTION 'Serial lot does not match component lot' USING ERRCODE='23514', CONSTRAINT='serial_lot_mismatch';
        END IF;
        IF v_serial."status" NOT IN ('IN_STOCK','RETURNED') THEN
          RAISE EXCEPTION 'Serial cannot transition on production consumption' USING ERRCODE='23514', CONSTRAINT='serial_transition_invalid';
        END IF;
      END LOOP;
    ELSE
      IF EXISTS (
        SELECT 1 FROM public."ProductionOrderComponentSerial" cs
        WHERE cs."organizationId" = p_org_id AND cs."productionComponentId" = v_component."id"
      ) THEN
        RAISE EXCEPTION 'Serials not allowed for non-serial-tracked product' USING ERRCODE='23514', CONSTRAINT='serial_not_allowed';
      END IF;
    END IF;

    v_consumptions := v_consumptions || jsonb_build_array(jsonb_build_object(
      'quantity', v_component."requiredQuantity",
      'productId', v_component."componentProductId",
      'sourceWarehouseId', v_component."sourceWarehouseId",
      'sourceLocationId', v_component."sourceLocationId",
      'sourceLotId', v_component."lotId",
      'serialIds', to_jsonb(v_serial_ids)
    ));
    v_component_count := v_component_count + 1;
  END LOOP;

  v_outputs := jsonb_build_array(jsonb_build_object(
    'quantity', v_order."outputQuantity",
    'productId', v_order."productId",
    'destinationWarehouseId', v_order."destinationWarehouseId",
    'destinationLocationId', v_order."destinationLocationId",
    'destinationLotId', v_output_lot_id,
    'destinationState', v_order."destinationState"::text,
    'serialIds', to_jsonb(v_output_serial_ids)
  ));

  v_nested_key := 'mo:' || p_order_id::text || ':' || p_idempotency_key;
  v_movement_ids := public."post_production"(
    p_org_id, p_actor_user_id, v_nested_key, p_payload_hash,
    v_order."productionGroupId", v_consumptions, v_outputs
  );
  IF COALESCE(array_length(v_movement_ids, 1), 0) <> v_component_count + 1 THEN
    RAISE EXCEPTION 'Production posting returned an unexpected movement count' USING ERRCODE='55000', CONSTRAINT='production_posting_inconsistent';
  END IF;

  v_index := 1;
  FOR v_component IN
    SELECT * FROM public."ProductionOrderComponent" c
    WHERE c."organizationId" = p_org_id AND c."productionOrderId" = p_order_id
    ORDER BY c."lineNo" ASC, c."id" ASC
  LOOP
    UPDATE public."ProductionOrderComponent"
    SET "movementId" = v_movement_ids[v_index], "updatedAt" = clock_timestamp()
    WHERE "organizationId" = p_org_id AND "id" = v_component."id";
    v_index := v_index + 1;
  END LOOP;
  v_output_movement_id := v_movement_ids[v_component_count + 1];

  -- Slice I: production consumption costing (weighted average at posting time)
  v_index := 1;
  FOR v_component IN
    SELECT * FROM public."ProductionOrderComponent" c
    WHERE c."organizationId" = p_org_id AND c."productionOrderId" = p_order_id
    ORDER BY c."lineNo" ASC, c."id" ASC
  LOOP
    SELECT pc."averageCost", pc."totalQty", pc."totalValue"
    INTO v_comp_cost
    FROM public."ProductCost" pc
    WHERE pc."organizationId" = p_org_id AND pc."productId" = v_component."componentProductId"
    FOR UPDATE;

    v_unit_cost := COALESCE(v_comp_cost."averageCost", 0);
    v_total_cost := v_component."requiredQuantity" * v_unit_cost;

    INSERT INTO public."StockMovementCost"("organizationId","movementId","productId","unitCost","totalCost","costMethod")
    VALUES (p_org_id, v_movement_ids[v_index], v_component."componentProductId", v_unit_cost, v_total_cost, 'WEIGHTED_AVERAGE')
    ON CONFLICT ("organizationId","movementId") DO NOTHING;

    -- keep ProductCost totals consistent with consumption (avg unchanged)
    IF FOUND AND v_comp_cost."totalQty" IS NOT NULL THEN
      UPDATE public."ProductCost"
      SET "totalQty" = GREATEST(0, "totalQty" - v_component."requiredQuantity"),
          "totalValue" = GREATEST(0, "totalValue" - v_total_cost),
          "updatedAt" = clock_timestamp()
      WHERE "organizationId" = p_org_id AND "productId" = v_component."componentProductId";
    END IF;

    v_index := v_index + 1;
  END LOOP;

  UPDATE public."ProductionOrder"
  SET "status" = 'POSTED', "postedAt" = clock_timestamp(), "postedByUserId" = p_actor_user_id,
      "outputMovementId" = v_output_movement_id, "updatedAt" = clock_timestamp()
  WHERE "organizationId" = p_org_id AND "id" = p_order_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'manufacturing.order.posted', 'ProductionOrder', p_order_id::text,
    jsonb_build_object('operation', p_operation, 'productionOrderId', p_order_id, 'billOfMaterialId', v_order."billOfMaterialId",
      'productId', v_order."productId", 'productionGroupId', v_order."productionGroupId",
      'previousStatus', 'DRAFT', 'nextStatus', 'POSTED', 'status', 'POSTED'));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'ProductionOrder', p_order_id::text);
  RETURN p_order_id;
END;
$function$;

REVOKE ALL ON FUNCTION public."post_production_order"(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."post_production_order"(uuid, uuid, text, text, text, uuid) TO stockflow_runtime;
