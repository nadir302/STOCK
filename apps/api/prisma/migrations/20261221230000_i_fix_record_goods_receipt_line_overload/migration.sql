-- Fix Slice I overload ambiguity: drop legacy 12-arg record_goods_receipt_line.
-- The 13-arg version (with default p_unit_cost) remains and satisfies 12-arg calls.
DROP FUNCTION IF EXISTS public."record_goods_receipt_line"(
  uuid, uuid, text, text, text, uuid, uuid, int, numeric, public."MovementState", uuid, text
);
