# KPI / Reporting Definitions (final snapshot)

**Date:** 2026-12-21

## Implemented read-only reports (require `reports.read`)

All endpoints are tenant-scoped (organizationId filter) and read-only (no protected-table writes).

- **`GET /api/v1/reports/inventory-valuation`**: on-hand quantity (StockBalance ON_HAND) * `ProductCost.averageCost` (weighted average). Missing ProductCost => 0 value contribution (explicit assumption; see assumptions.md).
- **`GET /api/v1/reports/movement-history`**: movement ledger rows with optional filters (product/warehouse/location/type/from/to as supported by endpoint). Tenant-scoped.
- **`GET /api/v1/reports/low-stock`**: low-stock view based on available inventory data (operational report).
- **`GET /api/v1/reports/stock-by-warehouse-lot`**: stock grouped by warehouse/lot (operational report).
- **`GET /api/v1/reports/expiring-lots`**: ProductLot rows with `expiresAt` within window (`days` query param, default 30).
- **`GET /api/v1/reports/production-consumption-variance`**: operational proxy = BOM/planned component quantity (scaled by output quantity) vs actual recorded/consumed component quantity. Not financial variance.
- **`GET /api/v1/reports/transfer-discrepancies`**: transfer discrepancy records (read-only).
- **`GET /api/v1/reports/returns-summary`**: returns summary (read-only operational).
- **`GET /api/v1/reports/supplier-performance`**: minimal operational summary (PO/posted receipt/reversed receipt counts) by supplier.

## Not implemented / blocked
- Financial COGS/variance, margin, landed cost, tax/currency reporting (costing scope limited; no finance module).
- Delivery/transportation KPIs (blocked).
- Quality/inspection KPIs (blocked).
- Executive dashboards/AI analytics (out of scope).
