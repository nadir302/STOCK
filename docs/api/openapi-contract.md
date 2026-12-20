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
- Invalid cursor/limit: `400 VALIDATION_FAILED`.
- Catalog/warehouse simple list endpoints currently return arrays (no cursor pagination yet) — contract decision pending.

## Known S1 gaps
- Many controllers accept `any` bodies; validation is enforced in services/DTOs inconsistently. Global ValidationPipe whitelist is not enabled (would break untyped DTO routes).
- OpenAPI machine-readable spec not generated.
