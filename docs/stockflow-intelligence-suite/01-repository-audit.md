# 01 — Repository Audit

**Audit timestamp:** `2026-12-28T17:14:31+01:00`
**Repository root:** `C:\Users\PC WIN 10\Desktop\stockflow`
**Branch:** `backend-finish` — VERIFIED via `git rev-parse --abbrev-ref HEAD`
**HEAD:** `ca630a4cfabd0c94181275e9e1f9bb8eb408c47d` — VERIFIED via `git rev-parse HEAD`
**Original audit mission:** documentation only. No database connection, no SQL, no tests executed, no dependency installed, no application source modified. **Follow-up (2026-12-28):** forecasting data-readiness audit attempted only the configured local `stockflow_test` read-only target; the first attempt was connection-refused (see §9), the service diagnosis is in §10, and the later successful read-only measurement on disposable `stockflow_test` is in §11.

---

## 1. Git baseline and preserved pre-existing work

`git status --short` captured at audit start (preserved untouched):

```text
 M .gitignore
 M apps/api/test/db3b-reconciliation-property.integration-spec.ts
 M apps/web/playwright.config.ts
?? apps/api/scripts/seed-e2e-fixtures.mjs
?? apps/web/lighthouse-login.json
?? apps/web/lighthouse-login2.json
?? apps/web/test-results/
?? docs/release/
?? docs/testing/AUTHENTICATED_PLAYWRIGHT_SETUP.md
?? docs/testing/BACKEND_E2E_GUIDE.md
?? docs/testing/IDEMPOTENCY_SIDE_EFFECT_MATRIX.md
?? docs/testing/SAFE_TEST_FIXTURE_ARCHITECTURE.md
?? docs/testing/TENANT_ISOLATION_MATRIX.md
?? docs/testing/TEST_DATA_LIFECYCLE.md
?? docs/testing/TEST_FIXTURES_AND_AUTH_GUIDE.md
?? docs/testing/TEST_INFRASTRUCTURE_GUIDE.md
```

Historical reports (for example in `docs/backend/` and `docs/frontend/`) exist but are not authoritative: live counts and stack were re-verified from files in this audit, as required.

---

## 2. Verified backend stack

| Item | Status | Evidence |
|---|---|---|
| Runtime | `VERIFIED` Node `>=24.11.0 <25`, pnpm `11.8.0`, ESM (`"type"` not set to commonjs; Nest build via `nest build`) | `package.json`, `.nvmrc`, `.node-version` |
| Framework | `VERIFIED` NestJS `12.7.0` (`@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`) | `apps/api/package.json` |
| ORM/DB | `VERIFIED` Prisma `7.10.1` + `@prisma/adapter-pg` + `pg 8.23.1`, PostgreSQL | `apps/api/package.json`, `apps/api/src/database/prisma.service.ts` |
| Security libs | `VERIFIED` `helmet`, `@node-rs/argon2`, `class-validator`, `class-transformer` | `apps/api/package.json` |
| Global prefix & hardening | `VERIFIED` prefix `api/v1`, helmet, JSON/urlencoded body limit, request-id middleware, idempotency-body rejection middleware, CORS allow-list, global exception filter, runtime DB role assertion (`stockflow_runtime`, non-superuser) | `apps/api/src/configure-app.ts` |
| OpenAPI generator | `VERIFIED` custom script `apps/api/scripts/generate-openapi.mjs`; contract `docs/api/openapi.json` contains **141 paths / 164 operations / 91 component schemas** | counted from `docs/api/openapi.json` |
| Migrations | `VERIFIED` **24 migration directories** from `20261215000000_db0_baseline` to `20261222130000_j_add_sales_order_line` | `apps/api/prisma/migrations/` |
| Background infrastructure | `VERIFIED` `MISSING` job queue/cron framework (no `bullmq`, `@nestjs/schedule` in dependencies). Only `setInterval` in `SessionRevocationCleanupService` | `apps/api/src/auth/session-revocation-cleanup.service.ts`, `apps/api/package.json` |
| AI/ML/OCR/QR libs | `VERIFIED` `MISSING` (no openai/ollama/langchain/pgvector/tesseract/qrcode/zxing packages) | `apps/api/package.json`, `apps/web/package.json` |

### 2.1 Backend modules and controllers

`VERIFIED` — `apps/api/src/app.module.ts` imports modules; directories under `apps/api/src/`:

- `access/` — `AccessService` (effective permissions), `password.ts`.
- `admin/` — `AdminController` (`admin.controller.ts`), `InvitationAcceptController` (`invitation-accept.controller.ts`), `AdminService`.
- `audit/` — `AuditService`.
- `auth/` — `AuthController`, `AuthGuard`, `PermissionsGuard`, `AuthTokenService`, `LoginThrottleService`, `SessionRevocationCleanupService`.
- `catalog/` — `CatalogController`, `CatalogService`, DTOs for products/categories/units.
- `warehouses/` — `WarehousesController`, `WarehousesService`.
- `inventory/` — `InventoryController`, `InventoryService`, DTOs.
- `operations/` — `SupplyChainController` / `SupplyChainService` and `ManufacturingController` / `ManufacturingService`.
- `transfers/` — `TransfersController`, `TransfersService`.
- `transportation/` — `TransportationController`, `TransportationService`.
- `reports/` — `ReportsController`, `ReportsService`, `ReportsModule`.
- `common/` — global exception filter, errors, idempotency helpers, pagination, validation, request-user.
- `config/` — env loading/validation (values not inspected or printed).
- `database/` — `PrismaService`.
- `health/` — health controller/service.
- `generated/` — generated Prisma client (not business source).

### 2.2 Existing OpenAPI surface (operations by tag)

`VERIFIED` from `docs/api/openapi.json`:

| Tag | GET | POST | Total |
|---|---|---|---|
| admin | 5 | 11 | 16 |
| invitation-accept | 1 | 1 | 1 |
| auth | 1 | 2 | 3 |
| catalog | 4 | 7 | 11 |
| supply-chain | 9 | 39 | 48 |
| health | 1 | 0 | 1 |
| inventory | 7 | 22 | 29 |
| warehouses | 4 | 8 | 12 |
| manufacturing | 2 | 8 | 10 |
| reports | 9 | 0 | 9 |
| transfers | 2 | 6 | 8 |
| transportation | 6 | 10 | 16 |
| **Total** | | | **164 operations / 141 paths** |

There are **no** invoice, forecast, intelligence, assistant, anomaly, alert or scan endpoints in the OpenAPI contract.

### 2.3 Authentication, RBAC, tenant isolation, audit, idempotency

- `VERIFIED` JWT bearer auth with session revocation check (`api."is_session_revoked"`), user/org active check, and effective permission loading: `apps/api/src/auth/auth.guard.ts`.
- `VERIFIED` permission guard checks `@Permissions(...)` metadata against effective permission codes: `apps/api/src/auth/permissions.guard.ts`, `apps/api/src/auth/permissions.decorator.ts`.
- `VERIFIED` `@Controller('reports')` uses `@UseGuards(AuthGuard, PermissionsGuard)` and `@Permissions('reports.read')` on all 9 GET handlers; each service query filters on `${user.organizationId}::uuid`: `apps/api/src/reports/reports.controller.ts`, `apps/api/src/reports/reports.service.ts`.
- `VERIFIED` organization scoping is carried in `RequestUser` built from the authenticated user; no controller accepts `organizationId` from request bodies.
- `VERIFIED` permission codes are seeded via migrations, including `products.read/manage`, `warehouses.read/manage`, `inventory.read/create_movement/adjust/manage_reservations/count/approve_adjustment`, `purchasing.read/manage_supplier/create_po/approve_po/cancel_po/receive_po`, `sales.read/manage_customer/create_order/approve_order/cancel_order/ship`, `returns.read/manage_customer_return/manage_supplier_return`, `manufacturing.read/manage_bom/manage_production`, `quality.read/inspect/approve`, `transportation.read/manage_fleet` (added by transportation migration), `reports.read`, `users.read/manage`, `roles.read/manage`, `audit.read`, plus admin workflow operations. Exact list is defined by migration `INSERT INTO "Permission"` statements.
- `VERIFIED` admin controller maps endpoints to `users.read`, `users.manage`, `roles.read`, `roles.manage`: `apps/api/src/admin/admin.controller.ts`. Note: some frontend navigation/guards use older `admin.*` names (e.g. `apps/web/src/layouts/AppShell.tsx` nav `admin.read_roles`, `apps/web/src/pages/AdminUsersPage.tsx` uses `admin.manage_users`, and its invite payload sends `roleId`), while the backend invite DTO expects `{ email, displayName }` (`apps/api/src/admin/admin.controller.ts` + DTO/service). This is an existing frontend/backend contract mismatch and a known gap, out of scope for this documentation mission.
- `VERIFIED` audit: `AuditLog` Prisma model with `organizationId`, actor, action, target, outcome, requestId, metadata, timestamps and indexes; `AuditService`; audit rows written from SQL functions. No AI/assistant/invoice/scan audit actions exist.
- `VERIFIED` idempotency: `IdempotencyRecord` model, `apps/api/src/common/idempotency.ts`, `idempotency-db.ts`, middleware rejecting client-supplied idempotency body, and SQL-function-level idempotency claim. Frontend `apps/web/src/lib/api.ts` automatically attaches `Idempotency-Key` to mutations (except login/logout) and clears the session on HTTP 401.
- `VERIFIED` runtime DB role `stockflow_runtime` is enforced by `assertRuntimeDbRole` (`configure-app.ts`) as non-superuser; migrations grant `SELECT` on tables to `stockflow_runtime` and `EXECUTE` on reviewed functions; business writes happen through `SECURITY DEFINER` SQL functions. `apps/api/scripts/bootstrap-db-roles.mjs` creates/updates the runtime role with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`.

---

## 3. Verified data model and workflows

`VERIFIED` from `apps/api/prisma/schema.prisma` and migrations.

### 3.1 Organization and access

`Organization`, `OrganizationSettings` (default `currencyCode="USD"`, `timezone="UTC"`, `locale="en"`), `Site`, `Department`, `AppUser`, `Role`, `Permission`, `UserRole`, `RolePermission`, `PlatformAdmin`, `AuditLog`, `IdempotencyRecord`, plus `UserInvitation`/`UserSession` objects created via migration G/P0A.

### 3.2 Catalog, warehouses, stock

- `Product`: `sku`, `name`, `productType`, `baseUnitId`, `trackLots`, `trackSerials`, `minStockLevel`, `maxStockLevel`, `status`, `organizationId`.
- `Warehouse`, `WarehouseZone`, `StorageLocation`, `ProductLot` (`lotNumber`, `supplierLotNumber`, `manufacturedAt`, `expiresAt`), `ProductSerial` (`serialNumber`, `status`, `lotId`).
- `StockBalance`: `productId`, `warehouseId`, `storageLocationId`, `lotId`, `onHandQuantity`, `reservedQuantity`, `quarantinedQuantity`. Unique `(organizationId, id)`; indexes on product/warehouse/location.
- `StockMovement`: `movementType` (`RECEIPT`, `ISSUE`, `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT`, `TRANSFER_OUT`, `TRANSFER_IN`, `CUSTOMER_RETURN`, `SUPPLIER_RETURN`, `SCRAP`, `QUARANTINE_HOLD`, `QUARANTINE_RELEASE`, `REVERSAL`, `ADJUSTMENT`, `TRANSFER_RETURN`, `TRANSFER_WRITE_OFF`), `quantity`, product/source/destination/lot fields, `businessReferenceType/Id`, `occurredAt`, `operation`, `idempotencyKey`, `transferGroupId`, `reversalOfMovementId`, `reservationId`, `adjustmentId`, `countLineId`, `discrepancyId`.
- `StockMovementSerial`, `StockReservation` (`quantity`, `quantityConsumed`, `status` ACTIVE/RELEASED/CONSUMED/EXPIRED, `expiresAt`, `businessReferenceType/Id`), `StockReservationEvent`.
- `StockAdjustment` (`status` DRAFT/APPROVED/POSTED/CANCELLED, `quantityDelta`, `reasonCode`, `approvedByUserId`, `postedMovementId`), `InventoryCount` (`status` PLANNED/IN_PROGRESS/SUBMITTED/APPROVED/POSTED/CANCELLED, `snapshotAt`, approval/posting timestamps), `InventoryCountLine`, `TransferDiscrepancy` (`status` OPEN/APPROVED/RESOLVED/CANCELLED/REJECTED, `quantity`, `resolvedQuantity`).

### 3.3 Purchasing, quality, returns, sales, manufacturing, transport

- `Supplier` (`code`, `name`, `status`, contacts, `taxId`, `currencyCode`, `paymentTerms`, timestamps). **No promised lead-time field exists** — VERIFIED.
- `PurchaseOrder` (`status`, `approvedByUserId`, `approvedAt`, `submittedAt`, `cancelledAt`), `PurchaseOrderLine` (`orderedQuantity`, `receivedQuantity`, `returnedQuantity`, `overReceiptTolerance`, `unitPrice`, `currencyCode`, `expectedDate`, destination fields).
- `GoodsReceipt` (`status` DRAFT/POSTED/REVERSED, `postedByUserId`, `postedAt`, `reversedAt`), `GoodsReceiptLine` (`receivedQuantity`, `destinationState`, `lotId`, `movementId`), `GoodsReceiptLineSerial`.
- `QualityInspection` (`status` PENDING/PASSED/FAILED/QUARANTINED, `goodsReceiptId` unique per org, `inspectedByUserId`, `inspectedAt`, `approvedByUserId`, `approvedAt`), `InspectionItem`.
- `Customer`, `SalesOrder` (`status`, `approvedAt`, `submittedAt`, `cancelledAt`), `SalesOrderLine` (`orderedQuantity`, `shippedQuantity`, `overShipmentTolerance`, `unitPrice`, `currencyCode`, `requestedDate` nullable Date, `sourceWarehouseId`, `sourceStorageLocationId`, `note`), `SalesOrderLineReservation`.
- `SalesShipment` (`status` DRAFT/POSTED/REVERSED, posted/reversed fields), `SalesShipmentLine` (`salesOrderLineId`, `shippedQuantity`, `sourceState`, `lotId`, `reservationId`, `movementId`).
- `CustomerReturn` (`status` DRAFT/POSTED/REVERSED), `CustomerReturnLine`, `CustomerReturnLineSerial`, `CustomerReturnDisposition`; `SupplierReturn` / lines / serials.
- `BillOfMaterial` (`status` DRAFT/ACTIVE/ARCHIVED), `BillOfMaterialLine`, `ProductionOrder` (`status` DRAFT/POSTED/REVERSED, `outputQuantity`, `billOfMaterialId`, `postedAt`, `reversedAt`, `outputMovementId`), `ProductionOrderComponent` (`requiredQuantity`), serial link tables.
- `Vehicle`, `Driver` (`status` ACTIVE/INACTIVE), `DeliveryShipment` (`status` DRAFT/IN_TRANSIT/DELIVERED/EXCEPTION/CANCELLED, dispatched/delivered/cancelled fields), `DeliveryProof`, `DeliveryException` (`OPEN`/`RESOLVED`), `ShipmentEvent`.

### 3.4 Costing tables (SQL-only models)

- `VERIFIED` `ProductCost` and `StockMovementCost` tables exist in SQL migrations (e.g. `20261221220000_i_weighted_average_costing`, `20261221223000_i_production_consumption_costing`, `20261222110000_i_missing_cost_basis_guard`) but **do not appear as Prisma models** in `apps/api/prisma/schema.prisma`. `ProductCost` columns verified: `organizationId`, `productId`, `averageCost`, `lastReceiptCost`, `totalQty`, `totalValue`, timestamps with composite PK `(organizationId, productId)`.
- `VERIFIED` weighted-average costing is enforced through SQL functions and `ProductCost`/`StockMovementCost` grants (`GRANT SELECT ... TO stockflow_runtime`).

### 3.5 Reports (reusable read-only pattern)

`VERIFIED` — `apps/api/src/reports/reports.controller.ts` + `reports.service.ts`:

| Endpoint | Implementation / source |
|---|---|
| `GET /api/v1/reports/low-stock` | `ReportsService.lowStock` — sums `StockBalance`, filters below `Product.minStockLevel` |
| `GET /api/v1/reports/stock-by-warehouse-lot` | `ReportsService.stockByWarehouseLot` |
| `GET /api/v1/reports/movement-history` | `ReportsService.movementHistory` |
| `GET /api/v1/reports/supplier-performance` | `ReportsService.supplierPerformance` — PO count, posted/reversed receipt counts per supplier |
| `GET /api/v1/reports/production-consumption-variance` | `ReportsService.productionConsumptionVariance` — `requiredQuantity` vs BOM expected |
| `GET /api/v1/reports/transfer-discrepancies` | `ReportsService.transferDiscrepancies` |
| `GET /api/v1/reports/returns-summary` | `ReportsService.returnsSummary` — counts by return type/status |
| `GET /api/v1/reports/expiring-lots` | `ReportsService.expiringLots` |
| `GET /api/v1/reports/inventory-valuation` | `ReportsService.inventoryValuation` |

All nine are GET-only, protected by `AuthGuard` + `PermissionsGuard`, require `reports.read`, use parameterized `Prisma.sql`/`$queryRaw`, and scope by `user.organizationId`.

### 3.6 State machines / workflow guards (verified in migrations)

- PO: DRAFT → PENDING_APPROVAL → APPROVED → PARTIALLY_RECEIVED/RECEIVED → CLOSED, plus cancellation/reject and reversal transitions enforced by trigger `PurchaseOrder_guard_trg` in `20261216165634_db4_purchasing_inbound/migration.sql`.
- GRN: DRAFT → POSTED → REVERSED (`receipt_immutable`, `goods_receipt_status_transition_invalid`).
- Sales order/shipment and customer returns: triggers and functions in `20261216195031_db5a_sales_outbound`, `20261217120638_db5b_returns`.
- Production/BOM: triggers in `20261217125139_db6_manufacturing`.
- Transfers: DRAFT → APPROVED → IN_TRANSIT → PARTIALLY_RECEIVED/RECEIVED; CANCELLED before dispatch; SoD; `20261221200000_f_transfer_orders`.
- Invoice state machines: `MISSING` (no invoice tables).
- Forecast states: `MISSING`.

---

## 4. Verified frontend stack and structure

`VERIFIED` from `apps/web/package.json`, `apps/web/src/`, `apps/web/vite.config.ts`:

| Item | Status | Evidence |
|---|---|---|
| React | `VERIFIED` `react ^19.2.0`, `react-dom ^19.2.0`, `react-router-dom ^7.9.4`, `@tanstack/react-query ^5.90.5`, `lucide-react ^0.577.0` | `apps/web/package.json` |
| Vite/TS/tests | `VERIFIED` Vite `^7.1.10`, TypeScript `^5.9.3`, Vitest `^3.2.4`, Testing Library, Playwright `^1.66.1`, `@axe-core/playwright ^4.14.1` | `apps/web/package.json` |
| Charting / AI / QR / upload libs | `VERIFIED` `MISSING` in web dependencies | `apps/web/package.json` |
| Dev server | `VERIFIED` Vite default port `5173` in config, proxy `/api` → `process.env.VITE_API_PROXY_TARGET \|\| 'http://localhost:3000'` | `apps/web/vite.config.ts` |
| Routes | `VERIFIED` `/login` public; protected routes `/`, `/products`, `/products/:id`, `/inventory`, `/inventory/movements`, `/warehouses`, `/procurement`, `/manufacturing`, `/quality`, `/transfers`, `/sales`, `/transportation`, `/catalog`, `/warehouses/admin`, `/inventory/ops`, `/reports`, `/admin/users`, `/admin/audit`, `/ai`; `/design` dev only | `apps/web/src/app/App.tsx` |
| Layout/nav | `VERIFIED` `AppShell` sidebar with permission-filtered items (`hasPermission` / `hasAnyPermission`), responsive mobile menu toggle, theme toggle, user chip, logout | `apps/web/src/layouts/AppShell.tsx` |
| Auth/session | `VERIFIED` `lib/auth.tsx` + `lib/api.ts`: token + user in localStorage, Bearer header, auto `Idempotency-Key` on mutations, 401 clears session, normalized `ApiError`, timeout/abort support via `AbortSignal` passing | `apps/web/src/lib/api.ts`, `apps/web/src/lib/auth.tsx` |
| Design system | `VERIFIED` CSS classes (`page`, `page-header`, `card`, `btn`, `badge`, `alert`, `table`, `empty-state`, `skeleton`, `nav-item`, tables/tokens) and dark/light theme tokens | `apps/web/src/styles/global.css`, `apps/web/src/styles/tokens.css`, `apps/web/src/pages/DesignPage.tsx` |
| AI Center page | `VERIFIED` placeholder: route `/ai` renders `<ModulePage title="AI Intelligence Center" subtitle="Planned capability - not operational." icon="sparkles" planned />`; page explicitly lists planned AI capabilities and states it displays no fabricated forecasts | `apps/web/src/app/App.tsx`, `apps/web/src/pages/ModulePage.tsx` |
| Reports page | `VERIFIED` `ReportsPage` lists the 9 report endpoints and loads them on demand with loading/error/empty states and a 25-row preview table | `apps/web/src/pages/ReportsPage.tsx` |
| Existing pages | `VERIFIED` 22 page files incl. `ProductsPage`, `ProductDetailPage`, `InventoryPage`, `InventoryOpsPage`, `MovementsPage`, `WarehousesPage`, `WarehouseAdminPage`, `ProcurementPage`, `SalesPage`, `ManufacturingPage`, `QualityReturnsPage`, `TransfersPage`, `TransportationPage`, `CatalogPage`, `ReportsPage`, `AdminUsersPage`, `AuditPage`, `ModulePage`, `DashboardPage`, `LoginPage`, `DesignPage`, `NotFoundPage` | `apps/web/src/pages/` |

### 4.1 Verified frontend/backend contract mismatches observed

- `VERIFIED` `AdminUsersPage` and `AppShell` check `admin.read_users`, `admin.read_roles`, `admin.manage_users`, `admin.assign_roles`, `admin.manage_roles`, `admin.manage_audit_logs`-style codes; backend admin endpoints use `users.read`, `users.manage`, `roles.read`, `roles.manage`, and `GET /api/v1/admin/audit-logs` uses `users.read`. This is a pre-existing gap and not modified.
- `VERIFIED` `AdminUsersPage` invite mutation sends `{ email, roleId }` while backend invite endpoint uses a whitelisted DTO expected to reject unknown fields (`forbidNonWhitelisted: true`) and expects `{ email, displayName }` per service contract.
- `VERIFIED` missing read endpoints for adjustments/counts/transfer discrepancies are consistent with `inventory` OpenAPI listing (no GET adjustment/count/discrepancy routes). `InventoryOpsPage.tsx` uses URL-persisted IDs / list workarounds.

---

## 5. Verified tests (files only; none executed during this mission)

Counts verified directly in the repository (not copied from reports):

- `apps/api/test/`: **56** `*.integration-spec.ts` files plus `setup-env.ts` (57 `.ts` files total). Includes `s2-runtime-security-matrix.integration-spec.ts`, `s1-security-route-audit.integration-spec.ts`, `openapi-contract.integration-spec.ts`, `s4j-reports.integration-spec.ts`, `s1-idempotency.integration-spec.ts`, per-domain migration suites (`db0`–`db6`, `def32`, `e`, `f`, `g`, `h`, `i`, `j`, `p0a`, `s3`, `s4`, `s5`, `security-matrix`).
- `apps/api/src/`: **4** unit spec files: `access/password.spec.ts`, `common/db-error.spec.ts`, `config/env.spec.ts`, `health/health.service.spec.ts`.
- `apps/web/src/`: **5** Vitest files (`components/LookupSelect.test.tsx`, `lib/api.contract.test.ts`, `lib/api.test.ts`, `lib/auth.test.tsx`, `pages/ModulePage.test.tsx`).
- `apps/web/e2e/`: **11** Playwright specs (`a11y`, `auth`, `business`, `customer-returns`, `grn`, `inventory-controls`, `inventory`, `manufacturing`, `quality`, `smoke`, `transfers`), **24** `test(` occurrences.
- E2E test execution results were **not re-run** during this documentation mission. Previous reports exist in `docs/backend/TESTING_AND_VALIDATION_REPORT.md`, `docs/release/`, `docs/testing/` but were not used as authority for this audit.

---

## 6. Verified missing capabilities (inspected and absent)

| Capability | Status | What was inspected |
|---|---|---|
| Invoice / supplier invoice model or API | `MISSING` | `schema.prisma` grep for invoice/billing/payment/document/attachment; migrations grep for `CREATE TABLE ... Invoice`; OpenAPI paths. Only `Supplier.paymentTerms` / `Customer.paymentTerms` text fields exist. |
| File upload / file storage / document viewer | `MISSING` | API/src grep for `multer`, `FileInterceptor`, `UploadedFile`, `storage`; web package.json; no static storage config. |
| QR generation, QR labels, QR scanning | `MISSING` | web/api package.json (no qrcode/zxing/html5-qrcode), OpenAPI (no scan endpoint), frontend (`App.tsx` no `/scan`). |
| Demand forecast / ML / statistics pipeline | `MISSING` | no forecast tables/models/functions/endpoints; no Python service; no `services/` directory; no pandas/lightgbm dependencies. |
| AI assistant / LLM integration / embeddings / vector DB | `MISSING` | package.json deps; no `pgvector` extension migration; no assistant routes; `/ai` is placeholder `ModulePage`. |
| Anomaly detection, smart alerts, data-quality rules | `MISSING` | no models/endpoints/UI; only operational reports listed above. |
| Organization-level alert configuration/preferences | `MISSING` | `OrganizationSettings` contains only `currencyCode`, `timezone`, `locale`; no notification settings. |
| Background job scheduler/queue for nightly batch | `MISSING` | dependencies and source inspection; only session-revocation cleanup `setInterval`. |
| Document/traceability unified view | `PARTIALLY_IMPLEMENTED` | Existing endpoints: `GET /api/v1/inventory/lots/:lotId/genealogy`, `GET /api/v1/inventory/serials/:serialId/genealogy`, `GET /api/v1/inventory/traceability/:documentType/:documentId`; no unified UI view. |
| Expiring lots / low stock / supplier performance / production variance / return summary / valuation | `VERIFIED` (read-only reports) | `reports.controller.ts`, `reports.service.ts` |

---

## 7. Existing constraints and data limitations

1. **No real historical demand dataset is verified in the repository.** The repo contains code, fixtures/seeds for E2E and tests, and no verified production dataset; production data volume per organization remains `UNKNOWN`. The original audit did not inspect DB contents; a later read-only follow-up measured only the disposable local `stockflow_test` fixture (see §11), not production data.
2. **Demand definition is not documented in code.** `SalesOrderLine` carries both `orderedQuantity` and `shippedQuantity`, `SalesOrder` and `SalesShipment` have distinct statuses/timestamps, `requestedDate` is nullable, and `createdAt` exists. `CustomerReturn` data exists. The business choice is open (see [11-open-decisions.md](11-open-decisions.md)).
3. **Supplier lead time is observed only indirectly** from `PurchaseOrder.approvedAt`/`createdAt` to `GoodsReceipt.postedAt`; no promised lead time field exists on `Supplier` or `PurchaseOrderLine` (`expectedDate` exists on PO line).
4. **Product cost tables have no Prisma models**; any TypeScript/Prisma access must use raw SQL or a future additive model decision. Stock valuation report exists.
5. **Safety stock is not a separate field**: `Product.minStockLevel` and `maxStockLevel` exist, but no lead-time demand safety stock configuration.
6. **No document corpus** exists for RAG; RAG is deferred by policy.
7. **No job runner**: any batch/notification processing must be introduced deliberately (Windows Task Scheduler / external cron / NestJS scheduler) with a documented decision.
8. **Existing tenant scoping patterns**: every table has `organizationId`; composite unique/FK keys (`@@unique([organizationId, id])`) are used. Any proposed table must follow this pattern and be protected by SQL permission checks / service filters.
9. **Runtime role** `stockflow_runtime` is read-only on tables; writes go through `SECURITY DEFINER` functions and `GRANT EXECUTE`. Any proposed write workflow must follow this or explicitly document a narrowly scoped role.
10. **No secrets or `.env` contents were read or printed during this audit.**

---

## 8. Audit conclusions

- The ERP core is mature enough to host the Intelligence Suite **as additive read/analysis layers** reusing `AuthGuard`, `PermissionsGuard`, `ReportsModule` patterns, existing workflows and SQL functions.
- The highest-value first increment is a **deterministic 7-day demand forecast + stock risk + reorder suggestions** with read-only endpoints and honest `NEEDS_DATA`/fallback semantics.
- Invoice intelligence requires new tables, storage, OCR/validation workflow and UI — it is feasible but significantly larger than forecasting.
- QR stock management requires no new business database tables for the basic flow, but needs a hardened resolve endpoint and guided UI integration with existing movement workflows.
- The AI assistant must come last and remain tool-driven, local-only (Ollama), read-only and audited.

---

## 9. Forecasting data-readiness follow-up (2026-12-28)

**Task:** audit `history-check.sql` against the current schema/migrations, verify its read-only and privacy properties, execute it only against a positively verified disposable local `stockflow_test` database, and assess 28-day/90-day demand-history readiness.

**Result:** script audited and enhanced; database execution **NOT PERFORMED** because the configured local `stockflow_test` server was unreachable. No database session was established, no rows were read, and no data or schema was changed.

### 9.1 Target verification and execution blocker

- `.env` was parsed programmatically without printing values, credentials or connection URLs. `TEST_DATABASE_URL` and `TEST_MIGRATION_DATABASE_URL` classify as loopback/local, port `5433`, database `stockflow_test`, credentials present, same target. `DATABASE_URL` and `DEV_MIGRATION_DATABASE_URL` classify as database `stockflow` and were not used.
- A runtime guard checked the `TEST_DATABASE_URL` target before connecting, then attempted a `pg` connection with a 3-second timeout. The guard passed (local, `stockflow_test`, credentials present); the connection failed with `ECONNREFUSED`. No SQL statement was sent because the TCP connection was never established.
- Exact blocker: nothing is listening on the configured test port `5433`; only port `5432` is listening on this machine, which is **not** the configured test target and was deliberately not contacted. Docker Desktop daemon is unavailable: `docker compose ps -a` and `docker info --format '{{.ServerVersion}}'` fail to connect to `dockerDesktopLinuxEngine` (exit 1); `com.docker.service` is Stopped; WSL distros `Ubuntu` and `docker-desktop` are Stopped; the current session is non-admin (`IS_ADMIN=False`), so the service/daemon was not started.
- Because runtime target identity (`current_database() = stockflow_test`) could not be confirmed, execution was skipped per the safety rule. No fallback to port `5432`, development, production or shared databases was attempted.

### 9.2 SQL script audit and corrections (`history-check.sql`)

- **Verified references:** `apps/api/prisma/schema.prisma` — `SalesOrder` lines 1183–1211, `SalesOrderLine` lines 1213–1244, `SalesOrderStatus` lines 1145–1153; `apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql` — enum line 15, table definitions lines 40–57 and 60–80, tenant-aligned composite FK line 236, `orderedQuantity > 0` CHECK line 308. No later migration changes these columns/status values; `20261222130000_j_add_sales_order_line` inserts using the same columns.
- **Verified correctness findings:** `BEGIN TRANSACTION READ ONLY; ... ROLLBACK;` wrapper; tenant-aligned join on `(organizationId, id)`; confirmed status filter exact (`APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`); missing `requestedDate` rows counted and excluded from dated aggregates; grouping by `(organizationId, productId, sourceWarehouseId)`; inclusive calendar-span formula; `COUNT(DISTINCT requestedDate)` for days with demand; no customer/user columns selected.
- **Corrections/enhancements applied:**
  1. Header updated from "do not execute" to "execute only against a positively verified disposable local `stockflow_test` database"; added demand-definition implications, the calendar-span-vs-completeness limitation, and the composite-FK citation.
  2. Query 1 now also reports `pct_rows_missing_requested_date` (NULL when there are no confirmed rows).
  3. Query 2 now also reports `calendar_days_without_demand = calendar_days_covered - days_with_demand`.
  4. Query 3 now reports counts **and percentages** of dated series with ≥28 and ≥90 calendar days (`pct_series_with_at_least_28_calendar_days`, `pct_series_with_at_least_90_calendar_days`; denominator `dated_series_count`; NULL when there are no dated series).
- No change was made to demand statuses, join keys, privacy projections, table names or column names.

### 9.3 Demand-definition implications (explicit; not silently redefined)

- **Included:** `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`. These capture committed demand using original `orderedQuantity` regardless of shipment progress or administrative closure, including committed orders not yet shipped. Consequences: demand is attributed earlier than physical outbound; closed orders remain in history; returns are not netted; partial shipments are not double-counted.
- **Excluded:** `DRAFT`, `PENDING_APPROVAL` (not confirmed) and `CANCELLED` (no longer demand). Consequences: only current order status is stored, so an order cancelled after previously being confirmed disappears retroactively (survivorship/backtest bias); there is no status timeline in these tables to reconstruct as-of status.
- **Date:** `SalesOrderLine.requestedDate` only; rows lacking it are counted and excluded from series aggregates; dates may be future-dated or backdated; no silent fallback to `createdAt`. Customer returns are not deducted because they cannot be reliably mapped to the original demand day/warehouse. This matches the proposed D-01 default and does not approve it.

### 9.4 Data-readiness findings and limitations

- **Measured results: none.** Because the test target was unreachable, there are zero observed results from this task. Series count, rows missing `requestedDate`, missing dates, and 28-day/90-day counts and percentages are `UNKNOWN`; this does **not** mean zero demand or no data.
- **90-day readiness is not supported or verified by actual data.** No evidence was obtained that any series meets the ≥90 continuous-day requirement; per-tenant data volume/coverage remains `UNKNOWN`. Even a future run against disposable `stockflow_test` would measure test fixtures/data, not necessarily representative production history, and cannot alone justify ML readiness.
- **Calendar coverage vs days with demand:** `calendar_days_covered` is the inclusive span from first to last dated demand, not proof of complete source capture. `days_with_demand` counts distinct `requestedDate` values with lines; `calendar_days_without_demand` is their difference, which may be genuine zero-demand days or missing records. The script does not fill missing dates. The status-gating definition of "continuous coverage" still requires separate source-completeness evidence.
- **Missing `requestedDate`:** counted in Query 1 (and percentage) and excluded from dated aggregates; these rows remain a data-quality blocker for date-based demand until resolved or a fallback policy is approved.

**Files modified during this follow-up (only documentation/evidence):** `history-check.sql`, `01-repository-audit.md`, `03-ai-intelligence-architecture.md`, `12-feature-status-matrix.md`. No application source, Prisma schema, migrations, tests, environment files or unrelated documentation were modified. Final verification timestamp: `2026-12-28T17:48:13+01:00`.

### 9.5 Non-destructive validation commands and results

| Command (working directory) | Exit | Result |
|---|---|---|
| `git rev-parse --show-toplevel`; `git branch --show-current`; `git rev-parse HEAD`; `git status --short`; `git diff --name-only` (repo root) | 0 | Branch `backend-finish`, HEAD `ca630a4cfabd0c94181275e9e1f9bb8eb408c47d`; status contains the pre-existing changes plus untracked `docs/stockflow-intelligence-suite/`; tracked diff only the pre-existing 3 files |
| Inline Node static SQL audit of `history-check.sql` against schema/migration (repo root) | 0 | `STATIC_AUDIT=OK`; 5 statements; read-only wrapper OK; 0 write/DDL tokens; 3 status filters exact; enum/schema/migration evidence OK; privacy OK; metrics OK; balanced parentheses 38 |
| Inline Node target guard + `pg` read-only connection probe using `TEST_DATABASE_URL` (apps/api) | 2 | Guard passed (`local=true`, `database_is_stockflow_test=true`, credentials present); connection failed `ECONNREFUSED`; no session/query executed |
| `docker compose ps -a`; `docker info --format '{{.ServerVersion}}'` (repo root) | 1 | Docker daemon unavailable (`dockerDesktopLinuxEngine` pipe missing) |
| `Get-Service -Name 'com.docker.service'`; `wsl -l -v`; admin check; `Get-NetTCPConnection -State Listen` filtered to 5432/5433 | 0 | Service Stopped; WSL distros Stopped; `IS_ADMIN=False`; only port 5432 listening (not contacted) |
| Relative-link + UTF-8 validation over `docs/stockflow-intelligence-suite/*.md` (repo root) | 0 | all relative internal Markdown links valid; valid UTF-8, no replacement characters |
| Final `git status --short`; `git diff --name-only`; `git diff --stat` (repo root) | 0 | only `docs/stockflow-intelligence-suite/` is untracked in addition to baseline; pre-existing modified and untracked files untouched |

### 9.6 Remaining blocker and recommended next step

**Blocker:** the configured local disposable `stockflow_test` target (`localhost:5433`) is not running and Docker Desktop/service cannot be started from this non-admin session; runtime database identity therefore could not be verified.

**Recommended next step:** in an admin/developer context, start the local PostgreSQL test service and ensure the disposable `stockflow_test` database exists, then verify a read-only session reports `current_database() = stockflow_test` and `transaction_read_only = on` and run `history-check.sql` using `TEST_DATABASE_URL` only. Record measured counts/percentages before deciding D-01/D-02 or ML eligibility. Treat `stockflow_test` fixture results as limited evidence; a real 90-day readiness decision needs an owner-approved representative dataset in an isolated read-only environment. Never point this script at development, production, Neon or shared databases.

---

## 10. Local test-environment diagnosis and safe-preparation follow-up (2026-12-28)

**Scope:** diagnose why the configured local `localhost:5433` test target is unavailable and identify the documented project-supported startup path, without starting Docker/WSL/Windows services, escalating privileges, changing ports or connecting to any non-test database. Preserve all existing work. `history-check.sql` was not modified in this follow-up (SHA-256 `BA9D500BA7CF3988AE265F7871558C24C8D419DAC30DF680E8EDA1B794DB44B2`) and was **not executed** because the service remained unavailable.

**Baseline verified at `2026-12-28T17:53:19+01:00`:** branch `backend-finish`, HEAD `ca630a4cfabd0c94181275e9e1f9bb8eb408c47d`. Git status still contains the 17 pre-existing entries recorded in §9; no tracked files changed during this follow-up.

### 10.1 Independent test-target verification (no secrets printed)

Parsed `.env` programmatically and printed only classifications/booleans (exit `0`):

- `TEST_DATABASE_URL`: present, valid PostgreSQL scheme, loopback/local host, port `5433`, database `stockflow_test`, credentials present.
- `TEST_MIGRATION_DATABASE_URL`: independently present, valid PostgreSQL scheme, loopback/local host, port `5433`, database `stockflow_test`, credentials present.
- The two test URLs resolve to distinct roles but the same target (`TEST_URLS_ROLES_DISTINCT=true`, `TEST_URLS_SAME_TARGET=true`).
- `POSTGRES_PORT` is `5433`; `POSTGRES_DB` is **not** `stockflow_test` (value not printed), so the Compose default database and disposable `stockflow_test` are distinct. Development URLs (`stockflow`) were not used.

### 10.2 Diagnosis and blocker evidence

| Check | Exit | Observed result |
|---|---:|---|
| `Get-NetTCPConnection -State Listen` filtered to ports `5432,5433` | 0 | Only `5432` listening (PID `7264`); no listener on `5433` |
| 2-second TCP connect to `127.0.0.1:5433` | 0 | `TCP_5433=CLOSED_OR_TIMEOUT` |
| `pg` read-only probe using `TEST_DATABASE_URL` (from §9) | 2 | Target guard passed; connection refused with `ECONNREFUSED`; no session or query executed |
| `docker info --format '{{.ServerVersion}}'` | 1 | Failed to connect to `npipe:////./pipe/dockerDesktopLinuxEngine` (daemon not running) |
| `docker compose ps -a` | 1 | Same daemon unavailable error |
| `docker --version`; `docker compose version` | 0 | Docker `29.8.0`; Docker Compose `v5.5.1` installed |
| `Get-Service -Name 'com.docker.service'` | 0 | `Stopped` |
| Docker Desktop process check (`Get-Process -Name 'Docker Desktop'`) | 0 | Process count `0` |
| `wsl -l -v` | 0 | `Ubuntu` Stopped; `docker-desktop` Stopped |
| Administrator check | 0 | `IS_ADMIN=False` |
| `node --version`; `pnpm --version` | 0 | Node `v24.14.1`; pnpm `11.8.0` |
| Static SQL audit of `history-check.sql` (same assertions as §9) | 0 | `STATIC_AUDIT=OK`; 5 statements; read-only wrapper; 0 write/DDL tokens; exact status filters; schema/migration/privacy/metrics checks OK |

**Root cause:** the documented local PostgreSQL test service is the Compose `postgres` container (`postgres:18.7-alpine`) publishing host port `${POSTGRES_PORT:-5433}` to container port `5432` via `compose.yaml`, backed by Docker Desktop/WSL. The Docker daemon is not running (Docker Desktop not running, Windows service stopped, WSL distros stopped), so the container is not started and nothing publishes `5433`. Starting Docker Desktop/service/WSL requires interactive/administrative control that is outside this session's prohibited actions. The pre-existing PostgreSQL listener on host port `5432` is **not** the configured test target and was not contacted.

### 10.3 Documented project-supported startup path

- `README.md` §Local setup (`pnpm db:up`) and root `package.json`: `"db:up": "docker compose up -d --wait postgres"`.
- `compose.yaml`: service `postgres`, image `postgres:18.7-alpine`, host `${POSTGRES_PORT:-5433}:5432`, named volume `stockflow360_postgres_data`, `pg_isready` healthcheck.
- `docs/adr/0002-local-postgres-and-migration-harness.md`: port `5433 -> 5432` chosen because local `5432` was already occupied; wait for healthcheck via `docker compose up -d --wait postgres`.
- Test database preparation (documented in `README.md`, `docs/deployment-notes.md`, `apps/api/scripts/prepare-test-db.mjs`): `TEST_MIGRATION_DATABASE_URL` is the owner/migration role and `TEST_DATABASE_URL` is the `stockflow_runtime` role; `prepare-test-db.mjs` refuses any database not ending in `_test`, drops/recreates `stockflow_test` from `template0`, grants `CONNECT` to `stockflow_runtime`, and applies all migrations as owner. `pnpm test:integration` invokes this preparation and then runs the full integration suite.
- **Destructive caveat:** `prepare-test-db.mjs` / `pnpm test:integration` destroy and recreate `stockflow_test`. They must not be run merely to read existing fixture data. If a populated disposable `stockflow_test` already exists, skip preparation and only verify/query it read-only.

### 10.4 Manual next steps (authorized user, interactive desktop)

1. Start Docker Desktop manually on the workstation (do not start Windows services/WSL from a non-admin automation session) and wait until `docker info --format '{{.ServerVersion}}'` exits `0`.
2. From the repository root run `pnpm db:up` (or directly `docker compose up -d --wait postgres`). Confirm `pnpm db:ps` shows `postgres` healthy and port `5433` is listening. Do not change ports or touch the service on `5432`.
3. Ensure the disposable `stockflow_test` database exists. Only if recreating it is acceptable and `stockflow_runtime` already exists, run `node scripts/prepare-test-db.mjs` from `apps/api` after independently confirming both `TEST_*` URLs target `stockflow_test`. If preserving its existing data, do not run that destructive script; verify the existing database instead. If preparation reports the runtime role missing, stop and use the project-documented owner bootstrap procedure with explicit target verification—never repoint test URLs at the development database.
4. Independently verify `TEST_DATABASE_URL` and `TEST_MIGRATION_DATABASE_URL` (classify only: loopback, port `5433`, database `stockflow_test`, credentials present, distinct roles, same target; never print URLs or passwords).
5. Connect exclusively with `TEST_DATABASE_URL`; open `BEGIN TRANSACTION READ ONLY;`; in that same session assert `current_database() = 'stockflow_test'` and `current_setting('transaction_read_only') = 'on'`; then execute `docs/stockflow-intelligence-suite/history-check.sql` read-only and capture only its aggregate result rows. If any assertion fails, roll back and stop without running the script.
6. Record measured counts/percentages as limited test-fixture evidence only; they do not establish production forecasting readiness or a true 90-day production history.

**Current result (at the time of §10):** service could not be started safely in that environment, so `history-check.sql` remained **NOT EXECUTED** and all measured demand-history metrics remained `UNKNOWN` (not zero). **Superseded for current status by §11:** Docker Desktop was later started and the verified read-only execution succeeded against disposable `stockflow_test`.

---

## 11. Read-only demand-history measurement on disposable `stockflow_test` (2026-12-28)

**Task:** with Docker Desktop running and the Compose PostgreSQL service healthy, verify both `TEST_*` URLs in memory, confirm the disposable `stockflow_test` database already exists without modifying it, verify session identity and read-only mode, execute `history-check.sql` read-only in that same session, capture aggregate results, roll back and close. No `prepare-test-db.mjs`, `test:integration`, migrations, resets, schema changes or data changes were run. `DATABASE_URL` and port-`5432` local/dev services were never used.

**Baseline:** `backend-finish`, HEAD `ca630a4cfabd0c94181275e9e1f9bb8eb408c47d`; `history-check.sql` SHA-256 `BA9D500BA7CF3988AE265F7871558C24C8D419DAC30DF680E8EDA1B794DB44B2` unchanged. Measurement recorded at `2026-12-28T17:58:46+01:00`.

### 11.1 Safety verification and execution evidence

- `.env` was parsed in memory without printing URLs or credentials (exit `0`): `TEST_DATABASE_URL` and `TEST_MIGRATION_DATABASE_URL` each independently target `localhost`/`127.0.0.1`, port `5433`, database `stockflow_test`, with credentials present; roles are distinct (`TEST_URLS_DISTINCT_ROLES=true`) and both point to the same host/port/database target (`TEST_URLS_SAME_DATABASE=true`); `ENV_VERIFICATION=OK`.
- Static SQL audit (exit `0`): `STATIC_AUDIT=OK`; 5 statements; read-only wrapper; 0 write/DDL tokens; 3 exact confirmed-status filters; schema/migration/privacy/metrics assertions passed; balanced parentheses 38.
- Connection used exclusively `TEST_DATABASE_URL` with a target guard re-check in memory and the script SHA-256 checked before connecting. Connection succeeded, confirming `stockflow_test` already exists (`CONNECTION=OK; STOCKFLOW_TEST_EXISTS=true`) without creating or modifying it.
- In that same session: `BEGIN TRANSACTION READ ONLY;` succeeded; `SESSION_VERIFICATION=OK; current_database=stockflow_test; transaction_read_only=on`. (Server-side `inet_server_port()` reported `5432`, the container port mapped from verified host port `5433`; no host port-`5432` service was contacted.)
- Only after both assertions passed, the existing `history-check.sql` was executed in that read-only session. The file produced 5 result sets (BEGIN, 3 SELECTs, ROLLBACK) with 3 returned rows total; all four result-consistency checks passed; `ROLLBACK=OK`; `CONNECTION_CLOSED=OK; EXECUTION_RESULT=SUCCESS`; exit `0`.

### 11.2 Observed aggregate results (disposable test fixture only)

| Metric | Observed result |
|---|---:|
| Confirmed-order line rows (`APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`) | 76 |
| Rows missing `requestedDate` | 75 |
| Rows with `requestedDate` | 1 |
| Percentage of rows missing `requestedDate` | 98.68% |
| Dated series count (organization × product × warehouse) | 1 |
| Distinct organizations / products / warehouses in dated series | 1 / 1 / 1 |
| Calendar days covered (sum / min / max / avg) | 1 / 1 / 1 / 1 |
| Days with demand (sum / min / max / avg) | 1 / 1 / 1 / 1 |
| Calendar days without demand (sum / min / max / avg) | 0 / 0 / 0 / 0 |
| Series with zero calendar days without demand / any days without demand | 1 / 0 |
| Total ordered quantity over dated series (sum / min / max / avg) | 3 / 3 / 3 / 3 |
| Series with calendar span < 28 days / 28–89 days / ≥ 90 days | 1 / 0 / 0 |
| Series with days with demand < 28 / 28–89 / ≥ 90 | 1 / 0 / 0 |
| Series with ≥ 28 calendar days covered | 0 |
| Percentage of dated series with ≥ 28 calendar days covered | 0.00% |
| Series with ≥ 90 calendar days covered | 0 |
| Percentage of dated series with ≥ 90 calendar days covered | 0.00% |

**Consistency checks:** `rows_with_requested_date + rows_missing_requested_date = confirmed_order_line_rows` (`1 + 75 = 76`); Query 2's series count and ≥28/≥90 counts match Query 3 (`1`, `0`, `0`).

### 11.3 Analysis and interpretation

- **Date completeness is the dominant blocker in this fixture:** 75 of 76 confirmed-order lines (98.68%) have no `requestedDate`. These rows were counted and excluded from the dated series aggregates, not treated as zero demand. Only one confirmed line with a date contributes to demand-history metrics.
- **Coverage is far below both thresholds:** the single dated series has an inclusive calendar span of 1 day with demand on 1 day and 0 calendar days without demand. Because the span is only one day, the zero missing dates inside that span is **not** evidence of sustained complete coverage.
- **28-day and 90-day counts/percentages:** 0 of 1 dated series reach ≥28 calendar days (0.00%) and 0 of 1 reach ≥90 calendar days (0.00%); neither the 28-day numeric-forecast coverage threshold nor the 90-day ML eligibility threshold is met on this dataset.
- **Test-fixture evidence only:** these are observed metrics from the disposable local `stockflow_test` database containing test fixture data (including the single dated confirmed line with ordered quantity 3). They do **not** establish production data volume, production demand coverage, production forecasting readiness or production ML eligibility. Production metrics remain `UNKNOWN`.
- **Definition/status caveats remain:** missing `requestedDate` has no audit fallback here; demand uses current confirmed statuses and original `orderedQuantity`; cancellations after confirmation disappear retroactively; returns are not netted; calendar span is not proof of complete source capture. The high missing-date rate makes the open demand-date fallback decision (D-01) especially important.

### 11.4 Next steps

1. Treat this run as test-environment validation and fixture evidence only; do not use it to approve production forecasting or ML readiness.
2. For a future test-fixture measurement, if authorized, populate `requestedDate` in disposable fixtures through the normal approved fixture workflow; do not backfill production data or alter schema in this task.
3. For production readiness, obtain owner approval for the demand definition (including `requestedDate` fallback policy D-01) and run a read-only measurement on an approved representative dataset in an isolated environment with the same target/database identity and read-only-session assertions. Never point this script at development, production, Neon or shared databases without explicit authorization and safeguards.
4. Until a representative dataset shows adequate coverage and data quality, keep numeric forecasting/ML gated by `NEEDS_DATA`/coverage statuses and never fill missing dates as zero.
