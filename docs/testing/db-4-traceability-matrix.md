# DB-4 Traceability Matrix

Status: draft evidence for DB-4 (Purchasing / inbound supply: Suppliers, Purchase Orders, Goods Receipts). DB-3 baseline remains green.

## Runtime / evidence

- Fresh-chain integration source of truth: `stockflow_test` rebuilt by `node scripts/prepare-test-db.mjs` and migrated DB-0..DB-4 as owner.
- Integration suites run as `stockflow_runtime` (least-privilege). Owner role used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261216165634_db4_purchasing_inbound/migration.sql` (additive; DB-3 objects not redefined except additive audit/idempotency extensions).

## Matrix

| Requirement / invariant | Implementation (DB) | Test(s) | Result |
|---|---|---|---|
| Supplier create/update/status; inactive supplier blocks new PO creation (D13) | `create_supplier`, `update_supplier`, `create_purchase_order` supplier_inactive check | `db4-purchasing.integration-spec.ts` "supplier create/update/status..." | PASS |
| PO lifecycle DRAFT->PENDING_APPROVAL->APPROVED + reject returns to DRAFT (D3), no REJECTED status | `submit/approve/reject_purchase_order`, PO guard trigger | `db4-purchasing.integration-spec.ts` "PO lifecycle..." | PASS |
| SoD approval_separation_of_duties (PO approve/reject) | `approve_purchase_order`/PO guard | same as above (self-approve rejected) | PASS |
| PO cancel rules (DRAFT/PENDING_APPROVAL/APPROVED allowed; blocked after posted receipt / invalid states) | `cancel_purchase_order` | "cancel rules..." | PASS |
| Receipt create/add-line/record/submit flow | `create_goods_receipt`, `record_goods_receipt_line`, `submit_goods_receipt` (audit-only, D5/DEF-24) | happy path / idempotency tests | PASS |
| post_goods_receipt happy path + partial receipts + PO status recompute (PARTIALLY_RECEIVED/RECEIVED) | `post_goods_receipt` wrapper + balance delta/movement insert | "post_goods_receipt happy path..." | PASS |
| Over-receipt blocked (po_over_receipt) + tolerance allows controlled over-receipt (D4/D8) | `post_goods_receipt` + line CHECKs | happy path (over-receipt) + "DEF-15... D8 tolerance..." | PASS |
| Inactive supplier does NOT block receiving against already-APPROVED PO (D13) | no supplier-active check in post path; PO status check only | "post_goods_receipt happy path..." (supplier deactivated after approval) | PASS |
| DEF-15 inactive_placement (inactive destination/location/product) | `post_goods_receipt` checks | "DEF-15 inactive_placement..." | PASS |
| D7 lot/serial resolve/create in wrapper; DEF-16 serial transitions; GoodsReceiptLineSerial links | `post_goods_receipt` auto-create/resolve lot+serial, `stockflow.serial_transition` GUC, serial count check | "D7/D11 lot+serial tracked receipt..." | PASS |
| D6 whole-receipt idempotency replay same key/payload; different payload -> idempotency_payload_mismatch; operation namespace barrier vs post_movement | `inventory_idempotency_claim/complete`, operation=`post_goods_receipt`, per-line legNo | "D6 idempotency..." | PASS |
| D9/D16 reverse_goods_receipt atomicity on non-reversible line; full rollback (receipt stays POSTED, receivedQuantity unchanged) | `reverse_goods_receipt` wrapper + `inventory_reverse_movement_core` | "D9 atomicity..." | PASS |
| D9/D16 reverse decrements receivedQuantity, recomputes PO status, sets REVERSED; replay same key; receipt_already_reversed on new key | `reverse_goods_receipt` | "D9/D16 reverse_goods_receipt..." | PASS |
| D17 re-receipt allowed under new receipt after reversal; same receipt id terminal | normal post path after reversal; receipt_already_reversed guard | "D9/D16 reverse_goods_receipt..." (re-receipt) | PASS |
| D18 receipt_immutable on POSTED/REVERSED (header+lines; owner-path guard 23514); runtime gets 42501 | `purchasing_guard_goods_receipt` / `purchasing_guard_goods_receipt_line` triggers | "D18 receipt_immutable..." | PASS |
| Six purchasing permissions + direct-write 42501 denied on new tables | REVOKE/GRANT + permission checks | "direct table DML..." and denial tests | PASS |
| Audit events purchasing.* emitted; inventory_audit_allowed_keys() == TS AUDIT_METADATA_ALLOWED_KEYS | `append_inventory_audit` calls + allow-list extension | "purchasing audit events..." + DB-3b property parity test (regression) | PASS |
| Cross-org / INVITED / SUSPENDED / inactive-org denied with zero side effects | permission/org/actor guards | "cross-org / INVITED / SUSPENDED..." and representative denial test | PASS |
| Reconciliation zero drift after mixed purchasing+inventory run | DB-3 reconcile + posting path | "mixed purchasing+inventory property..." | PASS |
| DB-3 regression (18 suites / 126 tests) + unit (12/3) | unchanged | full `pnpm verify` (see test report) | PASS |

## Notes / limits

- `post_goods_receipt` / `reverse_goods_receipt` compose DB-3 internal helpers (not public post/reverse functions) to preserve D6/D16 operation namespace barrier (see design additive note (a)).
- D9 atomicity test uses a pre-reversed underlying movement (owner-path setup) to force a non-reversible line; this proves whole-wrapper rollback. A serial-consumed case is an equivalent non-reversible class but was not used as the fixture due DB-3 serial transition state-machine constraints.
- Denial coverage is representative across function families (not an exhaustive Cartesian product of every public function x every denial state); guards share the same helper pattern.
