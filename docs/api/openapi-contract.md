# API Contract (current, verified)

## Base
- Prefix: `/api/v1`
- Auth: Bearer JWT (`Authorization: Bearer <token>`) from `POST /api/v1/auth/login`.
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
- Login/logout are not idempotency-key domain commands.

## Pagination
- Cursor-based list endpoints (inventory balances/movements/reservations, manufacturing boms/orders, supply-chain list endpoints) return:
```json
{ "items": [ ... ], "nextCursor": "<id>|null" }
```
- Query: `limit` (integer 1..200, default 50), `cursor` (UUID).
- Invalid cursor/limit: `400 VALIDATION_FAILED` (service-level parse; supply-chain lists additionally reject unknown query fields at the route DTO layer).
- Catalog/warehouse simple list endpoints (`GET /units`, `/categories`, `/products`, `/warehouses`, `/locations`) still return raw arrays. Consumer audit (2026-12-21): `apps/web` contains only package/README placeholder files and no in-repo API consumers; existing backend tests create catalog/warehouse records but do not assert a paged envelope. Decision: keep raw arrays to avoid a silent breaking contract change; pagination envelope for these routes remains a pending product decision.

## Machine-readable specification
- OpenAPI 3.0.3: `docs/api/openapi.json` (73 operations, generated from controller/DTO metadata).
- Regenerate from `apps/api`: `node scripts/generate-openapi.mjs` (or `pnpm openapi:generate`).
- Drift guard: `apps/api/test/openapi-contract.integration-spec.ts` compares spec paths/methods against registered NestJS routes and checks key DTO/idempotency/auth metadata.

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
