# StockFlow 360 - Backend API Contract

**Date:** 2026-12-22 (reconciled through Slice E)  
**Canonical machine-readable spec:** `docs/api/openapi.json` (OpenAPI 3.0.3, **187 operations, 107 component schemas**).  
Regenerate with `cd apps/api && node scripts/generate-openapi.mjs`; drift test `apps/api/test/openapi-contract.integration-spec.ts` asserts the spec matches registered NestJS route metadata.

## Base & authentication

- Base path: `/api/v1`; JSON request/response.
- `Authorization: Bearer <JWT>` from `POST /api/v1/auth/login`.
- Public/unauthenticated routes: `GET /api/v1/health`, `POST /api/v1/auth/login` (rate-limited; 429 + `Retry-After` on throttle), `POST /api/v1/auth/register` (self-service registration: creates a new organization, its `ORG_ADMIN` role, the 7 default workspace roles (`MANAGER`, `MAGASINIER`, `ACHETEUR`, `COMMERCIAL`, `PRODUCTION_QUALITE`, `VIEWER`, `INVOICE_APPROVER`) and an active user, then returns a login session; rate-limited; no idempotency-key), `POST /api/v1/admin/invitations/accept` (token-based invitation acceptance; idempotency-key required).
- Authenticated self routes: `GET /api/v1/auth/me`, `POST /api/v1/auth/logout`.
- Business/admin routes require `AuthGuard` + `PermissionsGuard` with catalog permission codes (see OpenAPI / route metadata).

## Standard headers

| Header | Direction | Rule |
|---|---|---|
| `Authorization: Bearer <token>` | Request | Required on protected routes. Invalid/revoked/inactive token => `401` (`INVALID_TOKEN`/`UNAUTHORIZED`). |
| `Idempotency-Key` | Request | Required on business mutating POST endpoints (except `/auth/login`, `/auth/logout`, `/auth/register`). Value: `1..128` chars `[A-Za-z0-9:_\-.]`. Missing => `400 IDEMPOTENCY_KEY_REQUIRED`; invalid => `400 IDEMPOTENCY_KEY_INVALID`. |
| `X-Request-Id` | Response | Server-generated UUID on every response; client-supplied value is ignored/not trusted. |
| `Retry-After` | Response | Present on `429 RATE_LIMITED` (login throttle). |

## Error envelope

```json
{
  "error": {
    "code": "STRING_CODE",
    "message": "Human-readable message",
    "requestId": "<server-generated-uuid>",
    "details": { "field": "..." }
  }
}
```

- `400 VALIDATION_FAILED` (DTO/query validation, invalid UUID/enum/decimal, invalid/missing idempotency key where required).
- `400 BAD_REQUEST` / domain-mapped 4xx for safe DB/business guard errors.
- `401 UNAUTHORIZED` / `401 INVALID_TOKEN`; `403 FORBIDDEN`.
- `404 RESOURCE_NOT_FOUND` (uniform, including cross-tenant missing resources; no existence leak).
- `409 CONFLICT` / `409 INVALID_STATE_TRANSITION` / `409 IDEMPOTENCY_PAYLOAD_MISMATCH` / `409 IDEMPOTENCY_ACTOR_MISMATCH` / `409 IDEMPOTENCY_IN_PROGRESS` (as applicable).
- `429 RATE_LIMITED`; `503 SERVICE_UNAVAILABLE`; `500 INTERNAL_ERROR` (no SQL/stack/constraint details).

## Validation rules

- Route-level `ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })` on controller write DTOs / validated query DTOs. Unknown fields are rejected (`400 VALIDATION_FAILED`).
- Quantities/money are **decimal strings** (no JS float), positive/non-negative per field, max 12 integer + 6 fractional digits, no exponent, matching PostgreSQL `Decimal(18,6)`.
- IDs are UUIDs; enums match Prisma/DB enums.
- Global pipe remains non-strict by design (`whitelist: false`); do not enable global strict mode without compatibility audit.

## Pagination / list contracts

- Cursor-paginated endpoints (where implemented) return: `{ "items": [ ... ], "nextCursor": "<uuid>|null" }` with query `limit` integer `1..200` (default 50) and `cursor` UUID. Invalid => `400 VALIDATION_FAILED`.
- Catalog/warehouse list endpoints preserve compatibility: when no pagination/filter params are supplied, responses remain raw JSON arrays; when `cursor/limit` (and supported filters) are supplied, response uses the paginated envelope.

## Idempotency semantics

- Namespace: `(organizationId, operation, idempotencyKey)`; same key on a different operation is a fresh claim.
- Same key + same actor + same normalized payload => replay of original response id/reference.
- Same key + different payload => `409 IDEMPOTENCY_PAYLOAD_MISMATCH`.
- Same key + different actor => `409 IDEMPOTENCY_ACTOR_MISMATCH`.
- Failed validation/business transaction rolls back claim (key not burned). See `docs/backend/IDEMPOTENCY_AUDIT.md`.

## Endpoint inventory (187 routes)

| Group | Count | Routes (summary) |
|---|---:|---|
| Health | 1 | `GET /health` |
| Auth | 4 | `POST /auth/login`, `POST /auth/register`, `POST /auth/logout`, `GET /auth/me` |
| Admin (tenant-scoped) | 16 | audit-logs, invitations list/revoke, roles list/create/update/delete/permissions grant-revoke, users list/get/invite/deactivate/reactivate/roles assign-remove |
| Invitation accept | 1 | `POST /admin/invitations/accept` |
| Catalog | 11 | units/categories/products create+list(+update where implemented), product get/archive/update |
| Warehouses | 12 | warehouses list/create/get/update/archive, locations list/create/update/archive, zones list/create/update |
| Inventory | 29 | balances/movements/reservations/reconciliation/traceability/lot+serial genealogy; movement post/reverse/transfer-group reverse; reservations create/consume/release/expire; adjustments create/submit/approve/reject/post; counts create/lines/record/submit/approve/post; transfer-discrepancies create/approve/cancel/resolve |
| Manufacturing | 10 | BOMs list/create/lines/activate/archive; production orders list/create/components/post/reverse |
| Supply chain | 43 | suppliers/customers create+list; purchase orders (+lines/submit/approve/reject/cancel); goods receipts (+lines/submit/post/reverse); sales orders (+submit/approve/reject/cancel); sales shipments (+lines/submit/post/reverse); customer returns (+lines/submit/post/reverse); supplier returns (+lines/submit/post/reverse); customer return dispositions create/approve (`returns.manage_customer_return`) |
| Quality inspection | 4 | `GET /quality-inspections` (`quality.read`), `POST /quality-inspections` (`quality.inspect`), `POST /quality-inspections/items` (`quality.inspect`), `POST /quality-inspections/approve` (`quality.approve`) - all mutating routes idempotent |
| Reports (read-only) | 9 | inventory-valuation, movement-history, low-stock, stock-by-warehouse-lot, expiring-lots, production-consumption-variance, transfer-discrepancies, returns-summary, supplier-performance (`reports.read`) |
| Transfers | 8 | transfer-orders list/create/get/lines/approve/cancel/dispatch/receive |
| Transportation / delivery | 16 | `GET/POST /transportation/vehicles`, `GET /transportation/vehicles/:id`, `POST /transportation/vehicles/:id/update`, `GET/POST /transportation/drivers`, `GET /transportation/drivers/:id`, `POST /transportation/drivers/:id/update`, `GET/POST /transportation/shipments`, `GET /transportation/shipments/:id`, `POST /transportation/shipments/:id/dispatch`, `POST .../report-exception`, `POST .../resolve-exception`, `POST .../confirm-delivery`, `POST .../cancel` (`transportation.read/manage_fleet/manage_shipment/confirm_delivery`; mutating routes idempotent) |

Total: **187** operations. For exact method/path/request/response schemas, use `docs/api/openapi.json` (authoritative).
