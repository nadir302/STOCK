# Phase 1A - DTO / Validation Audit (HISTORICAL SNAPSHOT)

Generated: 2026-12-21 (backend-finish @ 8820caa)

> **Historical snapshot (pre-hardening):** This document records the Phase 1A audit state at commit `8820caa`. It is **not** the final backend status. Many findings here were addressed by later slices (DTO wiring, validation, security matrix, transfer/admin/costing/reporting implementation). For final validated status use `docs/backend/TESTING_AND_VALIDATION_REPORT.md`, `docs/backend/MASTER_BACKEND_COMPLETION_REPORT.md`, and `docs/api/openapi.json`.

## Global validation
- `apps/api/src/configure-app.ts`: `ValidationPipe({ transform: true, whitelist: false, forbidUnknownValues: false })`
- Global HTTP exception filter maps validation/AppError to standard envelope (`requestId` server-generated).
- Unknown-property rejection: NOT enabled globally.
- Type/shape validation: only where DTO metatype + class-validator decorators are applied AND pipe validates it.

## Endpoint inventory (summary)

| Endpoint | Body DTO | Query DTO | Validation | Unknown props | Risk | Notes |
|---|---|---|---|---|---|---|
| POST /auth/login | LoginDto (typed) | - | DTO decorators (class-validator) | not rejected (whitelist false) | Medium | Has DTO; password/slug/email validated by DTO/service |
| POST /auth/logout | none | - | auth + idempotency key only | n/a | Low | No body |
| GET /auth/me | - | - | auth | n/a | Low | Read |
| GET /health | - | - | none (public) | n/a | Low | Public health |
| GET/POST /units,/categories,/products | any | none | service-level required* helpers | accepted (no DTO) | High (writes) | DTO files exist but NOT wired in controller |
| GET /products/:id | - | - | service UUID check | n/a | Low | |
| GET/POST /warehouses,/locations GET /warehouses/:id | any | none | service-level | accepted | High (writes) | DTO files exist but NOT wired |
| GET /inventory/balances/movements/reservations | - | typed DTOs wired | DTO + service parseCursorPagination | query unknowns not rejected | Medium | limit lacks @Min/@Max decorator; service enforces bounds |
| POST /inventory/movements/post,/reservations,/reservations/consume,/reservations/release | any | - | service-level required* + DB | accepted | High | money/qty decimal strings validated in service |
| GET /inventory/lots/:lotId/genealogy | - | - | service requiredUuid + tenant 404 | n/a | Medium | New endpoint |
| GET /inventory/reconciliation | - | - | auth/perm | n/a | Low | |
| Manufacturing GET boms/orders | - | typed DTOs wired | DTO + service pagination | not rejected | Medium | |
| Manufacturing POST boms/boms/lines/boms/activate/orders/orders/components/orders/post/orders/reverse | any | - | service-level + DB | accepted | High | No DTO classes |
| Supply-chain GET suppliers/purchase-orders/goods-receipts/customers/sales-orders/sales-shipments/customer-returns/supplier-returns | - | any | service parseCursorPagination only | accepted | Medium | query DTO missing |
| Supply-chain POST (all 28 write endpoints) | any | - | service-level required* + DB functions | accepted | High | includes PO/GRN/sales/shipments/returns/reversals |

## Existing DTO files (not fully wired)
- catalog/dto/create-{unit,category,product}.dto.ts — exist, not used by controller
- warehouses/dto/create-{warehouse,location}.dto.ts — exist, not used by controller
- inventory/dto/list-queries.dto.ts — wired
- operations/dto/list-queries.dto.ts — wired (manufacturing)
- auth dto exists (LoginDto) — wired

## Key findings / risks
1. **Any-body writes (High):** 40+ POST endpoints accept `body: any`; unknown fields accepted silently; validation relies on service helpers/DB. No controller-level schema contract.
2. **Global whitelist off:** cannot safely enable forbidNonWhitelisted globally without metatypes/compatible DTOs for all routes.
3. **DTO mismatch:** catalog/warehouse DTOs exist but controllers ignore them (dead/ misleading).
4. **Query DTO gaps:** supply-chain list endpoints take `query?: any` (service still validates cursor/limit).
5. **Limit validation:** List DTOs use Type/Transform but no @IsInt/@Min(1)/@Max(200); service enforces bounds (defense exists).
6. **Idempotency:** domain POSTs use @IdempotencyKey() decorator (enforced). Login/logout do not (by design). No per-operation payload schema registry beyond hash.
7. **Pagination:** cursor-paginated endpoints return `{items,nextCursor}` (inventory/manufacturing/supply-chain). Catalog/warehouses/health/auth return non-paginated shapes (arrays/objects) — change would be breaking.

## Recommended safe Phase 1A implementation order
1. Wire existing catalog/warehouse DTOs into controllers (low-risk, DTOs already exist) + add forbidNonWhitelisted at route-level or via DTO validation with global pipe change only after confirming.
2. Add supply-chain list query DTO (cursor/limit) and wire.
3. Add small write DTOs for highest-risk endpoints (inventory movement/reservation, PO/GRN/sales/shipment/return commands) using existing service field names.
4. Consider enabling `whitelist:true` globally only after all typed-body routes verified; otherwise use per-handler `@UsePipes(new ValidationPipe({whitelist:true, forbidNonWhitelisted:true, transform:true}))` for DTO-backed endpoints.
5. Add tests per changed endpoint.
