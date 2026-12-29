-- StockFlow 360 Intelligence Suite - demand history measurement (read-only).
-- Execute only against a positively verified disposable local stockflow_test
-- database; never run against development, production or shared databases.
-- Wrapped in a read-only transaction; all changes (none expected) are rolled back.
--
-- Verified source references for every table/column/status used below:
--   * public."SalesOrder" (model SalesOrder): apps/api/prisma/schema.prisma:1183-1211.
--       - "id": schema.prisma:1184; "organizationId": schema.prisma:1185;
--         "status": schema.prisma:1188.
--       - SQL table/columns: apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql:40-57.
--   * public."SalesOrderLine" (model SalesOrderLine): apps/api/prisma/schema.prisma:1213-1244.
--       - "organizationId": schema.prisma:1215; "salesOrderId": schema.prisma:1216;
--         "productId": schema.prisma:1218; "orderedQuantity": schema.prisma:1220;
--         "requestedDate": schema.prisma:1225; "sourceWarehouseId": schema.prisma:1226.
--       - SQL table/columns: apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql:60-80
--         (requestedDate is nullable DATE; sourceWarehouseId is UUID NOT NULL).
--       - orderedQuantity > 0 check: apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql:308.
--       - Tenant-aligned composite FK (organizationId, salesOrderId) -> SalesOrder(organizationId, id):
--         apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql:236.
--   * SalesOrderStatus enum: apps/api/prisma/schema.prisma:1145-1153;
--       migration definition: apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql:15
--       ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIALLY_SHIPPED','SHIPPED','CLOSED','CANCELLED').
--
-- Demand definition used in this script (not redefined silently):
--   orderedQuantity on SalesOrderLine rows belonging to confirmed sales orders.
--   Confirmed statuses included: APPROVED, PARTIALLY_SHIPPED, SHIPPED, CLOSED.
--     These represent committed orders that are open, partially fulfilled,
--     fulfilled or administratively closed. Including all four captures demand
--     that was committed even if not yet shipped; orderedQuantity is not reduced
--     as shipments occur.
--   Statuses excluded: DRAFT and PENDING_APPROVAL (not yet confirmed) and
--     CANCELLED (no longer demand). Because only current status is stored in the
--     schema, orders cancelled after previously being confirmed are excluded
--     retroactively (possible survivorship bias); customer returns are not
--     deducted and have no reliable link to original demand day/warehouse here.
--   Dated by SalesOrderLine.requestedDate (nullable DATE, not createdAt).
--     requestedDate can be future-dated or backdated. Lines without requestedDate
--     cannot be placed on the demand timeline: they are counted separately below
--     and excluded from the dated product x warehouse aggregates.
--   Calendar days covered is the inclusive span from first to last dated demand,
--   NOT proof of complete source coverage; days without demand may be genuine
--   zero-demand days or missing data, which this script does not invent or fill.
--   No customer names, customer identifiers, user identifiers or other personal
--   data are selected. Output is organization/product/warehouse UUID plus
--   aggregates (UUIDs are identifiers, not customer personal data).

BEGIN TRANSACTION READ ONLY;

-- 1. Qualifying confirmed-order line rows, including how many lack requestedDate.
SELECT
    COUNT(*) AS confirmed_order_line_rows,
    COUNT(*) FILTER (WHERE sol."requestedDate" IS NULL) AS rows_missing_requested_date,
    COUNT(*) FILTER (WHERE sol."requestedDate" IS NOT NULL) AS rows_with_requested_date,
    ROUND(
        100.0 * COUNT(*) FILTER (WHERE sol."requestedDate" IS NULL)
        / NULLIF(COUNT(*), 0),
        2
    ) AS pct_rows_missing_requested_date
FROM public."SalesOrderLine" AS sol
JOIN public."SalesOrder" AS so
  ON so."organizationId" = sol."organizationId"
 AND so."id" = sol."salesOrderId"
WHERE so."status" IN ('APPROVED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'CLOSED');

-- 2. Per organization x product x warehouse demand-history profile (dated rows only).
--    calendar_days_covered = inclusive calendar span from first to last requestedDate.
--    days_with_demand = number of distinct requestedDate values with demand.
--    calendar_days_without_demand = calendar_days_covered - days_with_demand
--      (missing/no-demand calendar dates within the observed span).
WITH confirmed_demand AS (
    SELECT
        sol."organizationId",
        sol."productId",
        sol."sourceWarehouseId" AS "warehouseId",
        sol."requestedDate",
        sol."orderedQuantity"
    FROM public."SalesOrderLine" AS sol
    JOIN public."SalesOrder" AS so
      ON so."organizationId" = sol."organizationId"
     AND so."id" = sol."salesOrderId"
    WHERE so."status" IN ('APPROVED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'CLOSED')
      AND sol."requestedDate" IS NOT NULL
),
series AS (
    SELECT
        "organizationId",
        "productId",
        "warehouseId",
        MIN("requestedDate") AS first_demand_date,
        MAX("requestedDate") AS last_demand_date,
        (MAX("requestedDate") - MIN("requestedDate") + 1) AS calendar_days_covered,
        COUNT(DISTINCT "requestedDate") AS days_with_demand,
        SUM("orderedQuantity") AS total_ordered_quantity
    FROM confirmed_demand
    GROUP BY "organizationId", "productId", "warehouseId"
)
SELECT
    "organizationId",
    "productId",
    "warehouseId",
    first_demand_date,
    last_demand_date,
    calendar_days_covered,
    days_with_demand,
    (calendar_days_covered::bigint - days_with_demand) AS calendar_days_without_demand,
    total_ordered_quantity
FROM series
ORDER BY "organizationId", "productId", "warehouseId";

-- 3. Summary: number and percentage of dated series with at least 28 and at least
--    90 calendar days covered. A series is one organization x product x warehouse
--    group from the dated rows above. Percentages use dated_series_count as the
--    denominator and are NULL when there are no dated series.
WITH confirmed_demand AS (
    SELECT
        sol."organizationId",
        sol."productId",
        sol."sourceWarehouseId" AS "warehouseId",
        sol."requestedDate"
    FROM public."SalesOrderLine" AS sol
    JOIN public."SalesOrder" AS so
      ON so."organizationId" = sol."organizationId"
     AND so."id" = sol."salesOrderId"
    WHERE so."status" IN ('APPROVED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'CLOSED')
      AND sol."requestedDate" IS NOT NULL
),
series AS (
    SELECT
        "organizationId",
        "productId",
        "warehouseId",
        (MAX("requestedDate") - MIN("requestedDate") + 1) AS calendar_days_covered
    FROM confirmed_demand
    GROUP BY "organizationId", "productId", "warehouseId"
),
summary AS (
    SELECT
        COUNT(*) AS dated_series_count,
        COUNT(*) FILTER (WHERE calendar_days_covered >= 28) AS series_with_at_least_28_calendar_days,
        COUNT(*) FILTER (WHERE calendar_days_covered >= 90) AS series_with_at_least_90_calendar_days
    FROM series
)
SELECT
    dated_series_count,
    series_with_at_least_28_calendar_days,
    ROUND(100.0 * series_with_at_least_28_calendar_days / NULLIF(dated_series_count, 0), 2)
        AS pct_series_with_at_least_28_calendar_days,
    series_with_at_least_90_calendar_days,
    ROUND(100.0 * series_with_at_least_90_calendar_days / NULLIF(dated_series_count, 0), 2)
        AS pct_series_with_at_least_90_calendar_days
FROM summary;

ROLLBACK;
