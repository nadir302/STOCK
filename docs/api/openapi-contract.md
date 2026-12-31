# API Contract (current, verified)

## Base
- Prefix: `/api/v1`
- Auth: Bearer JWT (`Authorization: Bearer <token>`) from `POST /api/v1/auth/login`.
- Self-service registration: `POST /api/v1/auth/register` (public, rate-limited, no idempotency key) creates a new organization with its `ORG_ADMIN` user, the 7 default workspace roles (`MANAGER`, `MAGASINIER`, `ACHETEUR`, `COMMERCIAL`, `PRODUCTION_QUALITE`, `VIEWER`, `INVOICE_APPROVER`), and returns the same session payload as login.
- Content-Type: JSON.

## Request ID
- Server generates `X-Request-Id` (UUID) for every response.
- Client-supplied `X-Request-Id` is ignored (not trusted for audit/correlation).

## Error envelope
All errors return:
```json
{
  "error": {
    "code": "STRING_CODE",
    "message": "Human-readable message",
    "requestId": "<server-generated-uuid>",
    "details": { }
  }
}
```
- `details` is optional.
- Validation errors: `400` + `VALIDATION_FAILED`.
- Unknown route / missing resource: `404` + `RESOURCE_NOT_FOUND` (no cross-tenant existence leak for protected resources).
- Auth missing/invalid: `401` + `UNAUTHORIZED`.
- Permission denied: `403` + `FORBIDDEN`.

## Idempotency
- Domain command POST endpoints require `Idempotency-Key` header (validated format, max 128 chars, `[A-Za-z0-9:_\-.]`).
- Missing key: `400 IDEMPOTENCY_KEY_REQUIRED`. Invalid: `400 IDEMPOTENCY_KEY_INVALID`.
- Same key + same payload: replay/return recorded result (endpoint-specific).
- Same key + different payload: `409 IDEMPOTENCY_PAYLOAD_MISMATCH`.
- Same key + different actor: `409 IDEMPOTENCY_ACTOR_MISMATCH`.
- Login/logout/register are not idempotency-key domain commands.

## Pagination
- Cursor-based list endpoints (inventory balances/movements/reservations, manufacturing boms/orders, supply-chain list endpoints) return:
```json
{ "items": [ ... ], "nextCursor": "<id>|null" }
```
- Query: `limit` (integer 1..200, default 50), `cursor` (UUID).
- Invalid cursor/limit: `400 VALIDATION_FAILED` (service-level parse; supply-chain lists additionally reject unknown query fields at the route DTO layer).
- Catalog/warehouse simple list endpoints (`GET /units`, `/categories`, `/products`, `/warehouses`, `/locations`) still return raw arrays. Consumer audit (2026-12-21): `apps/web` contains only package/README placeholder files and no in-repo API consumers; existing backend tests create catalog/warehouse records but do not assert a paged envelope. Decision: keep raw arrays to avoid a silent breaking contract change; pagination envelope for these routes remains a pending product decision.

## Machine-readable specification
- OpenAPI 3.0.3: `docs/api/openapi.json` (187 operations, 107 DTO schemas, generated from controller/DTO metadata).
- Regenerate from `apps/api`: `node scripts/generate-openapi.mjs` (or `pnpm openapi:generate`).
- Drift guard: `apps/api/test/openapi-contract.integration-spec.ts` compares spec paths/methods against registered NestJS routes and checks key DTO/idempotency/auth metadata.

## Lifecycle closure commands
- `POST /api/v1/purchase-orders/reject` (`purchasing.approve_po`): rejects a PENDING_APPROVAL PO back to DRAFT; approver must differ from creator.
- `POST /api/v1/purchase-orders/cancel` (`purchasing.cancel_po`): cancels DRAFT/PENDING_APPROVAL/APPROVED PO with no posted/reversed receipts.
- `POST /api/v1/sales-orders/reject` (`sales.approve_order`): rejects a PENDING_APPROVAL SO back to DRAFT; approver must differ from creator.
- `POST /api/v1/sales-orders/cancel` (`sales.cancel_order`): cancels DRAFT/PENDING_APPROVAL/APPROVED SO without posted shipments or active reservations.
- `POST /api/v1/manufacturing/boms/archive` (`manufacturing.manage_bom`): archives an ACTIVE BOM.
- `POST /api/v1/inventory/movements/reverse` (`inventory.create_movement`): reverses one stock movement (body `movementId`).
- `POST /api/v1/inventory/transfer-groups/reverse` (`inventory.create_movement`): atomically reverses all legs of a transfer group (body `transferGroupId`, returns `{ ids, idempotencyKey }`).
- `POST /api/v1/inventory/reservations/expire` (`inventory.manage_reservations`): expires due ACTIVE reservations for the tenant (no body; returns `{ expiredCount, idempotencyKey }`).

## Traceability
- `GET /api/v1/inventory/lots/:lotId/genealogy` (permission `inventory.read`): lot header plus upstream/downstream movements and document line links.
- `GET /api/v1/inventory/serials/:serialId/genealogy` (permission `inventory.read`): serial header, chronological movement/status links, and linked receipt/shipment/return/production document lines.
- `GET /api/v1/inventory/traceability/:documentType/:documentId` (permission `inventory.read`): document -> unique lots, serials and movements. Allowed `documentType`: `goods-receipt`, `sales-shipment`, `customer-return`, `supplier-return`, `production-order`.
- All traceability routes are tenant-scoped and return `404 RESOURCE_NOT_FOUND` for another tenant's records; invalid UUID/type returns `400 VALIDATION_FAILED`.

## Validation (current)
- All controller write bodies and supply-chain list queries are typed DTOs with route-level `ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })`.
- Global pipe remains `whitelist: false` by design (login body handled by service, legacy list DTOs validated by service helpers); do not enable global whitelist without a repo-wide compatibility audit.
- Quantities/amounts are decimal strings (`max 12 integer + 6 fractional digits`, no exponent/JS float) matching `Decimal(18,6)`.

## Known gaps
- No pagination envelope on catalog/warehouse lists (decision pending, see above).
- No global strict ValidationPipe (per-route strictness only).
- Legacy inventory/manufacturing list DTOs lack `@IsInt/@Min/@Max` decorators (service `parseCursorPagination` enforces bounds).
- Missing business modules: Quality, Finance/Costing, Analytics/AI, Transportation/Delivery (see `docs/backend/MASTER_BACKEND_GAP_AUDIT.md`).
- Warehouse Transfers / Organization Admin are explicitly unauthorized/blocked (`wip-unauthorized`), not part of current backend surface.
