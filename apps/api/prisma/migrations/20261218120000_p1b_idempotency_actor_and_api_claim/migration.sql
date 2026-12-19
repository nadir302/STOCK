-- P1-B: idempotency actor binding + generic API claim/complete for direct-Prisma routes.
-- Additive only. No DB-0..DB-6 or P0-A historical migrations modified.
-- Merged from 3 p1b migrations into a single additive migration.

CREATE SCHEMA IF NOT EXISTS api;

-- Tighten existing inventory claim: same actor required on replay.
CREATE OR REPLACE FUNCTION public."inventory_idempotency_claim"(
  p_organization_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public."IdempotencyRecord"%ROWTYPE;
BEGIN
  INSERT INTO public."IdempotencyRecord" (
    "organizationId", "operation", "idempotencyKey", "payloadHash", "status", "actorUserId"
  )
  VALUES (
    p_organization_id, p_operation, p_idempotency_key, p_payload_hash, 'PROCESSING', p_actor_user_id
  )
  ON CONFLICT ("organizationId", "operation", "idempotencyKey") DO NOTHING
  RETURNING * INTO v_existing;

  IF v_existing."organizationId" IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', true);
  END IF;

  SELECT * INTO v_existing
  FROM public."IdempotencyRecord" ir
  WHERE ir."organizationId" = p_organization_id
    AND ir."operation" = p_operation
    AND ir."idempotencyKey" = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Idempotency claim row disappeared for key %', p_idempotency_key
      USING ERRCODE = '55000', CONSTRAINT = 'idempotency_record_inconsistent';
  END IF;

  IF v_existing."actorUserId" IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Idempotency key % was already used by a different actor', p_idempotency_key
      USING ERRCODE = '23514', CONSTRAINT = 'idempotency_actor_mismatch';
  END IF;

  IF v_existing."payloadHash"::text IS DISTINCT FROM p_payload_hash THEN
    RAISE EXCEPTION 'Idempotency key % was already used with a different payload', p_idempotency_key
      USING ERRCODE = '23514', CONSTRAINT = 'idempotency_payload_mismatch';
  END IF;

  IF v_existing."status" <> 'COMPLETED' THEN
    RAISE EXCEPTION 'Committed idempotency record % is not COMPLETED', p_idempotency_key
      USING ERRCODE = '55000', CONSTRAINT = 'idempotency_record_inconsistent';
  END IF;

  RETURN jsonb_build_object(
    'claimed', false,
    'responseType', v_existing."responseType",
    'responseId', v_existing."responseId"
  );
END;
$$;

-- Generic API claim/complete for routes that use Prisma transactions (no dedicated DB business function).
CREATE OR REPLACE FUNCTION api."idempotency_claim"(
  p_organization_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, api
AS $$
BEGIN
  RETURN public."inventory_idempotency_claim"(
    p_organization_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id
  );
END;
$$;

-- Returns boolean so Prisma $queryRaw can deserialize it (void is not selectable).
CREATE FUNCTION api."idempotency_complete"(
  p_organization_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_response_type text,
  p_response_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, api
AS $$
BEGIN
  PERFORM public."inventory_idempotency_complete"(
    p_organization_id, p_operation, p_idempotency_key, p_response_type, p_response_id
  );
  RETURN true;
END;
$$;

-- Allow idempotency operations for direct-Prisma catalog/warehouse creates.
ALTER TABLE public."IdempotencyRecord"
  DROP CONSTRAINT IF EXISTS "IdempotencyRecord_operation_check";

ALTER TABLE public."IdempotencyRecord"
  ADD CONSTRAINT "IdempotencyRecord_operation_check" CHECK ((operation = ANY (ARRAY[
    'post_movement'::text,
    'post_production'::text,
    'reverse_movement'::text,
    'reverse_transfer_group'::text,
    'create_reservation'::text,
    'consume_reservation'::text,
    'release_reservation'::text,
    'expire_reservations'::text,
    'adjustment.create'::text,
    'adjustment.submit'::text,
    'adjustment.approve'::text,
    'adjustment.reject'::text,
    'adjustment.post'::text,
    'count.create'::text,
    'count.add_line'::text,
    'count.record'::text,
    'count.submit'::text,
    'count.approve'::text,
    'count.post'::text,
    'discrepancy.create'::text,
    'discrepancy.decide'::text,
    'discrepancy.cancel'::text,
    'discrepancy.resolve'::text,
    'create_supplier'::text,
    'update_supplier'::text,
    'create_purchase_order'::text,
    'add_purchase_order_line'::text,
    'submit_purchase_order'::text,
    'approve_purchase_order'::text,
    'reject_purchase_order'::text,
    'cancel_purchase_order'::text,
    'create_goods_receipt'::text,
    'record_goods_receipt_line'::text,
    'submit_goods_receipt'::text,
    'post_goods_receipt'::text,
    'reverse_goods_receipt'::text,
    'create_customer'::text,
    'update_customer'::text,
    'create_sales_order'::text,
    'submit_sales_order'::text,
    'approve_sales_order'::text,
    'reject_sales_order'::text,
    'cancel_sales_order'::text,
    'create_sales_shipment'::text,
    'record_shipment_line'::text,
    'submit_sales_shipment'::text,
    'post_sales_shipment'::text,
    'reverse_sales_shipment'::text,
    'create_customer_return'::text,
    'record_customer_return_line'::text,
    'submit_customer_return'::text,
    'post_customer_return'::text,
    'reverse_customer_return'::text,
    'create_supplier_return'::text,
    'record_supplier_return_line'::text,
    'submit_supplier_return'::text,
    'post_supplier_return'::text,
    'reverse_supplier_return'::text,
    'create_bill_of_material'::text,
    'add_bill_of_material_line'::text,
    'activate_bill_of_material'::text,
    'archive_bill_of_material'::text,
    'create_production_order'::text,
    'record_production_component'::text,
    'post_production_order'::text,
    'reverse_production_order'::text,
    'create_unit'::text,
    'create_category'::text,
    'create_product'::text,
    'create_warehouse'::text,
    'create_location'::text
  ])));

REVOKE ALL ON FUNCTION api."idempotency_claim"(uuid, text, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION api."idempotency_complete"(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api."idempotency_claim"(uuid, text, text, text, uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION api."idempotency_complete"(uuid, text, text, text, text) TO stockflow_runtime;
