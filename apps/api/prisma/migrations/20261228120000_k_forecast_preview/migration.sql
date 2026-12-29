-- Additive forecast preview tables (PREVIEW/UNAPPROVED local testing only)
CREATE TABLE IF NOT EXISTS "ForecastRun" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "warehouseId" UUID NOT NULL,
  "horizonDays" INTEGER NOT NULL,
  "method" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "isSynthetic" BOOLEAN NOT NULL DEFAULT false,
  "demandDefinition" TEXT NOT NULL,
  "params" JSONB,
  "generatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "ForecastRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ForecastPoint" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "forecastRunId" UUID NOT NULL,
  "forecastDate" DATE NOT NULL,
  "predictedQty" DECIMAL(18,6) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "ForecastPoint_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ForecastRun_organizationId_productId_warehouseId_generatedAt_idx"
  ON "ForecastRun" ("organizationId", "productId", "warehouseId", "generatedAt");
CREATE INDEX IF NOT EXISTS "ForecastRun_organizationId_generatedAt_idx"
  ON "ForecastRun" ("organizationId", "generatedAt");
CREATE INDEX IF NOT EXISTS "ForecastPoint_forecastRunId_forecastDate_idx"
  ON "ForecastPoint" ("forecastRunId", "forecastDate");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ForecastPoint_forecastRunId_fkey') THEN
    ALTER TABLE "ForecastPoint"
      ADD CONSTRAINT "ForecastPoint_forecastRunId_fkey"
      FOREIGN KEY ("forecastRunId") REFERENCES "ForecastRun"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
END $$;
