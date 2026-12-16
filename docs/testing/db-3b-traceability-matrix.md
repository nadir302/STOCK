# DB-3b Traceability Matrix

Status: draft evidence for DB-3b (adjustments, inventory counts, transfer discrepancies). DB-3a remains the accepted baseline.

## Runtime / evidence

- Fresh-chain integration source of truth: `stockflow_test` rebuilt by `node scripts/prepare-test-db.mjs` and migrated DB-0..DB-3b as owner.
- Integration suites run as `stockflow_runtime` (least-privilege). Owner role used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261216134318_db3b_adjustments_counts_discrepancies/migration.sql` (additive; no DB-3a object redefinition beyond additive extensions).

## Matrix

| Requirement / invariant | Implementation (DB) | Test(s) | Result |
|---|---|---|---|
| D25 adjustment below reserved/quarantined (after lock, before UPDATE); zero side effects | `post_stock_adjustment` (balance lock + D25 checks) + `inventory_apply_movement` | `db3b-adjustments.integration-spec.ts` "negative ON_HAND... D25 blocks reserved violation..." / "negative QUARANTINED..." | PASS |
| Adjustment sign-by-side; quantity = abs(delta); positive ON_HAND/QUARANTINED; negative ON_HAND/QUARANTINED | `post_stock_adjustment` + `inventory_apply_movement` + `validate_movement_shape` | `db3b-adjustments.integration-spec.ts` positive ON_HAND, positive QUARANTINED, negative ON_HAND, negative QUARANTINED cases | PASS |
| Adjustment workflow create->submit->approve->post; movementId once; postedMovementId set | `create/submit/approve/post_stock_adjustment`, `StockAdjustment_postedMovement_uq` | `db3b-adjustments.integration-spec.ts` first case + double-post rejection | PASS |
| Adjustment SoD (approve/reject cannot be creator) | `approve/reject_stock_adjustment`, `enforce_approval_separation` | `db3b-adjustments.integration-spec.ts` SoD case | PASS |
| Adjustment audit events created/submitted/approved/rejected/posted | `append_inventory_audit` calls in adjustment functions | `db3b-adjustments.integration-spec.ts` audit assertion | PASS |
| Reversal exclusion for adjustment-linked movements (23514 reversal_not_allowed_for_movement_type) | `validate_movement_shape` + `inventory_reverse_movement_core` (linked-id guard first) | `db3b-adjustments.integration-spec.ts` reversal case; `db3b-discrepancies.integration-spec.ts` write-off reversal case | PASS |
| Adjustment permissions + direct-write denial | `inventory.adjust` / `inventory.approve_adjustment` + REVOKE table DML | `db3b-adjustments.integration-spec.ts` permission/direct-write case; `db3b-reconciliation-property.integration-spec.ts` | PASS |
| Count variance = counted - (snapshot + effects in (snapshotAt,countedAt]); countedAt server-set on record/recount | `record_inventory_count_line` trigger + `post_inventory_count` | `db3b-counts.integration-spec.ts` variance/boundary/recount case | PASS |
| Count post-posting invariant (counted + effects after countedAt excluding own adjustments) | `post_inventory_count` invariant check (55000 count_invariant_violation) | `db3b-counts.integration-spec.ts` variance case (passes invariant) | PASS |
| Count variance below reserved rejected (23514) | `post_inventory_count` D25-style check | `db3b-counts.integration-spec.ts` reserved case | PASS |
| Count SoD (approver != creator) | `approve_inventory_count` + SoD trigger | `db3b-counts.integration-spec.ts` SoD assertion | PASS |
| Zero-variance line posts no movement; double-post rejected | `post_inventory_count` | `db3b-counts.integration-spec.ts` zero-variance case | PASS |
| Serial count variance rejected (23514 serial_count_variance_requires_adjustment) | `post_inventory_count` serial guard (shape/transition path) | `db3b-counts.integration-spec.ts` serial case | PASS (constraint raised) |
| Count permissions + direct-write denial | `inventory.count` / `inventory.approve_adjustment` + REVOKE table DML | `db3b-counts.integration-spec.ts` direct-write; property spec | PASS |
| Discrepancy create->decide->resolve (RETURN) increments resolvedQuantity; RESOLVED when equal | `create/decide/resolve_transfer_discrepancy` | `db3b-discrepancies.integration-spec.ts` RETURN case | PASS |
| A5 return destination: default original source; explicit ACTIVE same-source-warehouse dest allowed when original inactive | `resolve_transfer_discrepancy` destination checks | `db3b-discrepancies.integration-spec.ts` A5 case | PASS |
| TRANSFER_WRITE_OFF no balance effect; reason mandatory; reversal excluded | `resolve_transfer_discrepancy` + `inventory_reverse_movement_core` | `db3b-discrepancies.integration-spec.ts` write-off case | PASS |
| Discrepancy cancel only when residue=0 and OPEN; SoD on decide | `cancel/decide_transfer_discrepancy` | `db3b-discrepancies.integration-spec.ts` cancel/SoD case | PASS |
| Discrepancy permissions + direct-write denial | `inventory.create_movement` / `inventory.approve_adjustment` + REVOKE table DML | `db3b-discrepancies.integration-spec.ts` direct-write case | PASS |
| DB-3b audit metadata allow-list parity (DB == TS) | `inventory_audit_allowed_keys()` + `AUDIT_METADATA_ALLOWED_KEYS` | `db3b-reconciliation-property.integration-spec.ts` set-equality | PASS |
| Internal helpers not executable by runtime; public functions executable; no table DML | REVOKE/GRANT block | `db3b-reconciliation-property.integration-spec.ts` | PASS |
| Inactive-org / suspended actor denied for new public functions (zero side effects) | `inventory_assert_org_active` / permission guards | `db3b-reconciliation-property.integration-spec.ts` | PASS |
| Mixed-operation property run (adjustments + movements) => zero reconciliation drift | all posting functions + `reconcile_stock_balances` | `db3b-reconciliation-property.integration-spec.ts` 200-op property run | PASS |
| DB-3a regression (all DB-3a suites) | unchanged DB-3a behavior + additive extensions | full `pnpm test:integration` (includes db3a-*) | PASS (18 suites / 126 tests total) |

## Notes / limits

- Count concurrency (committed-first/later-blocks) and QUARANTINE_HOLD/other-key-lot ignored cases are covered by design/SQL structure but not all separately named as standalone stress tests in this pass; property/reconciliation and variance cases exercise the core invariant.
- `resolve_transfer_discrepancy` uses transfer residue by group/product/lot (TRANSFER_OUT minus IN/RETURN/WRITE_OFF); serial A6 transitions are enforced by movement-shape/serial-transition rules when serialIds are present (serial-specific discrepancy scenario not added as a dedicated fixture in this pass).
- Migration was iterated on fresh `stockflow_test` only until green; dev DB was not touched before verification.
