# SECURITY AUDIT (final snapshot)

**Date:** 2026-12-22  | **Branch:** backend-finish  | **Base HEAD:** c0020a2 + Slice E changes

## Controls verified
- AuthN: JWT access/refresh (HttpOnly refresh cookie), session revocation checks. 401 on missing/invalid token (runtime matrix).
- AuthZ: permission-guarded routes; 403 for missing permission (runtime matrix). Route audit enforces guard metadata.
- Slice E authorization: `quality.read` (list), `quality.inspect` (create inspection / record item), `quality.approve` (approve); seeded and granted to `ORG_ADMIN`. Approval SoD in DB function/trigger: approver must differ from inspection creator and every item recorder (`quality_inspection_sod_violation` -> 409 CONFLICT).
- Slice E protected data: `REVOKE ALL FROM PUBLIC` on `QualityInspection`/`InspectionItem`; `stockflow_runtime` has SELECT only; writes only through `SECURITY DEFINER` functions with pinned `search_path = pg_catalog, public`, in-DB permission/tenant/state checks; execute revoked from PUBLIC and granted only to `stockflow_runtime`.
- Tenant isolation: organizationId scoping in services/DB functions; cross-tenant access returns uniform 404 `RESOURCE_NOT_FOUND` (no existence leak) including DB tenant-not-found/23503 composite-FK cases mapped in `common/db-error.ts`. Matrix covers cross-tenant 404 and list isolation (163 routes, current baseline).
- DB privilege model: migrations REVOKE ALL FROM PUBLIC, GRANT execute/select as needed to `stockflow_runtime`; SECURITY DEFINER functions use pinned `search_path = pg_catalog, public`; DB-side permission/assert checks in functions.
- Validation: route-level strict ValidationPipe (whitelist + forbidNonWhitelisted + transform); no global pipe. Decimal strings validated; no `@IsNumber/@Min` for money/qty. Slice E DTOs reject excess fields, invalid UUID/enums, and FAILED-without-disposition / non-FAILED-with-disposition combinations.
- Idempotency: Idempotency-Key required on mutating business endpoints; DB claim/complete; payload hash + actor binding; mismatch/conflict mapped. Slice E operations added to `IdempotencyRecord_operation_check` (104 total; 3 new ops).
- Audit: Slice E decisions emit `quality.inspection.created`, `quality.inspection.item_recorded`, `quality.inspection.item_executed`, `quality.inspection.approved`; metadata allow-list extended by only 3 keys (61 total). Protected table mutations audited in DB functions.
- No secrets printed; test DB `stockflow_test` only.

## Evidence
- `s2-runtime-security-matrix.integration-spec.ts`: PASS (163 routes, 479 tests, `INTERNAL_ERROR count: 0`, Slice H baseline).
- `s1-security-route-audit.integration-spec.ts`: PASS (route audit).
- `e-quality-inspection.integration-spec.ts`: PASS (8 tests incl. permissions, protected-table privileges, SoD, cross-tenant 404, list isolation, idempotent replay/conflict).
- Full integration suite: 54 suites / 870 tests PASS, exit 0 (`--testTimeout=30000` rerun; see TESTING_AND_VALIDATION_REPORT).

## Residual risks / not proven
- No penetration test / fuzzing / SAST/DAST pipeline.
- RLS not adopted (DEF-07).
- Login throttle is burst-only; distributed slow guessing remains possible.
- Audit DB CHECK is top-level JSON key allow-list; nested sensitive payloads would require app-layer discipline (app enforces flat allow-list).
- Platform admin boundary not implemented (blocked).

## Slice H additions (transportation / delivery)
- Permissions (4, catalog total 47): `transportation.read`, `transportation.manage_fleet`, `transportation.manage_shipment`, `transportation.confirm_delivery` (seeded; granted to ORG_ADMIN).
- Routes protected by `AuthGuard + PermissionsGuard` with route-level strict ValidationPipe: 16 H routes under `/api/v1/transportation/*`.
- Tenant isolation: all DB functions enforce org membership/permission and tenant-scoped lookups; cross-tenant/missing resources map to 404 `RESOURCE_NOT_FOUND`.
- Protected tables (`Vehicle`, `Driver`, `DeliveryShipment`, `DeliveryProof`, `DeliveryException`, `ShipmentEvent`) have REVOKE ALL FROM PUBLIC and SELECT-only grants to `stockflow_runtime`; writes only via SECURITY DEFINER functions.
- Runtime security matrix covers all 16 H routes (401/403/cross-tenant/list isolation/no-resource assertions) with `INTERNAL_ERROR count: 0`.
