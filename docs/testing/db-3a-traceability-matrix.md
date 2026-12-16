# DB-3a Traceability Matrix

- Date: 2026-12-16
- Scope: DB-3a inventory ledger core only (no DB-3b adjustments/counts/discrepancies)
- Migration: `apps/api/prisma/migrations/20261216071026_db3a_inventory_ledger_core/migration.sql`
- Final verify command: `pnpm verify`
- Final verify result: PASS (exit 0) - unit 12/12, integration 107/107 across 14 suites, build PASS
- Fresh-chain proof: `pnpm test:integration` recreates `stockflow_test` from `template0` and applies all 4 migrations as owner before tests run as `stockflow_runtime`.

| Area / condition | Evidence (file / test) | Result |
|---|---|---|
| DB-3a migration applied on fresh chain | `db3a-ledger.integration-spec.ts` - `records the DB-3a migration as applied`; prepare-test-db output shows all 4 migrations applied | PASS |
| Per-type delta matrix (receipt/hold/release/issue/production/transfer/reversal, quarantine variants) matches stored balance and rebuild | `db3a-ledger.integration-spec.ts` - `per-type delta matrix matches stock_balance_available and stock_rebuild_expected` | PASS |
| Quarantine invariants / balance CHECKs / direct-to-quarantined reserve blocked | `db3a-ledger.integration-spec.ts` - `enforces quarantine invariants and balance CHECKs` | PASS |
| Structural integrity, partial uniques, tracking, movement shape, append-only, server occurredAt | `db3a-ledger.integration-spec.ts` - `enforces structural integrity, partial uniques, tracking rules, shape and append-only` | PASS |
| Reversal rules, serial guards, transfer undo atomicity, residue restore | `db3a-ledger.integration-spec.ts` - `enforces reversal rules, serial guards and transfer undo atomicity` | PASS |
| Idempotency same-key replay, payload mismatch, 10 concurrent same-key, 10 concurrent different-payload races | `db3a-ledger.integration-spec.ts` - `enforces idempotency semantics including concurrent same-key and payload-mismatch races` | PASS |
| `post_production` payload validation (empty arrays, missing fields, unknown fields, duplicate consumption key, negative/non-numeric quantity, null, missing top-level) | `db3a-ledger.integration-spec.ts` - `enforces post_production payload validation` | PASS |
| (a) `inventory_has_permission` / `inventory_assert_permission` exercised via runtime public calls and owner-direct checks; runtime direct helper EXECUTE denied | `db3a-permissions-privileges.integration-spec.ts` - `exercises inventory permission helpers...` | PASS |
| (d) actor another org / INVITED / SUSPENDED / inactive org denied for every public function; missing permission denied; zero side effects (movements/reservations/events/idempotency/audit) | `db3a-permissions-privileges.integration-spec.ts` - `exercises inventory permission helpers...` (8 public functions x denial cases) | PASS |
| Runtime DML denials and table/view/function privilege matrix; PUBLIC execute absent; search_path pinned; definer/invoker split; runtime EXECUTE only public set + `product_has_stock_evidence` | `db3a-permissions-privileges.integration-spec.ts` - `enforces runtime DML denials and the DB-3a privilege/function matrix` | PASS |
| DEF-14 (named): balance-evidence locks product identity; SKU immutable; evidence-free editable; runtime helper EXECUTE; concurrent receipt-vs-identity-change serialized with pg_locks wait proof | `db3a-permissions-privileges.integration-spec.ts` - `DEF-14: product_has_stock_evidence locks identity and serializes with first receipt` | PASS |
| DEF-15 (named): inactive product/destination rejects increasing delta; issue from inactive source allowed; reversal exempt; production inactive rejected; consume inactive rejected; ACTIVE happy path | `db3a-permissions-privileges.integration-spec.ts` - `DEF-15...` and `DEF-15 consume rejects inactive product` | PASS |
| DEF-16 (named): serial default RECEIVED; non-RECEIVED insert rejected; identity immutable; owner direct status update without flag rejected; runtime UPDATE denied; legal posting transition; illegal transition rejected | `db3a-permissions-privileges.integration-spec.ts` - `DEF-16: serial transitions...` | PASS |
| DEF-17 (named): runtime SELECT allowed on trigger/helper-read tables | `db3a-permissions-privileges.integration-spec.ts` - `DEF-17: runtime can SELECT all trigger/helper-read tables (no DML)` | PASS |
| DEF-18 (named): pre-evidence placement allowed; post-evidence/zero-balance locked; StorageLocation placement locked; concurrent posting-vs-placement race with pg_locks wait proof | `db3a-permissions-privileges.integration-spec.ts` - `DEF-18: warehouse/location placement locked...` | PASS |
| Audit allow-list parity (DB helper == TS `AUDIT_METADATA_ALLOWED_KEYS` as set) | `db3a-permissions-privileges.integration-spec.ts` - `audit allow-list parity...` | PASS |
| Serial transit A6: TRANSFER_OUT -> IN_TRANSIT, no dest balance, transit view residue, TRANSFER_IN -> IN_STOCK, invalid transition rejected, cancel dispatch restores IN_STOCK, PRODUCTION_CONSUMPTION treated as ISSUE (IN_STOCK->ISSUED) | `db3a-permissions-privileges.integration-spec.ts` - `serial transit A6...` | PASS |
| A4: lot-tracked receipt in same transaction (lot insert before posting) succeeds; failed tx leaves no movement/balance/idempotency; pre-committed zero-stock lot reusable | `db3a-permissions-privileges.integration-spec.ts` - `A4: lot-tracked receipt...` | PASS |
| Reservation lifecycle/partial+full consume/release/events/signs/append-only/SUM(events)=reserved per key + per reservation | `db3a-reservations.integration-spec.ts` - `manages reservation lifecycle...` | PASS |
| Available/quarantine enforcement, validation constraints, lot-tracked reservation rules | `db3a-reservations.integration-spec.ts` - `enforces available and quarantine rules...` | PASS |
| Expire sweep with fresh key per run, stored count on same-key retry (no rescan), partial-consumption expiry, EXPIRED events/audit | `db3a-reservations.integration-spec.ts` - `expires due reservations...` | PASS |
| Lazy expiry on create and on ISSUE; lazy-expiry audit operation; two concurrent lazy-expiry callers produce exactly one EXPIRED event | `db3a-reservations.integration-spec.ts` - `lazily expires due reservations...` | PASS |
| Double-consume race, consume-vs-expire race, reserve-vs-issue race | `db3a-reservations.integration-spec.ts` - `serializes double consume, consume vs expire, and reserve vs issue races safely` | PASS |
| 50 concurrent issues of 1 against onHand 30 => 30 succeed, 20 insufficient_available_stock, final onHand 0, zero drift | `db3a-concurrency-property.integration-spec.ts` - `50 concurrent issues...` | PASS |
| 20 concurrent first receipts one key => one balance row, summed qty, zero drift | `db3a-concurrency-property.integration-spec.ts` - `20 concurrent first receipts...` | PASS |
| Opposite-order transfers A<->B 20 pairs: no deadlock, conserved balances, pg_locks wait proof | `db3a-concurrency-property.integration-spec.ts` - `opposite-order transfers...` | PASS |
| Seeded RNG property run >=500 mixed valid 3a ops: zero reconciliation drift, no negative transit residue, reservation invariant holds, owner tamper detected then restored | `db3a-concurrency-property.integration-spec.ts` - `seeded RNG property run...` | PASS |
| Rollback/definer boundary: direct DML denied; failed tx leaves no movement/balance/event/idempotency/audit | `db3a-concurrency-property.integration-spec.ts` - `rollback/definer boundary...` | PASS |
| Design note: PRODUCTION_CONSUMPTION treated as ISSUE for serial transitions | `docs/database/db-3-design-proposal.md` section 13 | PASS |
| Design note: expire sweep requires fresh idempotency key per run | `docs/database/db-3-design-proposal.md` section 7 | PASS |

## Not in scope (DB-3b)

- Adjustments, inventory counts, transfer discrepancies, TRANSFER_RETURN/TRANSFER_WRITE_OFF resolution, LOST/SCRAPPED serial terminality beyond existing rules, adjustment/count/discrepancy permissions and audit events.
- Transfer residue resolution remains unresolvable until DB-3b (limitation recorded).
