-- CreateEnum
CREATE TYPE "ProductType" AS ENUM ('RAW_MATERIAL', 'SEMI_FINISHED', 'FINISHED_GOOD', 'PACKAGING', 'SPARE_PART', 'CONSUMABLE');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "WarehouseStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "StorageLocationStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "LocationType" AS ENUM ('STORAGE', 'RECEIVING', 'STAGING', 'DISPATCH');

-- CreateTable
CREATE TABLE "UnitOfMeasure" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnitOfMeasure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCategory" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "parentCategoryId" UUID,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "sku" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "productType" "ProductType" NOT NULL,
    "categoryId" UUID,
    "baseUnitId" UUID NOT NULL,
    "trackLots" BOOLEAN NOT NULL DEFAULT false,
    "trackSerials" BOOLEAN NOT NULL DEFAULT false,
    "minStockLevel" DECIMAL(18,6),
    "maxStockLevel" DECIMAL(18,6),
    "specifications" JSONB,
    "status" "ProductStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "status" "WarehouseStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WarehouseZone" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WarehouseZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorageLocation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "warehouseZoneId" UUID NOT NULL,
    "parentLocationId" UUID,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "locationType" "LocationType" NOT NULL,
    "status" "StorageLocationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorageLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductLot" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "lotNumber" VARCHAR(100) NOT NULL,
    "supplierLotNumber" VARCHAR(100),
    "manufacturedAt" DATE,
    "expiresAt" DATE,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductSerial" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "lotId" UUID,
    "serialNumber" VARCHAR(100) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductSerial_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UnitOfMeasure_organizationId_name_idx" ON "UnitOfMeasure"("organizationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "UnitOfMeasure_organizationId_id_key" ON "UnitOfMeasure"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "UnitOfMeasure_organizationId_code_key" ON "UnitOfMeasure"("organizationId", "code");

-- CreateIndex
CREATE INDEX "ProductCategory_organizationId_parentCategoryId_idx" ON "ProductCategory"("organizationId", "parentCategoryId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCategory_organizationId_id_key" ON "ProductCategory"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCategory_organizationId_code_key" ON "ProductCategory"("organizationId", "code");

-- CreateIndex
CREATE INDEX "Product_organizationId_categoryId_idx" ON "Product"("organizationId", "categoryId");

-- CreateIndex
CREATE INDEX "Product_organizationId_productType_idx" ON "Product"("organizationId", "productType");

-- CreateIndex
CREATE INDEX "Product_organizationId_status_idx" ON "Product"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Product_organizationId_id_key" ON "Product"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Product_organizationId_sku_key" ON "Product"("organizationId", "sku");

-- CreateIndex
CREATE INDEX "Warehouse_organizationId_siteId_idx" ON "Warehouse"("organizationId", "siteId");

-- CreateIndex
CREATE INDEX "Warehouse_organizationId_status_idx" ON "Warehouse"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_organizationId_id_key" ON "Warehouse"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_organizationId_code_key" ON "Warehouse"("organizationId", "code");

-- CreateIndex
CREATE INDEX "WarehouseZone_organizationId_warehouseId_idx" ON "WarehouseZone"("organizationId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "WarehouseZone_organizationId_id_key" ON "WarehouseZone"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WarehouseZone_organizationId_warehouseId_id_key" ON "WarehouseZone"("organizationId", "warehouseId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WarehouseZone_organizationId_warehouseId_code_key" ON "WarehouseZone"("organizationId", "warehouseId", "code");

-- CreateIndex
CREATE INDEX "StorageLocation_organizationId_warehouseId_warehouseZoneId__idx" ON "StorageLocation"("organizationId", "warehouseId", "warehouseZoneId", "parentLocationId");

-- CreateIndex
CREATE UNIQUE INDEX "StorageLocation_organizationId_id_key" ON "StorageLocation"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "StorageLocation_organizationId_warehouseId_code_key" ON "StorageLocation"("organizationId", "warehouseId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "StorageLocation_organizationId_warehouseId_warehouseZoneId__key" ON "StorageLocation"("organizationId", "warehouseId", "warehouseZoneId", "id");

-- CreateIndex
CREATE INDEX "ProductLot_organizationId_productId_expiresAt_idx" ON "ProductLot"("organizationId", "productId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProductLot_organizationId_id_key" ON "ProductLot"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductLot_organizationId_productId_id_key" ON "ProductLot"("organizationId", "productId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductLot_organizationId_productId_lotNumber_key" ON "ProductLot"("organizationId", "productId", "lotNumber");

-- CreateIndex
CREATE INDEX "ProductSerial_organizationId_productId_lotId_idx" ON "ProductSerial"("organizationId", "productId", "lotId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductSerial_organizationId_id_key" ON "ProductSerial"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductSerial_organizationId_productId_serialNumber_key" ON "ProductSerial"("organizationId", "productId", "serialNumber");

-- AddForeignKey
ALTER TABLE "UnitOfMeasure" ADD CONSTRAINT "UnitOfMeasure_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductCategory" ADD CONSTRAINT "ProductCategory_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductCategory" ADD CONSTRAINT "ProductCategory_organizationId_parentCategoryId_fkey" FOREIGN KEY ("organizationId", "parentCategoryId") REFERENCES "ProductCategory"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_organizationId_categoryId_fkey" FOREIGN KEY ("organizationId", "categoryId") REFERENCES "ProductCategory"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_organizationId_baseUnitId_fkey" FOREIGN KEY ("organizationId", "baseUnitId") REFERENCES "UnitOfMeasure"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_organizationId_siteId_fkey" FOREIGN KEY ("organizationId", "siteId") REFERENCES "Site"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "WarehouseZone" ADD CONSTRAINT "WarehouseZone_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "WarehouseZone" ADD CONSTRAINT "WarehouseZone_organizationId_warehouseId_fkey" FOREIGN KEY ("organizationId", "warehouseId") REFERENCES "Warehouse"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "StorageLocation" ADD CONSTRAINT "StorageLocation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "StorageLocation" ADD CONSTRAINT "StorageLocation_organizationId_warehouseId_fkey" FOREIGN KEY ("organizationId", "warehouseId") REFERENCES "Warehouse"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "StorageLocation" ADD CONSTRAINT "StorageLocation_zone_fkey" FOREIGN KEY ("organizationId", "warehouseId", "warehouseZoneId") REFERENCES "WarehouseZone"("organizationId", "warehouseId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "StorageLocation" ADD CONSTRAINT "StorageLocation_parent_fkey" FOREIGN KEY ("organizationId", "warehouseId", "warehouseZoneId", "parentLocationId") REFERENCES "StorageLocation"("organizationId", "warehouseId", "warehouseZoneId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductLot" ADD CONSTRAINT "ProductLot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductLot" ADD CONSTRAINT "ProductLot_organizationId_productId_fkey" FOREIGN KEY ("organizationId", "productId") REFERENCES "Product"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_organizationId_productId_fkey" FOREIGN KEY ("organizationId", "productId") REFERENCES "Product"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_organizationId_productId_lotId_fkey" FOREIGN KEY ("organizationId", "productId", "lotId") REFERENCES "ProductLot"("organizationId", "productId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ============================================================================
-- DB-2 custom SQL (reviewed; not generated by Prisma)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Functions
-- Every function below is SECURITY INVOKER (the PostgreSQL default): trigger
-- and helper SQL runs with the privileges of the role executing the statement,
-- not the function owner. Runtime therefore needs SELECT on every table read by
-- these helpers and EXECUTE on helper functions the trigger calls directly.
-- ----------------------------------------------------------------------------

-- Product stock evidence helper. DB-2 only creates ProductLot and ProductSerial,
-- so existence of either row is the current evidence that stock has touched a
-- product. Future inventory tables must be added to this helper in the same
-- migration that creates them. VOLATILE ensures a fresh READ COMMITTED
-- snapshot when called after the product advisory lock is acquired.
CREATE FUNCTION public."product_has_stock_evidence"(
  p_organization_id uuid,
  p_product_id uuid
)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public."ProductLot" l
      WHERE l."organizationId" = p_organization_id
        AND l."productId" = p_product_id
    )
    OR EXISTS (
      SELECT 1
      FROM public."ProductSerial" s
      WHERE s."organizationId" = p_organization_id
        AND s."productId" = p_product_id
    );
$$;

-- Serializes stock-evidence inserts (lots and serials) with Product identity
-- changes on the per-product advisory lock.
CREATE FUNCTION public."lock_product_for_stock_evidence"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'product:' || NEW."organizationId"::text || ':' || NEW."productId"::text,
      0
    )
  );
  RETURN NEW;
END;
$$;

-- Product.sku is immutable from creation. Product.baseUnitId, trackLots,
-- trackSerials, and productType become immutable once stock evidence exists.
-- Product.organizationId is immutable (tenant ownership never moves).
CREATE FUNCTION public."protect_product_stock_identity"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId" THEN
    RAISE EXCEPTION 'Product organizationId is immutable'
      USING ERRCODE = '55000', CONSTRAINT = 'product_tenant_immutable';
  END IF;

  IF NEW."sku" IS DISTINCT FROM OLD."sku" THEN
    RAISE EXCEPTION 'Product sku is immutable after creation'
      USING ERRCODE = '55000', CONSTRAINT = 'product_sku_immutable';
  END IF;

  IF NEW."baseUnitId" IS DISTINCT FROM OLD."baseUnitId"
     OR NEW."trackLots" IS DISTINCT FROM OLD."trackLots"
     OR NEW."trackSerials" IS DISTINCT FROM OLD."trackSerials"
     OR NEW."productType" IS DISTINCT FROM OLD."productType" THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        'product:' || OLD."organizationId"::text || ':' || OLD."id"::text,
        0
      )
    );

    IF public."product_has_stock_evidence"(OLD."organizationId", OLD."id") THEN
      RAISE EXCEPTION 'Product % cannot change baseUnitId, trackLots, trackSerials, or productType once stock evidence exists', OLD."id"
        USING ERRCODE = '23514', CONSTRAINT = 'product_stock_evidence_locked';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ProductCategory hierarchy cycle prevention, serialized per organization.
CREATE FUNCTION public."prevent_product_category_cycle"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_parent uuid;
  next_parent uuid;
  visited uuid[];
BEGIN
  IF NEW."parentCategoryId" IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'product_category:' || NEW."organizationId"::text,
      0
    )
  );

  visited := ARRAY[NEW."id"];
  current_parent := NEW."parentCategoryId";

  WHILE current_parent IS NOT NULL LOOP
    IF current_parent = ANY (visited) THEN
      RAISE EXCEPTION 'ProductCategory hierarchy cycle detected involving category %', current_parent
        USING ERRCODE = '23514', CONSTRAINT = 'product_category_hierarchy_no_cycle';
    END IF;
    visited := array_append(visited, current_parent);

    SELECT c."parentCategoryId"
      INTO next_parent
      FROM public."ProductCategory" c
     WHERE c."organizationId" = NEW."organizationId"
       AND c."id" = current_parent;

    IF NOT FOUND THEN
      -- A missing or cross-organization parent is rejected by the composite FK.
      EXIT;
    END IF;

    current_parent := next_parent;
  END LOOP;

  RETURN NEW;
END;
$$;

-- StorageLocation hierarchy cycle prevention. Parents must share the same
-- organization, warehouse, and zone (enforced by the composite FK); the
-- advisory lock is scoped to that same warehouse+zone context.
CREATE FUNCTION public."prevent_storage_location_cycle"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_parent uuid;
  next_parent uuid;
  visited uuid[];
BEGIN
  IF NEW."parentLocationId" IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'storage_location:' || NEW."organizationId"::text
        || ':' || NEW."warehouseId"::text
        || ':' || NEW."warehouseZoneId"::text,
      0
    )
  );

  visited := ARRAY[NEW."id"];
  current_parent := NEW."parentLocationId";

  WHILE current_parent IS NOT NULL LOOP
    IF current_parent = ANY (visited) THEN
      RAISE EXCEPTION 'StorageLocation hierarchy cycle detected involving location %', current_parent
        USING ERRCODE = '23514', CONSTRAINT = 'storage_location_hierarchy_no_cycle';
    END IF;
    visited := array_append(visited, current_parent);

    SELECT l."parentLocationId"
      INTO next_parent
      FROM public."StorageLocation" l
     WHERE l."organizationId" = NEW."organizationId"
       AND l."warehouseId" = NEW."warehouseId"
       AND l."warehouseZoneId" = NEW."warehouseZoneId"
       AND l."id" = current_parent;

    IF NOT FOUND THEN
      -- A missing or cross-organization/warehouse/zone parent is rejected by
      -- the composite FK after this trigger returns.
      EXIT;
    END IF;

    current_parent := next_parent;
  END LOOP;

  RETURN NEW;
END;
$$;

-- Warehouse provisioning creates a DEFAULT zone in the same transaction so the
-- required StorageLocation.warehouseZoneId always has a valid zone available.
-- AFTER INSERT trigger runs as the inserting role (SECURITY INVOKER), so runtime
-- needs INSERT on WarehouseZone.
CREATE FUNCTION public."create_default_warehouse_zone"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."WarehouseZone" ("organizationId", "warehouseId", "code", "name")
  VALUES (NEW."organizationId", NEW."id", 'DEFAULT', 'Default Zone');
  RETURN NULL;
END;
$$;

-- ----------------------------------------------------------------------------
-- CHECK constraints
-- ----------------------------------------------------------------------------

ALTER TABLE "UnitOfMeasure"
  ADD CONSTRAINT "UnitOfMeasure_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "UnitOfMeasure_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "ProductCategory"
  ADD CONSTRAINT "ProductCategory_no_self_parent_check"
    CHECK ("parentCategoryId" IS NULL OR "parentCategoryId" <> "id"),
  ADD CONSTRAINT "ProductCategory_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "ProductCategory_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "Product"
  ADD CONSTRAINT "Product_sku_canonical_check"
    CHECK ("sku" = upper(btrim("sku")) AND "sku" ~ '^[A-Z0-9][A-Z0-9._-]*$'),
  ADD CONSTRAINT "Product_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0),
  ADD CONSTRAINT "Product_stock_levels_non_negative_check"
    CHECK (
      ("minStockLevel" IS NULL OR "minStockLevel" >= 0)
      AND ("maxStockLevel" IS NULL OR "maxStockLevel" >= 0)
    ),
  ADD CONSTRAINT "Product_stock_level_bounds_check"
    CHECK (
      "minStockLevel" IS NULL
      OR "maxStockLevel" IS NULL
      OR "minStockLevel" <= "maxStockLevel"
    ),
  ADD CONSTRAINT "Product_specifications_valid_check"
    CHECK (
      "specifications" IS NULL
      OR (
        jsonb_typeof("specifications") = 'object'
        AND octet_length("specifications"::text) <= 4096
      )
    );

ALTER TABLE "Warehouse"
  ADD CONSTRAINT "Warehouse_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "Warehouse_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "WarehouseZone"
  ADD CONSTRAINT "WarehouseZone_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "WarehouseZone_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "StorageLocation"
  ADD CONSTRAINT "StorageLocation_no_self_parent_check"
    CHECK ("parentLocationId" IS NULL OR "parentLocationId" <> "id"),
  ADD CONSTRAINT "StorageLocation_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "StorageLocation_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "ProductLot"
  ADD CONSTRAINT "ProductLot_lot_number_trimmed_check"
    CHECK ("lotNumber" = btrim("lotNumber") AND char_length("lotNumber") > 0),
  ADD CONSTRAINT "ProductLot_supplier_lot_number_trimmed_check"
    CHECK (
      "supplierLotNumber" IS NULL
      OR ("supplierLotNumber" = btrim("supplierLotNumber") AND char_length("supplierLotNumber") > 0)
    ),
  ADD CONSTRAINT "ProductLot_date_order_check"
    CHECK (
      "manufacturedAt" IS NULL
      OR "expiresAt" IS NULL
      OR "manufacturedAt" <= "expiresAt"
    );

ALTER TABLE "ProductSerial"
  ADD CONSTRAINT "ProductSerial_serial_number_trimmed_check"
    CHECK ("serialNumber" = btrim("serialNumber") AND char_length("serialNumber") > 0);

-- ----------------------------------------------------------------------------
-- Triggers
-- ----------------------------------------------------------------------------

CREATE TRIGGER "Product_protect_stock_identity"
BEFORE UPDATE OF "organizationId", "sku", "baseUnitId", "trackLots", "trackSerials", "productType"
ON "Product"
FOR EACH ROW EXECUTE FUNCTION public."protect_product_stock_identity"();

CREATE TRIGGER "ProductCategory_prevent_cycle"
BEFORE INSERT OR UPDATE OF "id", "organizationId", "parentCategoryId"
ON "ProductCategory"
FOR EACH ROW EXECUTE FUNCTION public."prevent_product_category_cycle"();

CREATE TRIGGER "StorageLocation_prevent_cycle"
BEFORE INSERT OR UPDATE OF "id", "organizationId", "warehouseId", "warehouseZoneId", "parentLocationId"
ON "StorageLocation"
FOR EACH ROW EXECUTE FUNCTION public."prevent_storage_location_cycle"();

CREATE TRIGGER "ProductLot_lock_product_for_stock_evidence"
BEFORE INSERT ON "ProductLot"
FOR EACH ROW EXECUTE FUNCTION public."lock_product_for_stock_evidence"();

CREATE TRIGGER "ProductSerial_lock_product_for_stock_evidence"
BEFORE INSERT ON "ProductSerial"
FOR EACH ROW EXECUTE FUNCTION public."lock_product_for_stock_evidence"();

CREATE TRIGGER "Warehouse_create_default_zone"
AFTER INSERT ON "Warehouse"
FOR EACH ROW EXECUTE FUNCTION public."create_default_warehouse_zone"();

-- ----------------------------------------------------------------------------
-- Seeded permission catalog (DB-2 catalog and warehouse permissions)
-- DB-1 Permission trigger grants new catalog permissions to every existing
-- ORG_ADMIN role automatically.
-- ----------------------------------------------------------------------------

INSERT INTO "Permission" ("code", "module", "description")
VALUES
  ('products.read', 'products', 'View products, categories, and units of measure'),
  ('products.manage', 'products', 'Create, update, and delete products, categories, and units of measure'),
  ('warehouses.read', 'warehouses', 'View warehouses, zones, and storage locations'),
  ('warehouses.manage', 'warehouses', 'Create, update, and delete warehouses, zones, and storage locations')
ON CONFLICT ("code") DO NOTHING;

-- ----------------------------------------------------------------------------
-- Runtime role privileges
-- Explicitly revoke and grant every new object to stockflow_runtime. The role
-- is created by `pnpm db:bootstrap-roles` before migrations run.
-- ----------------------------------------------------------------------------

REVOKE ALL ON TABLE
  "UnitOfMeasure",
  "ProductCategory",
  "Product",
  "Warehouse",
  "WarehouseZone",
  "StorageLocation",
  "ProductLot",
  "ProductSerial"
FROM stockflow_runtime;

-- Config/catalog tables: reviewed runtime read/write/delete. Composite FKs
-- with ON DELETE RESTRICT prevent deletion while dependent rows exist.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "UnitOfMeasure",
  "ProductCategory",
  "Product",
  "Warehouse",
  "WarehouseZone",
  "StorageLocation"
TO stockflow_runtime;

-- Lots: insert + select; update only metadata columns (never identity/tenant
-- columns); no delete privilege.
GRANT SELECT, INSERT ON TABLE "ProductLot" TO stockflow_runtime;
GRANT UPDATE ("supplierLotNumber", "manufacturedAt", "expiresAt", "updatedAt")
  ON TABLE "ProductLot" TO stockflow_runtime;

-- Serials: insert + select only; no update or delete privilege. A future
-- ProductSerial status lifecycle must add an explicit reviewed UPDATE grant.
GRANT SELECT, INSERT ON TABLE "ProductSerial" TO stockflow_runtime;

-- Functions: revoke default PUBLIC EXECUTE on all new functions and runtime
-- EXECUTE from trigger functions. Grant runtime EXECUTE only on the helper the
-- SECURITY INVOKER trigger calls as the runtime role.
REVOKE ALL ON FUNCTION public."product_has_stock_evidence"(uuid, uuid) FROM PUBLIC, stockflow_runtime;
REVOKE ALL ON FUNCTION public."lock_product_for_stock_evidence"() FROM PUBLIC, stockflow_runtime;
REVOKE ALL ON FUNCTION public."protect_product_stock_identity"() FROM PUBLIC, stockflow_runtime;
REVOKE ALL ON FUNCTION public."prevent_product_category_cycle"() FROM PUBLIC, stockflow_runtime;
REVOKE ALL ON FUNCTION public."prevent_storage_location_cycle"() FROM PUBLIC, stockflow_runtime;
REVOKE ALL ON FUNCTION public."create_default_warehouse_zone"() FROM PUBLIC, stockflow_runtime;

GRANT EXECUTE ON FUNCTION public."product_has_stock_evidence"(uuid, uuid) TO stockflow_runtime;

