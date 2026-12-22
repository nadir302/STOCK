-- J1: add_sales_order_line (additive). Derives from add_purchase_order_line (DRAFT-only, tenant-scoped,
-- in-DB permission/idempotency/audit, SECURITY DEFINER). No historical migration edits.

-- Preflight: abort on legacy rows that would violate the tightened idempotency allow-list.
DO $preflight$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(DISTINCT operation, ', ' ORDER BY operation) INTO v_bad
  FROM public."IdempotencyRecord"
  WHERE operation NOT IN (
    'post_movement','post_production','reverse_movement','reverse_transfer_group',
    'create_reservation','consume_reservation','release_reservation','expire_reservations',
    'adjustment.create','adjustment.submit','adjustment.approve','adjustment.reject','adjustment.post',
    'count.create','count.add_line','count.record','count.submit','count.approve','count.post',
    'discrepancy.create','discrepancy.decide','discrepancy.cancel','discrepancy.resolve',
    'create_supplier','update_supplier','create_purchase_order','add_purchase_order_line',
    'submit_purchase_order','approve_purchase_order','reject_purchase_order','cancel_purchase_order',
    'create_goods_receipt','record_goods_receipt_line','submit_goods_receipt','post_goods_receipt','reverse_goods_receipt',
    'create_customer','update_customer','create_sales_order','add_sales_order_line','submit_sales_order','approve_sales_order','reject_sales_order','cancel_sales_order',
    'create_sales_shipment','record_shipment_line','submit_sales_shipment','post_sales_shipment','reverse_sales_shipment',
    'create_customer_return','record_customer_return_line','submit_customer_return','post_customer_return','reverse_customer_return',
    'create_supplier_return','record_supplier_return_line','submit_supplier_return','post_supplier_return','reverse_supplier_return',
    'create_bill_of_material','add_bill_of_material_line','activate_bill_of_material','archive_bill_of_material',
    'create_production_order','record_production_component','post_production_order','reverse_production_order',
    'create_unit','create_category','create_product','create_warehouse','create_location',
    'update_unit','update_category','update_product','archive_product','update_warehouse','archive_warehouse','create_zone','update_zone','update_location','archive_location',
    'create_transfer_order','add_transfer_order_line','approve_transfer_order','dispatch_transfer_order','receive_transfer_order','cancel_transfer_order',
    'admin.invite_user','admin.revoke_invitation','admin.accept_invitation','admin.deactivate_user','admin.reactivate_user',
    'admin.create_role','admin.update_role','admin.delete_role','admin.grant_permission','admin.revoke_permission','admin.assign_role','admin.remove_role',
    'return_disposition.create','return_disposition.approve',
    'quality_inspection.create','quality_inspection.record_item','quality_inspection.approve',
    'vehicle.create','vehicle.update','driver.create','driver.update',
    'delivery_shipment.create','delivery_shipment.dispatch','delivery_shipment.report_exception','delivery_shipment.resolve_exception','delivery_shipment.confirm_delivery','delivery_shipment.cancel'
  );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preflight: IdempotencyRecord contains unsupported operation(s): %', v_bad
      USING ERRCODE = '23514', CONSTRAINT = 'idempotency_operation_legacy_violation';
  END IF;
END
$preflight$;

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
  'create_customer'::text,'update_customer'::text,'create_sales_order'::text,'add_sales_order_line'::text,'submit_sales_order'::text,'approve_sales_order'::text,'reject_sales_order'::text,'cancel_sales_order'::text,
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

CREATE OR REPLACE FUNCTION public."add_sales_order_line"(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_operation text,
  p_idempotency_key text,
  p_payload_hash text,
  p_sales_order_id uuid,
  p_line_no int,
  p_product_id uuid,
  p_ordered_quantity numeric,
  p_over_shipment_tolerance numeric,
  p_source_warehouse_id uuid,
  p_source_storage_location_id uuid,
  p_unit_price numeric DEFAULT NULL,
  p_currency_code text DEFAULT NULL,
  p_requested_date date DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_claim jsonb;
  v_so public."SalesOrder"%ROWTYPE;
  v_product public."Product"%ROWTYPE;
  v_id uuid;
BEGIN
  PERFORM public."inventory_assert_permission"(p_org_id, p_actor_user_id, 'sales.create_order');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;

  PERFORM public."sales_lock_so"(p_org_id, p_sales_order_id);
  SELECT * INTO v_so FROM public."SalesOrder" so WHERE so."organizationId"=p_org_id AND so."id"=p_sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found' USING ERRCODE='23514', CONSTRAINT='sales_order_not_found'; END IF;
  IF v_so."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Sales order lines can only be added in DRAFT' USING ERRCODE='23514', CONSTRAINT='sales_order_status_invalid'; END IF;

  SELECT * INTO v_product FROM public."Product" p WHERE p."organizationId"=p_org_id AND p."id"=p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found' USING ERRCODE='23514', CONSTRAINT='product_not_found'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."StorageLocation" sl
    WHERE sl."organizationId"=p_org_id
      AND sl."warehouseId"=p_source_warehouse_id
      AND sl."id"=p_source_storage_location_id
  ) THEN
    RAISE EXCEPTION 'Source location not found' USING ERRCODE='23514', CONSTRAINT='storage_location_not_found';
  END IF;

  INSERT INTO public."SalesOrderLine"(
    "organizationId","salesOrderId","lineNo","productId","baseUnitId","orderedQuantity","shippedQuantity",
    "overShipmentTolerance","unitPrice","currencyCode","requestedDate","sourceWarehouseId","sourceStorageLocationId","note"
  ) VALUES (
    p_org_id, p_sales_order_id, p_line_no, p_product_id, v_product."baseUnitId", p_ordered_quantity, 0,
    COALESCE(p_over_shipment_tolerance, 0), p_unit_price, p_currency_code, p_requested_date,
    p_source_warehouse_id, p_source_storage_location_id, p_note
  )
  RETURNING "id" INTO v_id;

  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'sales.order.line_added', 'SalesOrderLine', v_id::text,
    jsonb_build_object('operation', p_operation, 'salesOrderId', p_sales_order_id, 'salesOrderLineId', v_id, 'productId', p_product_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'SalesOrderLine', v_id::text);
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public."add_sales_order_line"(uuid, uuid, text, text, text, uuid, int, uuid, numeric, numeric, uuid, uuid, numeric, text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."add_sales_order_line"(uuid, uuid, text, text, text, uuid, int, uuid, numeric, numeric, uuid, uuid, numeric, text, date, text) TO stockflow_runtime;
