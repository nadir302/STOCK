# SECURITY AUDIT (final snapshot)

**Date:** 2026-12-21  | **Branch:** backend-finish  | **HEAD:** 6056291

## Controls verified
- AuthN: JWT access/refresh (HttpOnly refresh cookie), session revocation checks. 401 on missing/invalid token (runtime matrix).
- AuthZ: permission-guarded routes; 403 for missing permission (runtime matrix). Route audit enforces guard metadata.
- Tenant isolation: organizationId scoping in services/DB functions; cross-tenant access returns uniform 404 `RESOURCE_NOT_FOUND` (no existence leak) including DB tenant-not-found/23503 composite-FK cases mapped in `common/db-error.ts`. Matrix covers cross-tenant 404.
- DB privilege model: migrations REVOKE ALL FROM PUBLIC, GRANT execute/select as needed to `stockflow_runtime`; SECURITY DEFINER functions use pinned `search_path = pg_catalog, public`; DB-side permission/assert checks in functions.
- Validation: route-level strict ValidationPipe (whitelist + forbidNonWhitelisted + transform); no global pipe. Decimal strings validated; no `@IsNumber/@Min` for money/qty.
- Idempotency: Idempotency-Key required on mutating business endpoints; DB claim/complete; payload hash + actor binding; mismatch/conflict mapped.
- No secrets printed; test DB `stockflow_test` only.

## Evidence
- `s2-runtime-security-matrix.integration-spec.ts`: PASS (141 routes).
- `s1-security-route-audit.integration-spec.ts`: PASS.
- Full integration suite: 51 suites / 378 tests PASS.

## Residual risks / not proven
- No penetration test / fuzzing / SAST/DAST pipeline.
- RLS not adopted (DEF-07).
- Login throttle is burst-only; distributed slow guessing remains possible.
- Audit DB CHECK is top-level JSON key allow-list; nested sensitive payloads would require app-layer discipline (app enforces flat allow-list).
- Platform admin boundary not implemented (blocked).
