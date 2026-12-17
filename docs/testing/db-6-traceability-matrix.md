# DB-6 Traceability Matrix

## Scope
DB-6 Manufacturing: BOM, production order, posting via DB-3 `post_production`, reversal via DB-3 `inventory_reverse_movement_core`, idempotency, audit, permissions, guards, reconciliation.

## Matrix

| Requirement / invariant | Implementation evidence | Test evidence |
|---|---|---|
| D1 BOM lifecycle DRAFT/ACTIVE/ARCHIVED, unique bomNumber, version per product, outputQuantity>0 | `BillOfMaterial` table + CHECKs + partial unique `BillOfMaterial_active_product_uq`; `create/activate/archive_bill_of_material`; `manufacturing_guard_bom/_line` | DB-6 test 1 |
| D1 BOM line integrity (no self ref, no duplicate component/line, active component, DRAFT-only edits) | FK/CHECK/unique constraints; `add_bill_of_material_line`; guard trigger | DB-6 test 1 |
| D2 Production order DRAFT from ACTIVE BOM, immutable identity/output snapshot | `create_production_order` copies BOM product/outputQuantity; guard `manufacturing_guard_production_order`; unique orderNumber/productionGroupId | DB-6 tests 2,3,7 |
| D3 Component fidelity to BOM (complete set, exact quantity/product) | `record_production_component` validates BOM line; `post_production_order` checks full BOM coverage and no extra components | DB-6 tests 2,6 |
| D4 Lot rules + output lot auto-create/validation | component lot checks in record/post; output lot auto-create `PRD-<orderId12>` or validate existing; `lot_not_found/required/not_allowed` | DB-6 tests 2,4,6 |
| D5 Serial rules (component selection, output auto-create, reversal restore) | serial count/status/lot/product checks; output serial `SN-MO-<orderId8>-<n>` RECEIVED then DB-3 transition; DB-3 R5 reversal | DB-6 tests 2,5,8 |
| D6 Posting boundary through DB-3 `post_production` only | `post_production_order` builds consumptions/outputs, calls `post_production` with deterministic nested key, stores movement links, no direct stock DML | DB-6 tests 3,4,5,6,12 |
| D7 Permissions / dual permission | `manufacturing.read/manage_bom/manage_production` seeded + ORG_ADMIN grants; posting/reversal assert manufacturing.manage_production + inventory.create_movement | DB-6 test 9; DB-1/DB-2 baseline catalog tests |
| D8 Atomic reversal output-first then components | `reverse_production_order` locks mo+order+balance keys, reverses output leg 0 then components via `inventory_reverse_movement_core`, terminal/guarded | DB-6 tests 5,8,12 |
| D9 Locking | `manufacturing_lock_mo` (`pg_advisory_xact_lock(hashtext('mo'),...)`) before DB-3 posting/reversal; DB-3 internal locks unchanged | DB-6 test 13 (concurrency serialization) |
| D10 Idempotency claim/complete/replay/mismatch | all public DB-6 functions use `inventory_idempotency_claim/complete`; DB-6 operations added to CHECK constraint | DB-6 tests 1,3,5,13 |
| D11 Audit actions + allow-list parity | manufacturing.* actions emitted; DB-3 movement posted/reversed emitted by core; DB `inventory_audit_allowed_keys()` and TS allow-list extended | DB-6 tests 3,5,11 |
| D12 Immutability guards | 6 guard triggers for BOM/order/components/serial links; posted/reversed immutable; DRAFT-only component/serial edits | DB-6 tests 1,2,3,5 |
| D13 Tenant isolation / runtime privileges | composite FKs `(organizationId,...)`; runtime SELECT-only on 6 tables; REVOKE ALL FROM PUBLIC; EXECUTE only on 8 public functions; guards/helpers not executable | DB-6 tests 9,10 |
| DEF-14/15/18 preserved | posting uses DB-3 posting core and existing inactive-master-data / stock-evidence behavior; no stock table DML outside DB-3 | DB-6 tests 2,6,8,12,13; DB-3 regression suites in full verify |
| Reconciliation zero drift | production/reversal/failed attempts leave no stock drift | DB-6 tests 1-8,10-13 call/cover reconcile path; full suite green |

## Evidence commands
- `pnpm --filter @stockflow/api prisma:validate` PASS
- `pnpm --filter @stockflow/api typecheck` PASS
- `pnpm --filter @stockflow/api test` PASS (3/12)
- `pnpm --filter @stockflow/api test:integration` PASS (22/183)
- `pnpm verify` PASS
