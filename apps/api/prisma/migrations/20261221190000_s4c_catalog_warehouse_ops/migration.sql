-- S4C: extend IdempotencyRecord operation allow-list for catalog/warehouse updates/archives/zones.
-- Additive migration. No historical migration modified.

DO $$
BEGIN
  -- Preflight: fail fast if unexpected rows already violate the intended invariant.
  IF EXISTS (
    SELECT 1
    FROM public."IdempotencyRecord" r
    WHERE r."operation" IS NULL OR length(trim(r."operation")) = 0
  ) THEN
    RAISE EXCEPTION 'Preflight failed: IdempotencyRecord contains blank operation values';
  END IF;
END $$;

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
    'create_location'::text,
    'update_unit'::text,
    'update_category'::text,
    'update_product'::text,
    'archive_product'::text,
    'update_warehouse'::text,
    'archive_warehouse'::text,
    'create_zone'::text,
    'update_zone'::text,
    'update_location'::text,
    'archive_location'::text
  ])));

-- No new functions created by this migration.
