-- DEF-32: GRN reversal rejection
-- Additive only. No DB-0..DB-6 or earlier migrations modified.
-- When a goods receipt is reversed, the returned quantity must not exceed
-- the original received quantity. Constraint maps to 409 Conflict.
-- Preflight CHECK validates legacy data before inserts/updates.

-- Add missing columns to GoodsReceipt if not already present
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'GoodsReceipt' AND column_name = 'returnedQuantity') THEN
    ALTER TABLE public."GoodsReceipt" ADD COLUMN "returnedQuantity" numeric(18,6) NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'GoodsReceipt' AND column_name = 'receivedQuantity') THEN
    ALTER TABLE public."GoodsReceipt" ADD COLUMN "receivedQuantity" numeric(18,6) NOT NULL DEFAULT 0;
  END IF;
END
$$;

-- Named CHECK constraint on GoodsReceipt: returnedQuantity <= receivedQuantity when status = REVERSED
-- Maps to 409 Conflict if violated; optional preflight abort available.
ALTER TABLE public."GoodsReceipt"
  ADD CONSTRAINT "grn_reversal_exceeded_check"
  CHECK ((status <> 'REVERSED') OR (COALESCE("returnedQuantity", (0)::numeric) <= COALESCE("receivedQuantity", (0)::numeric)));

-- Index for reversal lookups
CREATE INDEX IF NOT EXISTS "idx_goods_receipt_status_reversed" ON public."GoodsReceipt" ("status") WHERE status = 'REVERSED';

-- Grant access
GRANT EXECUTE ON FUNCTION public."validate_grn_reversal"() TO stockflow_runtime;