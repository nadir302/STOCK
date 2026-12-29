-- Invoice RAG V1 (additive, local/test-only). Stores validated-invoice chunks + embeddings.
-- Embeddings are stored as JSONB float arrays (pgvector not required). Tenant isolation enforced by org columns + app queries.

CREATE TABLE IF NOT EXISTS "InvoiceRagDocument" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "sourceHash" CHAR(64) NOT NULL,
  "sourceVersion" TEXT NOT NULL,
  "embeddingModel" TEXT NOT NULL,
  "embeddingDims" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'INDEXED',
  "chunkCount" INTEGER NOT NULL DEFAULT 0,
  "lastIndexedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvoiceRagDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "InvoiceRagChunk" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "chunkIndex" INTEGER NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceField" TEXT,
  "pageNumber" INTEGER,
  "content" TEXT NOT NULL,
  "contentHash" CHAR(64) NOT NULL,
  "embeddingModel" TEXT NOT NULL,
  "embeddingDims" INTEGER NOT NULL,
  "embedding" JSONB NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvoiceRagChunk_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRagDocument_organizationId_id_key" ON "InvoiceRagDocument"("organizationId", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRagDocument_organizationId_invoiceId_key" ON "InvoiceRagDocument"("organizationId", "invoiceId");
CREATE INDEX IF NOT EXISTS "InvoiceRagDocument_organizationId_status_idx" ON "InvoiceRagDocument"("organizationId", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRagChunk_organizationId_id_key" ON "InvoiceRagChunk"("organizationId", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRagChunk_organizationId_documentId_chunkIndex_key" ON "InvoiceRagChunk"("organizationId", "documentId", "chunkIndex");
CREATE INDEX IF NOT EXISTS "InvoiceRagChunk_organizationId_invoiceId_idx" ON "InvoiceRagChunk"("organizationId", "invoiceId");
CREATE INDEX IF NOT EXISTS "InvoiceRagChunk_organizationId_documentId_idx" ON "InvoiceRagChunk"("organizationId", "documentId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceRagDocument_organizationId_invoiceId_fkey') THEN
    ALTER TABLE "InvoiceRagDocument"
      ADD CONSTRAINT "InvoiceRagDocument_organizationId_invoiceId_fkey"
      FOREIGN KEY ("organizationId", "invoiceId") REFERENCES "SupplierInvoice"("organizationId", "id")
      ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceRagChunk_documentId_fkey') THEN
    ALTER TABLE "InvoiceRagChunk"
      ADD CONSTRAINT "InvoiceRagChunk_documentId_fkey"
      FOREIGN KEY ("documentId") REFERENCES "InvoiceRagDocument"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceRagChunk_organizationId_invoiceId_fkey') THEN
    ALTER TABLE "InvoiceRagChunk"
      ADD CONSTRAINT "InvoiceRagChunk_organizationId_invoiceId_fkey"
      FOREIGN KEY ("organizationId", "invoiceId") REFERENCES "SupplierInvoice"("organizationId", "id")
      ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockflow_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."InvoiceRagDocument" TO stockflow_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."InvoiceRagChunk" TO stockflow_runtime;
  END IF;
END $$;
