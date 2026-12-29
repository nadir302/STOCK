-- Phase 3: Supplier invoice intelligence (additive, local/test only).
-- New tables, FKs, indexes, permissions, runtime grants, idempotency operations.
-- No historical migration modified.

DO $$ BEGIN
  CREATE TYPE public."InvoiceStatus" AS ENUM ('DRAFT', 'EXTRACTION_PENDING', 'NEEDS_REVIEW', 'VALIDATED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public."InvoiceExtractionStatus" AS ENUM ('NOT_STARTED', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public."InvoiceFindingSeverity" AS ENUM ('INFO', 'WARNING', 'BLOCKER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public."SupplierInvoice" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "supplierId" UUID,
  "supplierNameRaw" TEXT,
  "supplierNameNormalized" TEXT,
  "invoiceNumber" TEXT,
  "normalizedInvoiceNumber" TEXT,
  "invoiceDate" DATE,
  "dueDate" DATE,
  "currencyCode" CHAR(3),
  "poReference" TEXT,
  "subtotal" NUMERIC(18,6),
  "taxTotal" NUMERIC(18,6),
  "total" NUMERIC(18,6),
  "status" public."InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  "extractionStatus" public."InvoiceExtractionStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "matchingStatus" TEXT NOT NULL DEFAULT 'NOT_RUN',
  "fileStorageKey" TEXT NOT NULL,
  "originalFilename" TEXT NOT NULL,
  "fileSha256" CHAR(64) NOT NULL,
  "mimeType" TEXT NOT NULL,
  "fileSizeBytes" BIGINT NOT NULL,
  "pageCount" INTEGER,
  "uploadedByUserId" UUID NOT NULL,
  "validatedByUserId" UUID,
  "validatedAt" TIMESTAMPTZ(6),
  "rejectedByUserId" UUID,
  "rejectedAt" TIMESTAMPTZ(6),
  "rejectionReason" TEXT,
  "purchaseOrderId" UUID,
  "overrideReason" TEXT,
  "correctionHistory" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "SupplierInvoice_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."SupplierInvoice"
  ADD CONSTRAINT "SupplierInvoice_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoice_supplier_fkey"
    FOREIGN KEY ("organizationId", "supplierId") REFERENCES public."Supplier"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoice_purchaseOrder_fkey"
    FOREIGN KEY ("organizationId", "purchaseOrderId") REFERENCES public."PurchaseOrder"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoice_uploadedByUser_fkey"
    FOREIGN KEY ("organizationId", "uploadedByUserId") REFERENCES public."AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoice_validatedByUser_fkey"
    FOREIGN KEY ("organizationId", "validatedByUserId") REFERENCES public."AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoice_rejectedByUser_fkey"
    FOREIGN KEY ("organizationId", "rejectedByUserId") REFERENCES public."AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoice_organizationId_id_key" UNIQUE ("organizationId", "id"),
  ADD CONSTRAINT "SupplierInvoice_amounts_non_negative_check" CHECK (
    ("subtotal" IS NULL OR "subtotal" >= 0)
    AND ("taxTotal" IS NULL OR "taxTotal" >= 0)
    AND ("total" IS NULL OR "total" >= 0)
  ),
  ADD CONSTRAINT "SupplierInvoice_file_size_check" CHECK ("fileSizeBytes" > 0 AND "fileSizeBytes" <= 10485760),
  ADD CONSTRAINT "SupplierInvoice_file_sha256_check" CHECK ("fileSha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "SupplierInvoice_currency_check" CHECK ("currencyCode" IS NULL OR "currencyCode" ~ '^[A-Z]{3}$');

CREATE INDEX IF NOT EXISTS "SupplierInvoice_organizationId_status_idx" ON public."SupplierInvoice" ("organizationId", "status");
CREATE INDEX IF NOT EXISTS "SupplierInvoice_org_supplier_number_idx" ON public."SupplierInvoice" ("organizationId", "supplierId", "normalizedInvoiceNumber");
CREATE INDEX IF NOT EXISTS "SupplierInvoice_org_sha_idx" ON public."SupplierInvoice" ("organizationId", "fileSha256");
CREATE INDEX IF NOT EXISTS "SupplierInvoice_organizationId_invoiceDate_idx" ON public."SupplierInvoice" ("organizationId", "invoiceDate");
CREATE INDEX IF NOT EXISTS "SupplierInvoice_organizationId_purchaseOrderId_idx" ON public."SupplierInvoice" ("organizationId", "purchaseOrderId");

CREATE TABLE IF NOT EXISTS public."SupplierInvoiceLine" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "lineNo" INTEGER NOT NULL,
  "productId" UUID,
  "extractedProductReference" TEXT,
  "description" TEXT NOT NULL DEFAULT '',
  "quantity" NUMERIC(18,6) NOT NULL,
  "unitText" TEXT,
  "baseUnitId" UUID,
  "unitPrice" NUMERIC(18,6) NOT NULL,
  "discountAmount" NUMERIC(18,6) NOT NULL DEFAULT 0,
  "taxRate" NUMERIC(9,4),
  "taxAmount" NUMERIC(18,6),
  "lineTotal" NUMERIC(18,6) NOT NULL,
  "matchStatus" TEXT,
  "matchNotes" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "SupplierInvoiceLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SupplierInvoiceLine_amounts_check" CHECK (
    "quantity" > 0 AND "unitPrice" >= 0 AND "discountAmount" >= 0 AND "lineTotal" >= 0
    AND ("taxAmount" IS NULL OR "taxAmount" >= 0)
    AND ("taxRate" IS NULL OR "taxRate" >= 0)
  )
);

ALTER TABLE public."SupplierInvoiceLine"
  ADD CONSTRAINT "SupplierInvoiceLine_invoice_fkey"
    FOREIGN KEY ("organizationId", "invoiceId") REFERENCES public."SupplierInvoice"("organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoiceLine_product_fkey"
    FOREIGN KEY ("organizationId", "productId") REFERENCES public."Product"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoiceLine_baseUnit_fkey"
    FOREIGN KEY ("organizationId", "baseUnitId") REFERENCES public."UnitOfMeasure"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "SupplierInvoiceLine_organizationId_id_key" UNIQUE ("organizationId", "id"),
  ADD CONSTRAINT "SupplierInvoiceLine_org_invoice_line_key" UNIQUE ("organizationId", "invoiceId", "lineNo");

CREATE INDEX IF NOT EXISTS "SupplierInvoiceLine_org_invoice_idx" ON public."SupplierInvoiceLine" ("organizationId", "invoiceId");
CREATE INDEX IF NOT EXISTS "SupplierInvoiceLine_organizationId_productId_idx" ON public."SupplierInvoiceLine" ("organizationId", "productId");

CREATE TABLE IF NOT EXISTS public."InvoiceExtraction" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "attemptNo" INTEGER NOT NULL,
  "status" public."InvoiceExtractionStatus" NOT NULL,
  "extractorVersion" TEXT NOT NULL,
  "ocrEngine" TEXT,
  "ollamaModel" TEXT,
  "extractedData" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "fieldEvidence" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "warnings" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "rawText" TEXT,
  "errorCode" TEXT,
  "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "completedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "InvoiceExtraction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InvoiceExtraction_invoice_fkey"
    FOREIGN KEY ("organizationId", "invoiceId") REFERENCES public."SupplierInvoice"("organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "InvoiceExtraction_organizationId_id_key" UNIQUE ("organizationId", "id"),
  CONSTRAINT "InvoiceExtraction_org_invoice_attempt_key" UNIQUE ("organizationId", "invoiceId", "attemptNo")
);

CREATE INDEX IF NOT EXISTS "InvoiceExtraction_org_invoice_created_idx" ON public."InvoiceExtraction" ("organizationId", "invoiceId", "createdAt");

CREATE TABLE IF NOT EXISTS public."InvoiceMatchRun" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "purchaseOrderId" UUID,
  "rulesVersion" TEXT NOT NULL,
  "createdByUserId" UUID,
  "summary" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "InvoiceMatchRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InvoiceMatchRun_invoice_fkey"
    FOREIGN KEY ("organizationId", "invoiceId") REFERENCES public."SupplierInvoice"("organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "InvoiceMatchRun_purchaseOrder_fkey"
    FOREIGN KEY ("organizationId", "purchaseOrderId") REFERENCES public."PurchaseOrder"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "InvoiceMatchRun_createdByUser_fkey"
    FOREIGN KEY ("organizationId", "createdByUserId") REFERENCES public."AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "InvoiceMatchRun_organizationId_id_key" UNIQUE ("organizationId", "id")
);

CREATE INDEX IF NOT EXISTS "InvoiceMatchRun_org_invoice_created_idx" ON public."InvoiceMatchRun" ("organizationId", "invoiceId", "createdAt");
CREATE INDEX IF NOT EXISTS "InvoiceMatchRun_organizationId_purchaseOrderId_idx" ON public."InvoiceMatchRun" ("organizationId", "purchaseOrderId");

CREATE TABLE IF NOT EXISTS public."InvoiceMatchFinding" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "matchRunId" UUID NOT NULL,
  "severity" public."InvoiceFindingSeverity" NOT NULL,
  "code" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "field" TEXT,
  "expectedValue" TEXT,
  "observedValue" TEXT,
  "tolerance" TEXT,
  "evidence" JSONB,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "InvoiceMatchFinding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InvoiceMatchFinding_invoice_fkey"
    FOREIGN KEY ("organizationId", "invoiceId") REFERENCES public."SupplierInvoice"("organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "InvoiceMatchFinding_matchRun_fkey"
    FOREIGN KEY ("organizationId", "matchRunId") REFERENCES public."InvoiceMatchRun"("organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "InvoiceMatchFinding_organizationId_id_key" UNIQUE ("organizationId", "id")
);

CREATE INDEX IF NOT EXISTS "InvoiceMatchFinding_org_invoice_severity_idx" ON public."InvoiceMatchFinding" ("organizationId", "invoiceId", "severity");
CREATE INDEX IF NOT EXISTS "InvoiceMatchFinding_organizationId_code_idx" ON public."InvoiceMatchFinding" ("organizationId", "code");
CREATE INDEX IF NOT EXISTS "InvoiceMatchFinding_organizationId_matchRunId_idx" ON public."InvoiceMatchFinding" ("organizationId", "matchRunId");

-- Permissions (invoices.read / invoices.manage / invoices.validate), granted to ORG_ADMIN.
INSERT INTO public."Permission" ("code", "module", "description") VALUES
  ('invoices.read', 'invoices', 'View and download tenant-scoped supplier invoices and extraction evidence'),
  ('invoices.manage', 'invoices', 'Upload supplier invoices, correct extracted fields, retry extraction and re-run matching'),
  ('invoices.validate', 'invoices', 'Validate or reject supplier invoices after human review')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO public."RolePermission" ("organizationId", "roleId", "permissionCode")
SELECT r."organizationId", r."id", p."code"
FROM public."Role" r
CROSS JOIN (VALUES ('invoices.read'), ('invoices.manage'), ('invoices.validate')) AS p("code")
WHERE r."code" = 'ORG_ADMIN' AND r."isSystemRole" = true
ON CONFLICT ("organizationId", "roleId", "permissionCode") DO NOTHING;

-- Idempotency operations for invoice workflows.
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
  'delivery_shipment.create'::text,'delivery_shipment.dispatch'::text,'delivery_shipment.report_exception'::text,'delivery_shipment.resolve_exception'::text,'delivery_shipment.confirm_delivery'::text,'delivery_shipment.cancel'::text,
  'invoice.upload'::text,'invoice.extract'::text,'invoice.update'::text,'invoice.match'::text,'invoice.validate'::text,'invoice.reject'::text
])));

-- Runtime role: SELECT on all invoice tables; DML only on new invoice tables (never core ERP tables).
GRANT USAGE ON TYPE public."InvoiceStatus", public."InvoiceExtractionStatus", public."InvoiceFindingSeverity" TO stockflow_runtime;
GRANT SELECT ON TABLE
  public."SupplierInvoice",
  public."SupplierInvoiceLine",
  public."InvoiceExtraction",
  public."InvoiceMatchRun",
  public."InvoiceMatchFinding"
TO stockflow_runtime;

GRANT INSERT, UPDATE ON TABLE public."SupplierInvoice" TO stockflow_runtime;
GRANT INSERT, UPDATE, DELETE ON TABLE
  public."SupplierInvoiceLine",
  public."InvoiceExtraction",
  public."InvoiceMatchRun",
  public."InvoiceMatchFinding"
TO stockflow_runtime;
