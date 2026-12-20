-- DEF-32: reject GRN reversal that would leave returnedQuantity > receivedQuantity.
-- Additive only. No DB-0..DB-6 or earlier migrations modified.
-- Constraint maps to 409 INVALID_STATE_TRANSITION in the API.

-- 1) Preflight: abort (no auto-repair) if legacy rows violate the invariant.
DO $$
DECLARE
  v_bad bigint;
BEGIN
  SELECT count(*) INTO v_bad
    FROM public."PurchaseOrderLine"
   WHERE "returnedQuantity" > "receivedQuantity";
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'DEF-32 preflight: % PurchaseOrderLine row(s) have returnedQuantity > receivedQuantity; resolve manually', v_bad
      USING ERRCODE='23514', CONSTRAINT='def32_preflight_invariant_violation';
  END IF;
END
$$;

-- 2) Backstop invariant on the correct table.
ALTER TABLE public."PurchaseOrderLine"
  ADD CONSTRAINT "PurchaseOrderLine_returned_within_received_check"
  CHECK ("returnedQuantity" <= "receivedQuantity");

-- 3) Guarded reversal. Same signature, same lock order as post_supplier_return:
--    header doc -> purchasing_lock_po -> PurchaseOrder -> doc line (ordered)
--    -> PurchaseOrderLine -> balance/movement.
CREATE OR REPLACE FUNCTION public."reverse_goods_receipt"(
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
  v_movement public."StockMovement"%ROWTYPE;
  v_leg int := 0;
  v_all_received boolean;
  v_any_received boolean;
  v_post_received numeric;
BEGIN
  PERFORM public."purchasing_assert_permission"(p_org_id, p_actor_user_id, 'purchasing.receive_po');

  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;

  SELECT * INTO v_gr FROM public."GoodsReceipt" gr WHERE gr."organizationId"=p_org_id AND gr."id"=p_goods_receipt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Goods receipt not found' USING ERRCODE='23514', CONSTRAINT='goods_receipt_not_found'; END IF;
  IF v_gr."status" = 'REVERSED' THEN
    RAISE EXCEPTION 'Receipt already reversed' USING ERRCODE='23514', CONSTRAINT='receipt_already_reversed';
  END IF;
  IF v_gr."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'Only POSTED receipt can be reversed' USING ERRCODE='23514', CONSTRAINT='goods_receipt_status_invalid';
  END IF;

  PERFORM public."purchasing_lock_po"(p_org_id, v_gr."purchaseOrderId");
  SELECT * INTO v_po FROM public."PurchaseOrder" po WHERE po."organizationId"=p_org_id AND po."id"=v_gr."purchaseOrderId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found' USING ERRCODE='23514', CONSTRAINT='purchase_order_not_found'; END IF;

  v_leg := 0;
  FOR v_line IN
    SELECT l.* FROM public."GoodsReceiptLine" l
    WHERE l."organizationId"=p_org_id AND l."goodsReceiptId"=p_goods_receipt_id
    ORDER BY l."lineNo" ASC, l."id" ASC
    FOR UPDATE
  LOOP
    IF v_line."movementId" IS NULL THEN
      RAISE EXCEPTION 'Posted receipt line missing movement' USING ERRCODE='23514', CONSTRAINT='goods_receipt_line_movement_missing';
    END IF;
    SELECT * INTO v_movement FROM public."StockMovement" m
    WHERE m."organizationId"=p_org_id AND m."id"=v_line."movementId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Movement not found' USING ERRCODE='23514', CONSTRAINT='movement_not_found';
    END IF;

    -- pre-check unreversed (backstop also exists as StockMovement_reversal_uq)
    IF EXISTS (SELECT 1 FROM public."StockMovement" m WHERE m."organizationId"=p_org_id AND m."reversalOfMovementId"=v_line."movementId") THEN
      RAISE EXCEPTION 'Movement already reversed' USING ERRCODE='23514', CONSTRAINT='movement_already_reversed';
    END IF;

    -- Lock the PO line before balance/movement, matching post_supplier_return.
    SELECT * INTO v_pol FROM public."PurchaseOrderLine" pol WHERE pol."organizationId"=p_org_id AND pol."id"=v_line."purchaseOrderLineId" FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PO line not found' USING ERRCODE='23514', CONSTRAINT='purchase_order_line_not_found'; END IF;

    -- DEF-32 guard: returned quantity must not exceed post-reversal received quantity.
    v_post_received := GREATEST(0, v_pol."receivedQuantity" - v_line."receivedQuantity");
    IF v_pol."returnedQuantity" > v_post_received THEN
      RAISE EXCEPTION 'GRN reversal rejected (grn_reversal_exceeded): returned quantity would exceed received quantity'
        USING ERRCODE='23514', CONSTRAINT='grn_reversal_exceeded';
    END IF;

    -- Lock the balance key for the receipt destination (source side of the
    -- reversal) with the same canonical sorted-lock scheme as post_supplier_return.
    IF v_movement."destinationWarehouseId" IS NOT NULL AND v_movement."destinationLocationId" IS NOT NULL THEN
      PERFORM public."inventory_acquire_sorted_locks"(
        ARRAY[]::text[],
        ARRAY[public."inventory_balance_key_locks"(
          p_org_id, v_movement."productId",
          v_movement."destinationWarehouseId", v_movement."destinationLocationId", v_movement."destinationLotId"
        )]
      );
    END IF;

    PERFORM public."inventory_reverse_movement_core"(p_org_id, p_actor_user_id, p_operation, p_idempotency_key, v_leg, v_movement."id");

    UPDATE public."PurchaseOrderLine"
    SET "receivedQuantity" = v_post_received, "updatedAt"=clock_timestamp()
    WHERE "organizationId"=p_org_id AND "id"=v_pol."id";

    v_leg := v_leg + 1;
  END LOOP;

  IF v_leg = 0 THEN RAISE EXCEPTION 'Receipt has no lines' USING ERRCODE='23514', CONSTRAINT='goods_receipt_no_lines'; END IF;

  SELECT bool_and(pol."receivedQuantity" >= pol."orderedQuantity"), bool_or(pol."receivedQuantity" > 0)
  INTO v_all_received, v_any_received
  FROM public."PurchaseOrderLine" pol WHERE pol."organizationId"=p_org_id AND pol."purchaseOrderId"=v_po."id";

  UPDATE public."PurchaseOrder"
  SET "status" = CASE
      WHEN COALESCE(v_all_received,false) THEN 'RECEIVED'::public."PurchaseOrderStatus"
      WHEN COALESCE(v_any_received,false) THEN 'PARTIALLY_RECEIVED'::public."PurchaseOrderStatus"
      ELSE 'APPROVED'::public."PurchaseOrderStatus"
    END,
    "updatedAt"=clock_timestamp()
  WHERE "organizationId"=p_org_id AND "id"=v_po."id";

  UPDATE public."GoodsReceipt" SET "status"='REVERSED', "reversedAt"=clock_timestamp(), "reversedByUserId"=p_actor_user_id, "updatedAt"=clock_timestamp()
  WHERE "organizationId"=p_org_id AND "id"=p_goods_receipt_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'purchasing.receipt.reversed', 'GoodsReceipt', p_goods_receipt_id::text,
    jsonb_build_object('operation',p_operation,'goodsReceiptId',p_goods_receipt_id,'purchaseOrderId',v_po."id"));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'GoodsReceipt', p_goods_receipt_id::text);
  RETURN p_goods_receipt_id;
END;
$function$;

REVOKE ALL ON FUNCTION public."reverse_goods_receipt"(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."reverse_goods_receipt"(uuid, uuid, text, text, text, uuid) TO stockflow_runtime;
