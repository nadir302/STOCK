# DB-3 Design Proposal - Inventory Core (Revision 4, APPROVED WITH COUNT-BUCKET AMENDMENT)

- **Scope:** `StockBalance`, `StockMovement`, `StockMovementSerial`, `StockReservation`, `StockReservationEvent`, `StockAdjustment`, `InventoryCount`, `InventoryCountLine`, `TransferDiscrepancy`, `IdempotencyRecord`, plus DEF-14..18.
- **Process prerequisites already recorded:** migrate-diff workflow (`docs/deployment-notes.md`, `apps/api/scripts/generate-migration.mjs`, commit `5ca8aa5`); DEF-14..18 are MANDATORY DB-3 exit criteria (`docs/backlog-deferred-tests.md`).

## Revision 4 change log (revision 3 approved + one count-bucket amendment; DB-3a authorized)

| Item | Change | Sections |
|---|---|---|
| Disjoint count buckets | `InventoryCountLine.bucket` is `{UNQUARANTINED, QUARANTINED}`: regular shelf `onHand - quarantined` and `quarantined`, which sum to physical `onHand`. Variance effects are `ΔonHand - Δquarantined` and `Δquarantined`; a quarantined shortage is adjusted only through the QUARANTINED line (`ADJUSTMENT` with state `QUARANTINED`), never booked twice, and HOLD moves expectation from the shelf line to the quarantined line. Invariant, tests and 3b exit criterion updated. | 11.2, 15.6, 17.2 |
| Operational notes | `countedAt`/`occurredAt` comparisons assume a non-regressing server clock; a lot created before a failed posting remains as an unused zero-stock lot. | 8.4, 11.2, 15.14 |
| Status | Revision 3 approved with this amendment; DB-3a implementation authorized. DB-3b remains unauthorized. | 16, 17 |

## Revision 2 change log (review items 1-7)

| Item | Change | Sections |
|---|---|---|
| 1 Quarantine semantics | Quarantined is a **subset of onHand**, not a separate pool. Per-type delta matrix on all three columns; HOLD = quarantined +q only, RELEASE = quarantined -q only; receipts/returns/outputs into quarantine = onHand +q **and** quarantined +q; PRODUCTION_OUTPUT may land quarantined. Reconciliation rewritten. | 2, 3, 4, 9 |
| 2 D12 rejected | Variance = `counted - (snapshot onHand + net ledger movements since snapshotAt)`, computed under locks at posting. Movements between count and posting are no longer booked as variance. Justification + tests. | 11, 15 |
| 3 Transfer discrepancies | `TransferDiscrepancy` document + `TRANSFER_RETURN` / `TRANSFER_WRITE_OFF` movements; single-leg `TRANSFER_OUT` reversal allowed before any effective `TRANSFER_IN`; in-transit view and tests updated. | 3, 5, 10, 15 |
| 4 Reserved quantity | New append-only `StockReservationEvent` ledger; `reservedQuantity` is rebuildable (`reserved = SUM(event.quantityDelta)`). Recommend events over "projection only". | 6, 9 |
| 5 Posting functions | Every function verifies actor + organization ACTIVE and the required permission from `UserRole`/`RolePermission` **inside the database**. Adjustment/count/discrepancy state transitions are definer functions only; runtime keeps no table writes at all. Explicit protects/does-not-protect statement. | 8, 14 |
| 6 Locking | Shared advisory locks for postings, exclusive for identity/placement changes, exclusive balance-key locks; global deterministic order across products/locations; lock matrix. | 8 |
| 7 Small items | Idempotency claim via `INSERT ... ON CONFLICT DO NOTHING`; `(org, idempotencyKey, legNo)` unique on movements (superseded by A1 in revision 3: adds `operation`); reservation-on-issue reversal policy; serial-linked reversal policy; negative-adjustment-below-reserved policy; four extra test families. | 5, 6, 7, 11, 15 |
| Decisions | D1-D18 status recorded; D12 replaced by D12'; D19-D27 raised for approval. | 16 |

## Revision 3 change log (review of revision 2)

| Item | Change | Sections |
|---|---|---|
| D12' rejected | Count variance now uses a server-set `countedAt` per line; `variance = counted - (snapshot + effects in (snapshotAt, countedAt])`. Movements after `countedAt` are preserved, not booked as variance. Invariant after posting: `balance = counted + net effects after countedAt`. | 11.2, 15 |
| A1 idempotency key space | Movements unique on `(org, operation, idempotencyKey, legNo)`; `operation` column added to `StockMovement`, same key space as `IdempotencyRecord`. | 3.1, 7 |
| A2 lazy expiry | `create_stock_reservation`, `consume_stock_reservation`, and the issue paths expire due-but-unswept reservations for the affected balance key under the locks. | 6, 8.4 |
| A3 reserved projection | ISSUE-with-reservation shows `Δreserved = -q` as a projection; `StockReservationEvent` remains the authoritative record. | 3.2 |
| A4 lots before locks | Lot/serial creation precedes the shared product lock (no shared->exclusive upgrade on the same key); lock key strings are identical to the DB-2 product guard; new-lot receipt test added. | 8.4, 15 |
| A5 return destination | `TRANSFER_RETURN` accepts an optional ACTIVE destination location in the same source warehouse, so DEF-15 cannot trap in-transit residue. | 3.2, 10 |
| A6 transit and write-off statuses | `IN_TRANSIT` for dispatched serials, `LOST` for transfer write-offs; transition and reversal rules updated. | 12, 13 |
| A7 audit allow-list parity | DB helper exposes its key list; an integration test compares it with the TypeScript allow-list. | 14, 15 |
| Scope split | DB-3a (core ledger) / DB-3b (adjustments, counts, discrepancies), separate migrations, tests, reports, commits, exit criteria. | 17 |
| Decisions | D12' rejected; D19-D22, D24, D25 approved; D23, D26, D27 approved with the amendments above. | 16 |

## 0. Model in one paragraph

`onHandQuantity` is everything physically present at a balance key. `quarantinedQuantity` and `reservedQuantity` are **subsets of onHand**, never separate pools: `reserved + quarantined <= onHand`, `available = onHand - reserved - quarantined`. Three append-only ledgers exist: `StockMovement` (rebuilds onHand and quarantined), `StockReservationEvent` (rebuilds reserved), `IdempotencyRecord` (request de-duplication, plus its completion marker). `TransferDiscrepancy` is an approval document for in-transit residue, not a ledger. `StockBalance` is the maintained projection of the three, and reconciliation compares projection against ledgers for all three columns.

## ERD

```text
Organization 1─┬─ * Product ── baseUnit ──> UnitOfMeasure
               ├─ * Warehouse ── * StorageLocation ── * StockBalance
               │     (org, warehouseId, id) unique        ▲ lot FK (same product, nullable)
               ├─ * ProductLot ───────────────────────────┘
               ├─ * ProductSerial <── * StockMovementSerial >── * StockMovement
               │        (status lifecycle, statusBefore/After on the link)
               ├─ * StockMovement ── source/dest warehouse+location+lot, state labels,
               │     │                type, quantity, legNo, idempotencyKey, actorUser,
               │     │                transferGroupId, reversalOfMovementId, adjustmentId,
               │     │                countLineId, reservationId, discrepancyId, occurredAt
               ├─ * StockReservation 1── * StockReservationEvent (append-only, reserved ledger)
               ├─ * StockAdjustment ── balance keys; movementId once posted
               ├─ * InventoryCount 1── * InventoryCountLine ── balance keys + bucket
               ├─ * TransferDiscrepancy ── transferGroupId, product/lot, quantity, approvals
               └─ * IdempotencyRecord PK (organizationId, operation, idempotencyKey)
ProductSerial gains a status lifecycle (DEF-16), changed only by posting functions.
```

## 1. StockBalance: keys, partial uniques, tracking rule, invariants

Columns: `id` UUID PK, `organizationId`, `productId`, `warehouseId`, `storageLocationId`, `lotId` NULL, `onHandQuantity`/`reservedQuantity`/`quarantinedQuantity` `Decimal(18,6) NOT NULL DEFAULT 0`, `createdAt`/`updatedAt`.

Composite FKs (all `RESTRICT`, tenant isolation): `(org,productId)→Product(org,id)`; `(org,warehouseId,storageLocationId)→StorageLocation(org,warehouseId,id)` - DB-3 adds `@@unique([organizationId,warehouseId,id])` to `StorageLocation` (additive); `(org,productId,lotId)→ProductLot(org,productId,id)` (lot necessarily belongs to the same product). `warehouseId` is denormalized but consistent by construction through the location FK.

Nullable `lotId` cannot use one plain unique (NULLs distinct). Two **custom-SQL partial unique indexes** (Prisma cannot model them; generated diffs must not drop them):

```sql
CREATE UNIQUE INDEX "StockBalance_no_lot_uq"
  ON "StockBalance"("organizationId","productId","warehouseId","storageLocationId")
  WHERE "lotId" IS NULL;
CREATE UNIQUE INDEX "StockBalance_with_lot_uq"
  ON "StockBalance"("organizationId","productId","warehouseId","storageLocationId","lotId")
  WHERE "lotId" IS NOT NULL;
```

No `@@unique` over `lotId` in the Prisma schema (it would create a wrong index). Plus `@@unique([organizationId,id])` for FK targets and indexes on `(org,productId)`, `(org,warehouseId,storageLocationId)`.

**Invariants (CHECK constraints, all validated at creation - no `NOT VALID`):**

```text
StockBalance_on_hand_nonnegative        onHandQuantity >= 0
StockBalance_reserved_nonnegative       reservedQuantity >= 0
StockBalance_quarantined_nonnegative    quarantinedQuantity >= 0
StockBalance_reservation_within_on_hand reservedQuantity + quarantinedQuantity <= onHandQuantity
```

`quarantined <= onHand` follows from the last CHECK. Every posting that writes several columns does so in one `UPDATE`, so intermediate states never violate the CHECK.

Tracking rule enforced in DB by trigger `enforce_balance_lot_tracking` (and symmetrically on movements and reservations): `Product.trackLots=true => lotId NOT NULL`; `false => lotId IS NULL`. All cross-tenant/cross-product references fail composite FKs (`23503`); duplicates fail partial uniques (`23505`).

`reservedQuantity` is a projection of `StockReservationEvent` (§6), never written directly by anything other than the reservation functions, and rebuildable (§9). `onHandQuantity` and `quarantinedQuantity` are projections of `StockMovement`.

## 2. Available quantity and the quarantine invariant

`available = onHand - reserved - quarantined`, exposed by SQL view `stock_balance_available` (all keys + 3 stored columns + `availableQuantity`). It is non-negative by the CHECK above, so no clamping or `GREATEST()` is needed anywhere.

Quarantine is **not** a separate pool and never leaves `onHand`:

- Holding goods changes only `quarantinedQuantity` (+q); the goods were, and remain, physically on hand and counted in `onHand`.
- Releasing goods changes only `quarantinedQuantity` (-q).
- Goods that are received/returned/produced directly into quarantine enter with `onHand +q` **and** `quarantined +q` in the same row update, so they are never briefly available.
- Quarantined goods are excluded from `available`, therefore they can never be reserved, issued, consumed, or transferred (all those operations require available quantity, §3 and §6).
- Leaving stock physically: `SUPPLIER_RETURN` or `SCRAP` from quarantine subtracts from both `quarantinedQuantity` and `onHandQuantity`.

Rejected alternative: a separate quarantine pool (onHand -q / quarantined +q) would violate `quarantined <= onHand` and make "total physical quantity" ambiguous.

## 3. StockMovement: append-only ledger, exact deltas per type

### 3.1 Columns

`id`, `organizationId`, `movementType` enum, `quantity Decimal(18,6) CHECK (quantity > 0)`, `productId`, `baseUnitId` (trigger asserts equals `Product.baseUnitId`; quantity is always in base unit, no conversion in DB-3), nullable source triple (`sourceWarehouseId/sourceLocationId/sourceLotId`), nullable destination triple, `sourceState`/`destinationState` enum `{ON_HAND, QUARANTINED}` (state labels, default `ON_HAND`), `businessReferenceType`/`businessReferenceId`, `actorUserId` FK `(org,actorUserId)→AppUser(org,id)`, `occurredAt` default `clock_timestamp()` (server-set; D14), `operation text NOT NULL` (the posting operation, same value space as `IdempotencyRecord.operation`), `idempotencyKey text NOT NULL`, `legNo smallint NOT NULL DEFAULT 0 CHECK (legNo >= 0)`, `transferGroupId` NULL, `reversalOfMovementId` NULL, `productionGroupId` NULL, `adjustmentId`/`countLineId`/`reservationId`/`discrepancyId` NULL composite FKs, `createdAt`.

Uniqueness: `@@unique([organizationId, id])` for FK targets, `@@unique([organizationId, operation, idempotencyKey, legNo])` (one posting call may emit several rows; `legNo` is the row index within that call; the operation is part of the key so the movement key space is exactly the `IdempotencyRecord` PK space, and a retried call can never produce a partial duplicate), partial unique index `StockMovement_reversal_uq ON ("organizationId","reversalOfMovementId") WHERE "reversalOfMovementId" IS NOT NULL` (at most one reversal per movement), indexes on `(org,productId,occurredAt)`, `(org,transferGroupId)`, `(org,sourceLocationId)`, `(org,destinationLocationId)`.

### 3.2 Exact per-type deltas (authoritative)

Movements never change `reservedQuantity`; that column belongs to `StockReservationEvent` (§6). `q = quantity`, `d = |quantityDelta|`. The posting function applies exactly one row update with all deltas of the row.

| Type | Source side | Dest side | ΔonHand | Δreserved | Δquarantined | Conditions |
|---|---|---|---|---|---|---|
| RECEIPT `ON_HAND` | - | required | +q | 0 | 0 | state `ON_HAND` |
| RECEIPT `QUARANTINED` | - | required | +q | 0 | +q | inspection-required goods, atomic |
| ISSUE (no reservation) | required | - | -q | 0 | 0 | state `ON_HAND`; available >= q |
| ISSUE (with `reservationId`) | required | - | -q | -q (projection; event is authoritative) | 0 | state `ON_HAND`; ACTIVE reservation, remaining >= q |
| PRODUCTION_CONSUMPTION | required | - | -q | 0 | 0 | state `ON_HAND`; available >= q |
| PRODUCTION_OUTPUT `ON_HAND` | - | required | +q | 0 | 0 | state `ON_HAND` |
| PRODUCTION_OUTPUT `QUARANTINED` | - | required | +q | 0 | +q | atomic (D5 amendment) |
| TRANSFER_OUT | required | - | -q | 0 | 0 | state `ON_HAND`; available >= q; `transferGroupId` required |
| TRANSFER_IN | - | required | +q | 0 | 0 | state `ON_HAND`; `transferGroupId` required; q <= residue |
| CUSTOMER_RETURN `ON_HAND` | - | required | +q | 0 | 0 | state `ON_HAND` |
| CUSTOMER_RETURN `QUARANTINED` | - | required | +q | 0 | +q | atomic (D5) |
| SUPPLIER_RETURN `ON_HAND` | required | - | -q | 0 | 0 | state `ON_HAND`; available >= q |
| SUPPLIER_RETURN `QUARANTINED` | required | - | -q | 0 | -q | state `QUARANTINED`; quarantined >= q |
| SCRAP `ON_HAND` | required | - | -q | 0 | 0 | state `ON_HAND`; available >= q |
| SCRAP `QUARANTINED` | required | - | -q | 0 | -q | state `QUARANTINED`; quarantined >= q |
| QUARANTINE_HOLD | required | required (same key) | 0 | 0 | +q | labels `ON_HAND`->`QUARANTINED`; same warehouse/location/lot; available >= q |
| QUARANTINE_RELEASE | required | required (same key) | 0 | 0 | -q | labels `QUARANTINED`->`ON_HAND`; same key; quarantined >= q |
| ADJUSTMENT, `d` increase, `ON_HAND` | - | required | +d | 0 | 0 | approved adjustment, reason set |
| ADJUSTMENT, `d` increase, `QUARANTINED` | - | required | +d | 0 | +d | approved adjustment, reason set |
| ADJUSTMENT, `d` decrease, `ON_HAND` | required | - | -d | 0 | 0 | approved; `onHand - d >= reserved + quarantined` (D25) |
| ADJUSTMENT, `d` decrease, `QUARANTINED` | required | - | -d | 0 | -d | approved; `quarantined >= d` |
| TRANSFER_RETURN | - | required (original source, or an ACTIVE location in the same source warehouse) | +q | 0 | 0, or +q if dest `QUARANTINED` | approved `TransferDiscrepancy`, q <= remaining, `transferGroupId` required |
| TRANSFER_WRITE_OFF | - | - | 0 | 0 | 0 | approved discrepancy, q <= remaining; reason mandatory; removes in-transit only |
| REVERSAL | original dest becomes source | original source becomes dest | -ΔonHand(orig) | 0 | -Δquarantined(orig) | §5 rules |

The `Δreserved` entry on the ISSUE-with-reservation row is a **projection for readers**, not a movement effect: the authoritative record is the `CONSUMED` `StockReservationEvent` inserted in the same transaction, `reservedQuantity` is written only by reservation functions, and reconciliation (§9) sums events. Likewise the effective physical transition of a serial-tracked movement is recorded per serial on `StockMovementSerial`, not on the movement row.

### 3.3 Shape rules

| Type | `source*` | `dest*` | Bucket/state labels | Mandatory links |
|---|---|---|---|---|
| RECEIPT | must be NULL | required | dest `ON_HAND` or `QUARANTINED` | - |
| ISSUE | required | must be NULL | source `ON_HAND` | optional `reservationId` |
| PRODUCTION_CONSUMPTION | required | must be NULL | source `ON_HAND` | `productionGroupId` |
| PRODUCTION_OUTPUT | must be NULL | required | dest `ON_HAND` or `QUARANTINED` | `productionGroupId` |
| TRANSFER_OUT | required | must be NULL | source `ON_HAND` | `transferGroupId` |
| TRANSFER_IN | must be NULL | required | dest `ON_HAND` | `transferGroupId` |
| CUSTOMER_RETURN | must be NULL | required | dest `ON_HAND` or `QUARANTINED` | - |
| SUPPLIER_RETURN | required | must be NULL | source `ON_HAND` or `QUARANTINED` | - |
| SCRAP | required | must be NULL | source `ON_HAND` or `QUARANTINED` | - |
| QUARANTINE_HOLD | required | required (same key) | `ON_HAND`->`QUARANTINED` | - |
| QUARANTINE_RELEASE | required | required (same key) | `QUARANTINED`->`ON_HAND` | - |
| ADJUSTMENT | xor | xor | label of the present side | `adjustmentId` required; `reasonCode` mandatory |
| TRANSFER_RETURN | must be NULL | required | dest "original source location", or another **ACTIVE** location in the same source warehouse; dest `ON_HAND` or `QUARANTINED` | `transferGroupId`, `discrepancyId` |
| TRANSFER_WRITE_OFF | must be NULL | must be NULL | - | `transferGroupId`, `discrepancyId`, reason |
| REVERSAL | original dest side | original source side | original labels, swapped | `reversalOfMovementId` required |

Enforced by column-local CHECKs plus trigger `validate_movement_shape` (`SECURITY DEFINER` not needed; stays INVOKER) and, for anything that also mutates balances, by the posting function before insert.

Append-only: no runtime `INSERT/UPDATE/DELETE` at all (all writes are inside definer functions, §8); owner blocked by `BEFORE UPDATE/DELETE` row trigger and `BEFORE TRUNCATE` statement trigger (`55000`, AuditLog pattern).

## 4. Quarantine model (revised semantics)

Quarantine is a **quality state of on-hand stock**, recorded in a second subset column, not a separate warehouse pool:

- `QUARANTINE_HOLD`: `quarantined +q` only. `onHand` does not change: the goods never physically moved. Requires `available >= q`, so goods already reserved cannot be held (release the reservation first).
- `QUARANTINE_RELEASE`: `quarantined -q` only. Requires `quarantined >= q`. The goods become available again.
- Direct entry: `RECEIPT`, `CUSTOMER_RETURN`, and `PRODUCTION_OUTPUT` with `*State = QUARANTINED` post `onHand +q` and `quarantined +q` in one row update. The goods are never available, not even inside the same transaction, because there is no intermediate committed state and the CHECK is evaluated per statement.
- Exit to the outside world: `SUPPLIER_RETURN` or `SCRAP` with state `QUARANTINED` post `onHand -q` and `quarantined -q`; the quantity leaves the company, so `onHand` legitimately drops.
- Quarantined stock cannot be reserved, issued, consumed, transferred, or adjusted upward into available in one step; every path back to available is an explicit `QUARANTINE_RELEASE` (with its own audit event), and every exit is `SUPPLIER_RETURN`/`SCRAP` with a reason.

## 5. Reversal

Whole-movement only in DB-3 (partial correction = a new smaller movement; D3). Reversal is itself an append-only `REVERSAL` row that **swaps** the original's source and destination sides (same locations, lots, quantities, and state labels, swapped), so its deltas are the negation of the original's `ΔonHand` and `Δquarantined` (reserved is never touched by movements). Swapping is what makes HOLD/RELEASE reversals correct: a HOLD (`ON_HAND`->`QUARANTINED`) reverses to `QUARANTINED`->`ON_HAND`, i.e. `quarantined -q` with onHand unchanged. Enforced by trigger + posting function:

- R1. Target exists in the same organization; `quantity` equals the original; at most one reversal per movement (partial unique index); a `REVERSAL` cannot be reversed.
- R2. Not reversible: `ADJUSTMENT` movements (corrections always need a fresh approved adjustment, so approval and separation of duties cannot be bypassed), count-linked movements (`countLineId NOT NULL`), and discrepancy resolutions (`TRANSFER_RETURN`, `TRANSFER_WRITE_OFF`, which are terminal decisions).
- R3. **Transfer legs.** Define *effective* rows as rows without a `REVERSAL` pointing at them. (a) `TRANSFER_OUT` may be reversed alone **iff** the group has no effective `TRANSFER_IN`, no `TRANSFER_RETURN`/`TRANSFER_WRITE_OFF`, and the reversal quantity equals the dispatched quantity: this is the *cancel dispatch* case, and the in-transit view returns to zero. (b) `TRANSFER_IN` may be reversed iff the group has no resolution movements and the destination balance has `available >= q`; the quantity returns to in-transit and must then be resolved through a `TransferDiscrepancy` or by re-posting a correct `TRANSFER_IN`. (c) `reverse_transfer_group` atomically reverses effective `TRANSFER_IN` legs first, then effective `TRANSFER_OUT` legs, so "undo both legs" is one transaction; if any leg fails (stock consumed at destination), nothing is reversed.
- R4. **Reversal of an ISSUE that consumed a reservation (D21).** The reversal restores `onHand +q` only. The original reservation is **not** resurrected: a `CONSUMED` reservation stays terminal, and a partially consumed reservation keeps its remaining claim. Returned stock therefore becomes available unless the caller explicitly creates a new reservation in the same operation. Rationale: auto-reactivation would silently re-claim stock for an order that may already be cancelled, and "remaining" after partial consumption plus reversal has no unambiguous value.
- R5. **Serial-linked movements (D22).** Allowed only when, for every linked serial, the current status equals the `serialStatusAfter` stored on the original link and no later movement links that serial. The reversal writes new `StockMovementSerial` rows with `statusBefore = original.statusAfter`, `statusAfter = original.statusBefore`, and restores the status. A movement whose `statusAfter` is `SCRAPPED` or `LOST` is never reversible (loss/write-off is final; correct with a re-entry movement + new serial). Transfer reversals therefore move serials `IN_TRANSIT -> IN_STOCK` (reversed `TRANSFER_OUT`) or `IN_STOCK -> IN_TRANSIT` (reversed `TRANSFER_IN`), keeping serial state aligned with the in-transit derivation.
- R6. Reversal never violates the balance CHECKs: the function pre-checks and raises `reversal_would_go_negative` (`23514`) with the whole transaction rolled back, leaving the original untouched.

## 6. StockReservation and the reservation ledger

`StockReservation`: `id`, `org`, balance keys (`productId`, `warehouseId`, `storageLocationId`, `lotId` NULL, same FKs/tracking rule as balances), `quantity Decimal(18,6) > 0`, `quantityConsumed Decimal(18,6) DEFAULT 0 CHECK (0 <= quantityConsumed <= quantity)`, `status {ACTIVE, RELEASED, CONSUMED, EXPIRED}`, `businessReferenceType/Id`, `expiresAt` NULL, `createdByUserId`, timestamps. Remaining = `quantity - quantityConsumed` while `ACTIVE`.

Lifecycle (all transitions inside definer functions, §8): create (`ACTIVE`; requires `available >= quantity` on the locked balance row, so quarantined stock can never be reserved); consume (partial allowed, D18: posts the ISSUE movement linked to the reservation, appends a `CONSUMED` event, `quantityConsumed += q`; full consumption sets `CONSUMED`); release (`ACTIVE -> RELEASED`, appends `RELEASED`); expire (`ACTIVE -> EXPIRED` when `expiresAt` passed, via `expire_stock_reservations()` sweep and lazy expiry below, appends `EXPIRED`). `RELEASED`, `CONSUMED`, `EXPIRED` are terminal.

**Lazy expiry (A2).** Expired-but-unswept reservations must not block stock, but the sweep job can lag. `expire_due_reservations(org, balance_key)` is therefore called inside `create_stock_reservation`, `consume_stock_reservation`, and every posting that computes `available` for a key (ISSUE, `TRANSFER_OUT`, `SUPPLIER_RETURN`/`SCRAP` from `ON_HAND`, `QUARANTINE_HOLD`, and later the negative-adjustment and count-variance checks). Under the `balance:` lock it selects `ACTIVE` reservations for that key with `expiresAt <= clock_timestamp()`, locks each reservation, appends `EXPIRED` with `-remaining`, sets status `EXPIRED`, decrements `reservedQuantity`, and audits `inventory.reservation.expired` (with `operation` noting the triggering call). Expiry is idempotent (status guard + event sign), needs no `inventory.manage_reservations` from the caller because it is a system transition, and is rebuilt by reconciliation like any other event. `expire_stock_reservations()` remains the explicit sweep for idle keys.

### 6.1 StockReservationEvent (append-only reserved ledger; D20)

| Column | Definition |
|---|---|
| `id` | UUID PK |
| `organizationId`, `reservationId` | composite FK `(org,reservationId) -> StockReservation(org,id)` |
| `eventType` | enum `{CREATED, CONSUMED, RELEASED, EXPIRED}` |
| `quantityDelta` | `Decimal(18,6)`, signed change to `reservedQuantity`; `<> 0` |
| `movementId` | NULL except `CONSUMED`; composite FK `(org,movementId) -> StockMovement(org,id)` |
| `actorUserId` | composite FK `(org,actorUserId) -> AppUser(org,id)` |
| `occurredAt` | `clock_timestamp()` server-set, `createdAt` |

Constraints: sign rule (`CREATED` => `quantityDelta > 0`; all others `< 0`); partial unique `(org, reservationId, movementId) WHERE movementId IS NOT NULL` (one consumption event per movement, retry-safe); append-only triggers; indexes on `(org,reservationId,occurredAt)`.

Invariants: `SUM(quantityDelta)` per reservation equals the remaining claim (`quantity - quantityConsumed` while ACTIVE, `0` once terminal); `reservedQuantity` per balance key equals `SUM(quantityDelta)` over that key's events. Both are checked by reconciliation (§9) and by a reservation-level invariant function.

**Recommendation (item 4): events, not "projection only".** Without the event ledger, `reserved` is the only quantity that cannot be rebuilt, so a reconciliation tool can never prove the balance projection is complete, and every drift investigation ends in "unknown". The table is small (4 event types), write volume is bounded by reservations, and it makes §9's property test meaningful for all three columns. Cost: one extra insert per reservation transition, inside transactions that already write.

## 7. Idempotency

`IdempotencyRecord`: PK `(organizationId, operation, idempotencyKey)`; `operation` text with a CHECK against the closed list (`post_movement`, `post_production`, `reverse_movement`, `reverse_transfer_group`, `create_reservation`, `consume_reservation`, `release_reservation`, `expire_reservations`, `create_adjustment`, `submit_adjustment`, `decide_adjustment`, `post_adjustment`, `create_count`, `record_count_line`, `add_count_line`, `submit_count`, `decide_count`, `post_count`, `create_discrepancy`, `decide_discrepancy`, `cancel_discrepancy`, `resolve_discrepancy`); `payloadHash char(64)` (SHA-256 hex of canonical request: sorted keys, quantities as exact decimal strings, UUIDs lowercase); `status {PROCESSING, COMPLETED}`; `responseType`/`responseId`; `actorUserId`; `createdAt`; `completedAt`; `expiresAt` (= `completedAt + 365 days`, D8).

Claim, inside the posting transaction (item 7):

```sql
INSERT INTO "IdempotencyRecord"
  ("organizationId","operation","idempotencyKey","payloadHash","status",...)
VALUES (...) ON CONFLICT ("organizationId","operation","idempotencyKey") DO NOTHING
RETURNING "id";
```

- Row returned: we own the claim; do the work, set `status='COMPLETED'`, `responseId`, `completedAt`, `expiresAt`, commit.
- No row returned: `SELECT ... FOR UPDATE` the existing row (the `ON CONFLICT DO NOTHING` waits for the competing transaction, so by the time it returns 0 rows the winner has committed or aborted; if it aborted, our insert would have succeeded). Then: same hash + `COMPLETED` => return the stored `responseId`, no re-posting; different hash => `23514 idempotency_payload_mismatch`; `PROCESSING` => impossible for a committed row (claim and completion are in one transaction), so raise `55000 idempotency_record_inconsistent` and alert.
- The claim rolls back with the work, so retries are safe and no `FAILED` rows exist. Retention: purge where `expiresAt < now()`; movements are permanent.

Movement uniqueness `(org, operation, idempotencyKey, legNo)` complements this at row level: one posting call may emit several movements (production run, count posting, paired transfer undo), numbered `legNo 0..n-1` within the call, all sharing the call's key **and operation**. The movement key space is therefore exactly the `IdempotencyRecord` PK space - one key space per organization, no parallel "operation-less" movement namespace - and a retried call cannot insert a subset twice. Transfer legs posted days apart are separate calls with separate keys.

`expire_stock_reservations` is also idempotent (stores the expired-count response). A sweep/reconciliation scheduler **must use a fresh idempotency key per sweep run**; reusing the same key returns the stored count from the original run and does not scan for newly due reservations. DB-3a integration tests lock this rule (fresh key per run, stored count on retry of the same key). Operations are added to the `IdempotencyRecord` CHECK by the phase that introduces them (DB-3a list in §17, extended by DB-3b).

## 8. Posting boundary: SECURITY DEFINER functions with in-database authorization

### 8.1 Decision (D1 approved, extended by item 5)

All inventory mutations go through a closed set of `SECURITY DEFINER` functions owned by the migration owner. Runtime receives `EXECUTE` on those functions and `SELECT` on inventory tables - nothing else. This is an explicit, scoped exception to the DB-2 SECURITY INVOKER rule; trigger/helper functions stay INVOKER. Runtime holds **no** `INSERT`, `UPDATE`, or `DELETE` on any DB-3 table, so balances, movements, reservation quantities, statuses, and approval fields cannot be written outside a function even by a caller that has the runtime credentials.

```sql
CREATE FUNCTION public."post_stock_movement"(
  p_organization_id uuid, p_actor_user_id uuid, p_idempotency_key text, ...
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ ... $$;
REVOKE ALL ON FUNCTION public."post_stock_movement"(uuid,uuid,text,...) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public."post_stock_movement"(uuid,uuid,text,...) TO stockflow_runtime;
```

Function set (public API): `post_stock_movement`, `post_production`, `reverse_stock_movement`, `reverse_transfer_group`, `create_stock_reservation`, `consume_stock_reservation`, `release_stock_reservation`, `expire_stock_reservations`, `create_stock_adjustment`, `submit_stock_adjustment`, `decide_stock_adjustment`, `post_stock_adjustment`, `create_inventory_count`, `record_count_line`, `add_count_line`, `submit_inventory_count`, `decide_inventory_count`, `post_inventory_count`, `create_transfer_discrepancy`, `decide_transfer_discrepancy`, `cancel_transfer_discrepancy`, `resolve_transfer_discrepancy`.

Internal helpers (no runtime `EXECUTE`): `inventory_has_permission`, `inventory_assert_permission`, `append_inventory_audit`, `inventory_audit_allowed_keys`, `inventory_balance_key_locks`, `inventory_transfer_residue`. Every function is `SECURITY DEFINER` **except** `inventory_has_permission` and `inventory_audit_allowed_keys` (read-only, INVOKER, owner-only; `inventory_has_permission` may be exercised directly in tests as owner) and all trigger functions.

Service code calls these functions with `$queryRaw`/`$executeRaw`; intentional Prisma client writes to inventory tables fail with `42501`. That asymmetry is the point of the boundary, not an implementation accident.

### 8.2 In-database authorization (item 5)

Each public function starts with:

```sql
PERFORM public."inventory_assert_permission"(
  p_organization_id, p_actor_user_id, 'inventory.create_movement');
```

`inventory_assert_permission` raises `42501` with `CONSTRAINT = 'inventory_permission_denied'` unless **all** of the following hold, evaluated inside the database from the same rows the application uses:

- `Organization(p_organization_id)` exists and `status = 'ACTIVE'`;
- `AppUser(p_actor_user_id)` exists with the same `organizationId` and `status = 'ACTIVE'`;
- the actor has at least one `UserRole` in that organization whose `Role` belongs to the same organization and whose `RolePermission` grants the required `permissionCode`.

Actor failures raise `42501 inventory_actor_invalid`; permission failures `42501 inventory_permission_denied`; both name the actor and permission in the message for operations, and both roll back before any row is written.

| Operation family | Required permission |
|---|---|
| receipts, issues, production, transfers, returns, hold/release, scrap, reversals | `inventory.create_movement` |
| reservation create/consume/release/expire | `inventory.manage_reservations` |
| adjustment create/submit | `inventory.adjust` |
| adjustment decide/post, count decide/post, discrepancy decide/cancel/resolve | `inventory.approve_adjustment` |
| count create/record/add_line/submit | `inventory.count` |
| discrepancy create | `inventory.create_movement` |

Adjustment status (`DRAFT -> PENDING_APPROVAL -> APPROVED/REJECTED -> POSTED`) and count status (`PLANNED -> IN_PROGRESS -> SUBMITTED -> APPROVED/POSTED/CANCELLED`) exist only as fields; every transition is a function call. Runtime cannot set `approvedByUserId`, `approvedAt`, `postedAt`, `movementId`, or `status` directly. Separation of duties (`approver <> creator` on adjustments, counts, and discrepancies) is enforced by trigger `enforce_approval_separation` (`23514 approval_separation_of_duties`) and re-checked in the function.

**What this protects against.** A buggy or partially compromised service, a stray SQL console, a leaked runtime credential used with hand-written SQL, or a future service that forgets a permission check: it cannot post a movement without permissions, cannot bypass approval, cannot forge an approver, cannot rewrite balances, and cannot delete or alter ledger rows. It also protects every invariant that is implemented in SQL (shape, state, serial transitions, idempotency) regardless of which client calls it.

**What it does not protect against.** The actor is still an **application-supplied parameter** (`p_actor_user_id`), because PostgreSQL sees one shared `stockflow_runtime` role. A fully compromised application (or anyone holding runtime credentials) can call a function with any user id from that organization and act as that user, and can read all rows the runtime role may `SELECT`, including other tenants' data if the caller passes another organization id. In-database authorization is not authentication, and it is not row-level security. Mitigations outside DB-3's scope, recorded as future hardening: per-user/per-tenant database roles or a verifying auth proxy, a signed session token validated in the function, and RLS on the tenant column.

### 8.3 What the function validates itself (never trusts the caller)

Pinned `search_path`; schema-qualified objects; no dynamic SQL; no `format()`-built SQL from input. Then: organization and actor ACTIVE + permission (§8.2); product/warehouse/location/lot/UOM all belong to the organization (composite FKs plus explicit checks); lot belongs to the product; `baseUnitId = Product.baseUnitId`; tracking rules (§1); movement shape and state labels (§3.3); delta pre-conditions (available/quarantined/reserved per §3.2, D25); DEF-15 status rules (§12); serial count/status rules (§13); reservation `ACTIVE`, unexpired, remaining >= q (§6); adjustment `APPROVED`, not posted, `approvedBy <> createdBy`; count `APPROVED`, line belongs to it, not already posted; discrepancy approved with `remaining >= q` and residue >= q (§10); reversal rules (§5); idempotency claim/hash (§7); approval SoD (§8.2). Every failure raises a named constraint/SQLSTATE and rolls back the whole transaction.

### 8.4 Locking: shared postings, exclusive identity/placement changes, global order (item 6)

Advisory locks are taken with `pg_advisory_xact_lock_shared` / `pg_advisory_xact_lock` on `hashtextextended(<key>, 0)` with **exactly these key strings**: `product:<org>:<productId>` (byte-identical to the DB-2 guard `'product:' || org || ':' || product`), `site:<org>:<warehouseId>`, `place:<org>:<locationId>`, `balance:<org>:<productId>:<warehouseId>:<locationId>:<lotId|none>`, `reservation:<org>:<reservationId>`, `transfer:<org>:<transferGroupId>`, `adjustment:<org>:<adjustmentId>`, `count:<org>:<countId>`. Identical strings are mandatory: DB-2 triggers and DB-3 functions must contend on the same lock, so the string is a stable contract, not an implementation detail.

| Class (ordinal) | Key | Postings | Exclusive holder |
|---|---|---|---|
| `prod` (1) | product id | **S** | product identity/flag change (DB-2 trigger, DEF-14) |
| `site` (2) | warehouse id | **S** | `Warehouse.siteId` change (DEF-18) |
| `place` (3) | storage location id | **S** | location `warehouseId`/`warehouseZoneId` change (DEF-18) |
| `stock` (4) | organization+product+warehouse+location+lot | **X** | first-row creation and every delta on that key |
| `resv` (5) | reservation id | **X** | reservation transitions |
| `xfer` (6) | transfer group id | **X** | transfer leg posting, paired undo, discrepancy lifecycle |
| `adj` (7) | adjustment id | **X** | adjustment submit/decide/post |
| `cnt` (8) | inventory count id | **X** | count create/record/submit/decide/post |

Lock matrix (S shared, X exclusive, `n` = distinct keys):

| Operation | prod | site | place | stock | resv | xfer | adj | cnt |
|---|---|---|---|---|---|---|---|---|
| single receipt/issue/scrap/consumption/return/hold/release | S ×n | S ×n | S ×n | X | - | - | - | - |
| production run (consume + output, n products) | S ×n | S ×n | S ×n | X ×n | - | - | - | - |
| transfer leg (`TRANSFER_OUT`/`TRANSFER_IN`) | S | S | S | X | - | X | - | - |
| `reverse_transfer_group` | S | S ×2 | S ×2 | X ×2 | - | X | - | - |
| reservation create/consume/release/expire | S | S | S | X | X | - | - | - |
| adjustment submit/decide | - | - | - | - | - | - | X | - |
| adjustment post | S | S | S | X | - | - | X | - |
| count create (snapshot) | - | - | **X ×n** (scope) | - | - | - | - | X |
| count record/add_line/submit/decide | - | - | - | - | - | - | - | X |
| count post | S ×n | S ×n | S ×n | X ×n | - | - | - | X |
| discrepancy create/decide/resolve | S | S | S | X (return only) | - | X | - | - |
| identity change (DB-2 trigger) | **X** | - | - | - | - | - | - | - |
| warehouse `siteId` change (DEF-18) | - | **X** | - | - | - | - | - | - |
| location placement change (DEF-18) | - | S | **X** | - | - | - | - | - |

**Global deterministic order.** Before acquiring anything, the function computes the complete lock set from its arguments (product ids, warehouse ids, location ids, balance keys, reservation/adjustment/count/group ids), deduplicates it, and acquires locks in ascending `(class ordinal, key text)`. If the same key would need both S and X, only X is taken. No lock is upgraded after acquisition; nothing is locked lazily in a loop. Because every transaction acquires its locks in the same global order, cross-object cycles (two products in a production run, two locations in a transfer, a count over many keys) cannot deadlock. Shared product/site/place locks let concurrent postings at different keys proceed while still blocking identity and placement changes; exclusive `stock` locks give each balance key a single writer (which also makes first-row creation trivial: lock, `SELECT ... FOR UPDATE`, `INSERT` if absent; the partial unique index stays as a backstop).

**New lots and serials before the product lock (A4).** The DB-2 trigger `lock_product_for_stock_evidence` takes the **exclusive** `product:` lock on every lot/serial insert. A transaction that already holds the shared `product:` lock and then inserts a lot would request an upgrade on itself and self-deadlock. The transaction hosting the posting therefore inserts any new `ProductLot`/`ProductSerial` rows **first**, before calling the posting function (and hence before the function claims idempotency or acquires any posting lock). The posting function later requests the shared product lock; because the transaction already holds the exclusive lock from the DB-2 trigger, the shared request succeeds immediately (PostgreSQL keeps the stronger lock until commit) and never waits. Serialization stays with the existing DB-2 trigger, so a concurrent first receipt of the same product queues on the exclusive lot insert. Lot/serial inserts for several products in one transaction are ordered by ascending `product:` key text. Because lot creation precedes the idempotency claim, the service resolves or upserts the lot by its `(org, product, lotNumber)` natural key inside the same transaction, so a retried completed request reaches the function and gets the stored response instead of failing on a duplicate lot insert; a payload mismatch rolls back any lot inserted in that transaction. The service must never insert a lot between lock acquisition and movement insert; the new-lot receipt test pins the supported order, and a posting that references a lot with the same `(product, lotNumber)` races safely on the DB-2 unique index. A lot created before a failed posting remains as an unused zero-stock lot: lot creation is master data and is not compensated or deleted by a posting failure; such a lot is valid and reused by `(product, lotNumber)` on a later receipt.

**Lazy expiry ordering (A2).** Due reservation ids are read lock-free **before** the lock set is acquired and added as class-5 `reservation:` keys. After the class-4 `balance:` lock is held, the function re-reads due reservations for that key; any new ones must have committed before the balance lock was granted (reservation creation needs the same balance lock), so they are locked now in ascending key order. Because no class < 5 lock is taken after a class-5 lock and no class >= 6 lock is taken before class 5 is complete, the global order is preserved and lazy expiry cannot form a cycle with a concurrent reservation transition.

**Isolation and retries.** One transaction per call, `READ COMMITTED` (D15). All state validation happens **after** all locks are held, so each later statement sees everything committed before the lock was granted; row/advisory locks, the CHECKs, and the ledger are the correctness mechanism, not snapshot isolation. Service retry policy: `40P01`/`40001` -> retry the whole call up to 3 times with jitter; idempotency unique violation -> roll back and re-read the existing record (never blind retry); `42501`, `23503`, `23505` (non-idempotency), `23514`, `55000` -> no retry.

### 8.5 Transaction steps

1. `INSERT ... ON CONFLICT DO NOTHING` idempotency claim (§7). Holding no locks yet, so a claim wait cannot participate in a lock cycle.
2. Compute and acquire the sorted lock set (§8.4).
3. Validate (§8.3) - including actor/permission, references, states, and pre-conditions.
4. Apply deltas with one `UPDATE` per balance and one `INSERT` per movement (`legNo` 0..n-1), plus `StockMovementSerial` links/status, `StockReservationEvent`, adjustment/count/discrepancy markers.
5. Append the audit row through `append_inventory_audit` (same transaction; §14).
6. Mark the idempotency record `COMPLETED` with the response id.
7. Commit.

## 9. Reconciliation (all three columns)

Rebuild rule, deliberately identical to the matrix in §3.2 so the two cannot drift: a movement contributes `-q` on its source side and `+q` on its destination side to `onHand`, and `-q`/`+q` to `quarantined` when the respective side's state label is `QUARANTINED`. HOLD/RELEASE carry the same key on both sides, so their onHand contributions cancel; `TRANSFER_WRITE_OFF` has no sides and contributes nothing; a `REVERSAL` **swaps** its original's sides, so it negates automatically. No per-type `CASE` is needed.

`stock_rebuild_expected()` (view, custom SQL) unions source-side and destination-side effects per balance key and adds `reserved` from the event ledger:

```text
onHand      = SUM(dest ? +q : 0) + SUM(source ? -q : 0)                      -- per key
quarantined = SUM(dest   AND destinationState='QUARANTINED' ? +q : 0)
            + SUM(source AND sourceState='QUARANTINED'      ? -q : 0)          -- per key
reserved    = SUM("StockReservationEvent"."quantityDelta")                    -- per key
```

`reconcile_stock_balances()` returns one row per drifted key `(keys..., stored_onhand, computed_onhand, stored_reserved, computed_reserved, stored_quarantined, computed_quarantined, drift_flags)`, plus orphan rows: balance rows with no ledger origin, and ledger keys with no balance row. It is a function, not a view, so it can be called from tests and from an operational endpoint without scanning for every request.

Additional invariants checked there: per reservation, `SUM(quantityDelta) = remaining` (`quantity - quantityConsumed` while ACTIVE, `0` terminal); per group, in-transit residue `>= 0`; every balance satisfies the CHECK trivially. Because runtime cannot write balances, drift can only come from a defect in a posted function or from owner-side tampering, and either is reported exactly. Tested with a 500+ operation property run (§15.9) and with a deliberate owner-side balance mutation.

## 10. In-transit stock and transfer discrepancies

No balance row, never counted in `onHand`/`available`. A transfer posts `TRANSFER_OUT` at the source (source `onHand -q`, stock is now in transit) and later `TRANSFER_IN` at the destination (destination `onHand +q`). **Effective** rows are rows with no `REVERSAL` pointing at them.

`stock_in_transit` view, per `(organizationId, transferGroupId, productId, lotId)`:

```text
dispatched = SUM(effective TRANSFER_OUT)
received   = SUM(effective TRANSFER_IN)
returned   = SUM(TRANSFER_RETURN)
writtenOff = SUM(TRANSFER_WRITE_OFF)
residue    = dispatched - received - returned - writtenOff        -- must be >= 0
```

Reversed original legs stop being effective, so a reversed `TRANSFER_IN` reappears as residue and a reversed `TRANSFER_OUT` cancels the dispatch (R3). Residue is resolved only through a `TransferDiscrepancy`:

| Column | Definition |
|---|---|
| `id`, `organizationId`, `transferGroupId` | group + tenant |
| `productId`, `lotId` NULL | same tracking/FK rules as balances |
| `quantity` | `Decimal(18,6) > 0`, `<= residue` at creation |
| `resolvedQuantity` | `Decimal(18,6) DEFAULT 0`, `<= quantity` |
| `status` | `{OPEN, RESOLVED, CANCELLED}` |
| `resolutionNote` | text, mandatory |
| `createdByUserId`, `approvedByUserId`, `approvedAt`, `createdAt`, `updatedAt` | SoD: approver <> creator |

Lifecycle: `create_transfer_discrepancy` (`inventory.create_movement`, checks residue) -> `decide_transfer_discrepancy` (`inventory.approve_adjustment`, approve/reject, SoD) -> `resolve_transfer_discrepancy` (`inventory.approve_adjustment`) posts one or more `TRANSFER_RETURN` (back to the source warehouse, `onHand +q`, optionally quarantined) and/or `TRANSFER_WRITE_OFF` (in-transit only, no balance effect, reason mandatory) movements against the approved document; when `resolvedQuantity = quantity` the document becomes `RESOLVED`. `cancel_transfer_discrepancy` is allowed only while the group residue is `0` (for example a late `TRANSFER_IN` made the loss disappear) and the document is `OPEN`. Each resolution movement requires `q <= quantity - resolvedQuantity` and `q <= current residue`; the function increments `resolvedQuantity` in the same transaction.

**Return destination (A5).** `resolve_transfer_discrepancy` accepts an optional `destinationLocationId` for `TRANSFER_RETURN`. It defaults to the original `TRANSFER_OUT` source location and must be an **ACTIVE** location in the same source warehouse. Without this, residue becomes unresolvable if the original location was deactivated: DEF-15 would reject the return into an INACTIVE location and the stock would be stranded in transit. The chosen destination is validated inside the function (same warehouse, ACTIVE, tracking rule) and recorded on the movement and in the audit metadata. The return can also target the `QUARANTINED` state when the recovered goods need inspection.

DB-3a ships the transfer legs, the cancellation/undo rules, and the `stock_in_transit` view; residue is visible but not resolvable until DB-3b adds discrepancy documents (§17).

Worked example (500 out, 490 in): residue `10`; a discrepancy for `10` returns `4` (`TRANSFER_RETURN`, source onHand `+4`) and writes off `6` (`TRANSFER_WRITE_OFF`), residue `0`, document `RESOLVED`, one audit row per movement plus one for the document. The stock that was written off never enters `onHand`, which is correct because it never arrived.

## 11. StockAdjustment and InventoryCount (countedAt basis)

### 11.1 StockAdjustment

Single line (D11): balance keys, `quantityDelta Decimal(18,6) <> 0` (signed), `reasonCode` enum `{EXPIRY, DAMAGE, THEFT, COUNT_VARIANCE, DATA_CORRECTION, OTHER}` mandatory, `note` mandatory when `OTHER`, `status {DRAFT, PENDING_APPROVAL, APPROVED, REJECTED, POSTED}`, `createdByUserId`, `approvedByUserId`/`approvedAt` (SoD enforced by trigger and function), `postedAt`, `movementId` with partial unique index (post at most once). Every transition is a function (§8.2). Posting applies exactly one `ADJUSTMENT` movement linked by `adjustmentId`; no other path may change balances for corrections.

> **DB-3b implementation note (additive, DEF-23):** In the DB-3b implementation, `submit_stock_adjustment` is a minimal idempotent audit-recording transition that keeps the adjustment in `DRAFT` (it does not realize the `PENDING_APPROVAL` state transition shown above). `approve_stock_adjustment` / `post_stock_adjustment` / SoD / D25 behavior is implemented and tested as specified. The `PENDING_APPROVAL` transition is deferred; either realize it or amend this status model in a later follow-up (see `docs/backlog-deferred-tests.md` DEF-23).

**Negative adjustment that would go below `reserved` (D25).** Rejected with `23514 adjustment_below_reserved`, because the CHECK would otherwise fail with a generic error and the operator needs an actionable message. The operator must first release/reduce the reservation (`release_stock_reservation` / consume) or adjust a different key. For a quarantined decrease, `quarantined < d` is rejected as `adjustment_below_quarantined`. Positive adjustments are always allowed (DEF-15 still blocks inactive master data).

### 11.2 InventoryCount

`InventoryCount`: `id`, `org`, `warehouseId`, `status {PLANNED, IN_PROGRESS, SUBMITTED, APPROVED, POSTED, CANCELLED}`, `snapshotAt` (`clock_timestamp()` server-set at creation), `createdByUserId`, `approvedByUserId`/`approvedAt` (SoD), `postedAt`, timestamps. `InventoryCountLine`: count FK `(org,countId)`, balance keys (tracking rule), `bucket {UNQUARANTINED, QUARANTINED}` default `UNQUARANTINED`, `expectedQuantity` = the snapshot measure of that bucket at `snapshotAt` (informational), `countedQuantity` NULL, **`countedAt` NULL** (server-set `clock_timestamp()` when the quantity is recorded, replaced on every recount), `varianceQuantity` written at posting, `postedMovementId`. The two buckets are **disjoint physical parts**, never overlapping views:

```text
measure(UNQUARANTINED) = onHand - quarantined        -- regular shelf stock
measure(QUARANTINED)   = quarantined                 -- quarantined stock
measure(UNQUARANTINED) + measure(QUARANTINED) = onHand -- physical total
effect(UNQUARANTINED, movement) = ΔonHand - Δquarantined
effect(QUARANTINED, movement)   = Δquarantined
```

Thus `expectedQuantity` is `onHand - quarantined` on an UNQUARANTINED line and `quarantined` on a QUARANTINED line at `snapshotAt`; the two lines sum to physical on-hand. CHECKs: `(countedQuantity IS NULL) = (countedAt IS NULL)` and `countedAt IS NULL OR countedAt >= snapshotAt`. A partial unique index prevents duplicate lines per `(countId, key, bucket)`; lines are created for every balance key with a non-zero bucket measure in the counted scope, and found stock in a zero bucket is added with `add_count_line` while `IN_PROGRESS` (permission `inventory.count`; its `expectedQuantity` is `0`).

Snapshot consistency: `create_inventory_count` takes **exclusive `place`** locks on all in-scope locations (sorted), sets `snapshotAt = clock_timestamp()`, then inserts the lines from the balances in the same transaction. Postings at those locations need the shared `place` lock, so they either committed before the snapshot or block until the count row exists; this makes `expectedQuantity` exactly the ledger state at `snapshotAt` and prevents a movement from being counted twice at posting. The freeze lasts only for the creation statement, never for the duration of the count.

**Variance basis (countedAt, disjoint buckets; replaces rejected D12 and D12').** At posting, under the count and balance locks:

```text
expectedAtCountedAt(bucket) = expectedQuantity
                            + SUM(effect(bucket, m) for movements m
                                  with occurredAt in (snapshotAt, countedAt])
variance                    = countedQuantity - expectedAtCountedAt(bucket)
```

`countedAt` is set by the server when the counter records the quantity and is replaced on every recount, so it marks the exact point in the ledger the physical number refers to. Movements **after** `countedAt` are not touched by the count; the adjustment books only `variance` against the current balance. Consequences:

- **Invariant after posting:** `measure(bucket) = countedQuantity + SUM(effect(bucket, m) for movements with occurredAt > countedAt, excluding this count's own ADJUSTMENT movements)`. For UNQUARANTINED this is `onHand - quarantined = countedShelf + shelf effects after countedAt`; for QUARANTINED it is `quarantined = countedQuarantined + quarantine effects after countedAt`. Summing both lines gives `onHand = countedUNQUARANTINED + countedQUARANTINED + net physical effects after countedAt` (excluding the count's own adjustments), so the sum of both counted lines is the physical total. Proof: before the count's own adjustment, `measure_pre = snapshotMeasure + Δ_measure(snapshotAt, countedAt] + Δ_other_measure(countedAt, posting)`. Adding `variance = counted - snapshotMeasure - Δ_measure(snapshotAt, countedAt]` gives `measure_post = counted + Δ_other_measure(countedAt, posting)`. The count's own adjustments are the variance being applied and are excluded. The function asserts this per line after writing all movements (`55000 count_invariant_violation` if it ever fails) and the test suite re-derives it from the ledger.
- A movement posted **after** `countedAt` is preserved (receipt of 20 after counting stays on the balance), so it is neither booked as variance nor erased. This is the behavioural difference from D12/D12', which used the posting-time balance and therefore booked those 20 as a `-20` variance.
- A movement posted **before or during** counting is already in `expectedAtCountedAt`, so it is not variance either.
- A `QUARANTINE_HOLD` has `ΔonHand = 0`, `Δquarantined = +q`: its shelf effect is `-q` and its quarantined effect is `+q`. After `snapshotAt` it lowers the UNQUARANTINED expectation and raises the QUARANTINED expectation; held goods no longer look like regular shelf stock. `QUARANTINE_RELEASE` is the reverse. A HOLD does not leave the shelf line neutral.
- A quarantined shortage is booked **once**: it produces a negative variance only on the QUARANTINED line, whose adjustment is an `ADJUSTMENT` with state `QUARANTINED` (`onHand -d`, `quarantined -d`), whose effect on UNQUARANTINED is `-d - (-d) = 0`. An UNQUARANTINED line adjustment is an `ADJUSTMENT` with state `ON_HAND` (`onHand ±d` only), whose effect on QUARANTINED is `0`. The buckets therefore never double-book the same shortage or overage.
- Boundary: `occurredAt > snapshotAt` and `occurredAt <= countedAt`; a movement exactly at `snapshotAt` is excluded, one exactly at `countedAt` is included.
- **Clock assumption:** `snapshotAt`, `countedAt` and movement `occurredAt` are server-set `clock_timestamp()` values. All interval comparisons above assume a **non-regressing server clock**; if the database clock is stepped backwards, a later movement can receive an `occurredAt` earlier than `countedAt` or `snapshotAt` and distort the interval. Keep the PostgreSQL host clock monotonic (NTP slew, not step, or accept and document the offset) as an operational precondition.
- Residual limitation (documented, smaller than D12'): a movement whose physical goods moved before the counter read the shelf but which is posted after `countedAt` is preserved and therefore appears as variance for the counted number. `occurredAt` is server-set, so this cannot be distinguished in SQL; the operational rule is to post receipts/issues before counting, and recounts reset `countedAt` and neutralise everything before the recount.

**Why this basis.** The posting-time balance (D12/D12') is algebraically the same as "snapshot + net movements since snapshot", so it books every legitimate movement made after the shelf was counted as shrinkage/overage - the defect that made D12 unacceptable. Freezing postings on counted locations (the alternative) avoids that but stops inbound/outbound operations for the whole count and still needs a cut-off for postings already in flight. `countedAt` gives a precise, per-line cut-off without freeing anything: everything up to the moment the counter looked is in the expectation, everything after is preserved in the balance. Recounts move the cut-off. The residual late-posting case is documented above; a future per-warehouse freeze policy can be added without changing this schema.

Posting: locks `cnt` X then all counted `stock` X (sorted), verifies `APPROVED` and not `POSTED`, requires `countedQuantity` and `countedAt` on every line, computes variance per line, and for each non-zero variance creates an `APPROVED` adjustment (`reasonCode = COUNT_VARIANCE`, `createdBy = count.createdBy`, `approvedBy = count.approvedBy`, SoD inherited) plus its `ADJUSTMENT` movement linked to the line and count: state `ON_HAND` for an UNQUARANTINED line, state `QUARANTINED` for a QUARANTINED line. Negative variance is subject to D25 (`count_variance_below_reserved` for an UNQUARANTINED line, `count_variance_below_quarantined` for a QUARANTINED line). Zero-variance lines produce no movement. After writing every movement the function asserts the measure invariant above per line and sets the count `POSTED`; balances change **only** through those movements.

Tests with movements on both sides of `countedAt` (§15.6): receipt before/after `countedAt`, movement exactly at `snapshotAt` and exactly at `countedAt`, recount, `QUARANTINE_HOLD` before and after `countedAt` on both lines, a quarantined shortage counted once, sum of both lines = physical total, and concurrent posting. Each case asserts the resulting balances and the per-line invariant, not just the variance.

## 12. DEF-14..18 mandatory coverage

- **DEF-14:** `product_has_stock_evidence(org, product)` is redefined in the DB-3 migration to also return true on any `StockBalance`, `StockMovement` (source or destination), or `StockReservation` row for the product. Posting takes the **shared** `prod` lock, identity changes take the **exclusive** one, so first receipt vs flag change serializes (test: balance-only product is locked with `23514 product_stock_evidence_locked`; evidence-free product stays editable; concurrent race has one deterministic winner).
- **DEF-15:** any movement that increases a column (`ΔonHand > 0` or `Δquarantined > 0`) is rejected with `23514 inactive_placement` when the destination product, warehouse, or location is `INACTIVE`; exemptions are `REVERSAL` (needed to undo a mistaken receipt/return) and an `APPROVED` `ADJUSTMENT` that decreases. For an `INACTIVE` product every other movement type is rejected. Tests per status (product/warehouse/location) plus ACTIVE happy paths, all as runtime.
- **DEF-16:** `ProductSerial.status` enum `{RECEIVED, IN_STOCK, IN_TRANSIT, ISSUED, SOLD, RETURNED, RETURNED_TO_SUPPLIER, LOST, SCRAPPED}` with existing rows backfilled `IN_STOCK`. Transitions happen only inside posting functions, which set the transaction-local flag `stockflow.serial_transition = 'on'`; trigger `guard_serial_status` rejects any status change without the flag or any illegal transition (`23514 serial_transition_invalid`), and identity/tenant columns remain immutable. Runtime keeps **no** `UPDATE` on `ProductSerial` at all (stricter than the originally suggested column grant, made possible by function-owned posting).
- **DEF-17:** runtime `SELECT` on every table read by a trigger or helper in the DB-3 migration (all inventory tables, plus existing `Product`, `ProductLot`, `ProductSerial`, `Warehouse`, `StorageLocation`, `AppUser`, `Organization`, `Role`, `UserRole`, `RolePermission`), each exercised as runtime. Trigger/helper functions stay INVOKER; the posting functions are the only documented definer exception (§8.1).
- **DEF-18:** triggers on `Warehouse` (`siteId`) and `StorageLocation` (`warehouseId`, `warehouseZoneId`) reject placement changes once any `StockBalance` row exists for the warehouse/location (`23514 placement_locked`). Zero-quantity balance rows are retained deliberately, so placement stays locked after stock has left. The trigger takes the exclusive `site`/`place` lock; posting holds it shared (§8.4). Tests: pre-evidence allowed, post-evidence rejected, concurrent posting-vs-placement race.

## 13. Serial-tracked products

Quantity ledger + join table. `StockMovementSerial`: `id`, `org`, `movementId`, `serialId`, `serialStatusBefore`, `serialStatusAfter` (both NOT NULL), composite FKs, unique `(org,movementId,serialId)`, indexes on `(org,serialId,createdAt)`. Any movement touching a serial-tracked product must link **exactly `quantity` serials** (function validates the count and each serial's product/lot; trigger backstops). Non-serial products must not have links.

Status transitions (posting only, one row per linked serial, recorded with `serialStatusBefore/After`):

| Movement | Allowed `from` | Result |
|---|---|---|
| `RECEIPT`, `PRODUCTION_OUTPUT`, positive `ADJUSTMENT` | `RECEIVED`, `RETURNED` | `IN_STOCK` |
| `CUSTOMER_RETURN` | `ISSUED`, `SOLD` | `RETURNED` |
| `TRANSFER_OUT` | `IN_STOCK`, `RETURNED` | **`IN_TRANSIT`** |
| `TRANSFER_IN` | **`IN_TRANSIT`** | `IN_STOCK` |
| `TRANSFER_RETURN` (discrepancy) | **`IN_TRANSIT`** | `IN_STOCK` |
| `ISSUE`, `PRODUCTION_CONSUMPTION` | `IN_STOCK`, `RETURNED` | `ISSUED` (`SOLD` when a sales reference exists in the future sales phase) |

`PRODUCTION_CONSUMPTION` is intentionally treated as an `ISSUE` for serial transitions (`IN_STOCK`/`RETURNED` -> `ISSUED`) because the component leaves available stock in the same way as an issue; DB-3a tests lock this rule.
| `SUPPLIER_RETURN` | `IN_STOCK`, `RETURNED` | `RETURNED_TO_SUPPLIER` |
| `SCRAP`, negative `ADJUSTMENT` | `IN_STOCK`, `RETURNED` | `SCRAPPED` |
| `TRANSFER_WRITE_OFF` | **`IN_TRANSIT`** | **`LOST`** |
| `QUARANTINE_HOLD` / `QUARANTINE_RELEASE` | unchanged | unchanged (quality/location only) |

`IN_TRANSIT` is the only status in which stock is owned, serialised, and not in any `StockBalance`; it exists exactly between an effective `TRANSFER_OUT` and its `TRANSFER_IN`/`TRANSFER_RETURN`. `LOST` and `SCRAPPED` are absolutely terminal (never reversible, R5); `RETURNED_TO_SUPPLIER` is terminal for forward transitions but can be undone by reversing the `SUPPLIER_RETURN`. Reversal restores `serialStatusBefore` under the R5 guard (§5), which moves serials `IN_TRANSIT -> IN_STOCK` when a dispatch is cancelled and `IN_STOCK -> IN_TRANSIT` when a receipt leg is reversed. Count posting for a serial-tracked product is rejected when a line has non-zero variance (`23514 serial_count_variance_requires_adjustment`); the operator posts an explicit serial-linked adjustment instead (D26).

## 14. Permissions, runtime grants, audit

Six permission codes (`inventory.read`, `inventory.create_movement`, `inventory.adjust`, `inventory.approve_adjustment`, `inventory.count`, `inventory.manage_reservations`; D16 approved), mapping in §8.2, plus three role seeds in the migration for the default roles already present in DB-1 (no new roles invented).

Runtime grants (explicit in the migration; `stockflow_runtime`):

| Object | Privileges |
|---|---|
| every DB-3 table (`StockBalance`, `StockMovement`, `StockMovementSerial`, `StockReservation`, `StockReservationEvent`, `StockAdjustment`, `InventoryCount`, `InventoryCountLine`, `TransferDiscrepancy`, `IdempotencyRecord`) | `SELECT` only |
| `ProductSerial` (existing) | existing `SELECT, INSERT`; **no** `UPDATE` (status via functions) |
| `ProductLot`, `Product`, `Warehouse`, `StorageLocation`, `AppUser`, `Organization`, `Role`, `UserRole`, `RolePermission` | existing grants + `SELECT` where DEF-17 requires |
| views `stock_balance_available`, `stock_in_transit` | `SELECT` |
| public API functions (§8.1) | `EXECUTE` (PUBLIC revoked) |
| internal helpers (`inventory_has_permission`, `inventory_assert_permission`, `append_inventory_audit`, `inventory_audit_allowed_keys`, ...) | none (owner only; tests exercise these as owner) |

Audit: because posting happens in the database, the audit row is inserted by `append_inventory_audit(...)` in the same transaction (it reuses the AuditLog append-only pattern; `D27`). Events: `inventory.movement.posted`, `inventory.movement.reversed`, `inventory.transfer.group_reversed`, `inventory.reservation.created`, `inventory.reservation.released`, `inventory.reservation.consumed`, `inventory.reservation.expired`, `inventory.adjustment.created`, `inventory.adjustment.submitted`, `inventory.adjustment.approved`, `inventory.adjustment.rejected`, `inventory.adjustment.posted`, `inventory.count.created`, `inventory.count.line_recorded`, `inventory.count.submitted`, `inventory.count.approved`, `inventory.count.posted`, `inventory.discrepancy.created`, `inventory.discrepancy.approved`, `inventory.discrepancy.cancelled`, `inventory.discrepancy.resolved`. The helper validates a flat metadata allow-list (same keys as the TS list plus `movementId`, `movementType`, `legNo`, `productId`, `warehouseId`, `storageLocationId`, `lotId`, `transferGroupId`, `discrepancyId`, `reservationId`, `adjustmentId`, `inventoryCountId`, `operation`). Rejected calls cannot persist their own denial (the transaction rolls back); the service writes a best-effort `DENIED` audit in a separate transaction using the constraint name returned by the database, so `apps/api/src/audit/audit-metadata.ts` gains those keys too.

**Allow-list parity (A7).** The DB helper exposes `inventory_audit_allowed_keys()` (`STABLE` SQL, INVOKER, owner-only, no runtime `EXECUTE`) returning its key set as `text[]`. An owner-connection integration test compares it with `AUDIT_METADATA_ALLOWED_KEYS` from `apps/api/src/audit/audit-metadata.ts` as a **set equality in both directions**, so adding a key on one side without the other fails the build rather than silently rejecting audit metadata at runtime.

## 15. Acceptance and concurrency tests (real PostgreSQL, runtime role)

All run against the migrated test database as `stockflow_runtime` except owner-only assertions.

1. **Per-type delta matrix (item 7).** Table-driven: for every movement type and state variant, post it, assert the exact `(ΔonHand, Δreserved, Δquarantined)` from §3.2 against the balance row, then assert `stock_rebuild_expected()` equals the stored row. This is the direct regression test for review item 1.
2. **Quarantine invariants.** Direct-to-quarantined `RECEIPT`/`CUSTOMER_RETURN`/`PRODUCTION_OUTPUT` leave `available = 0` and `reserved` impossible in the same transaction; HOLD requires available; RELEASE restores availability; `SCRAP`/`SUPPLIER_RETURN` from quarantine reduce both columns; HOLD/RELEASE of an amount exceeding availability/quarantine fail with the named constraint; balance CHECKs reject `reserved + quarantined > onHand` on owner-side writes.
3. **Structural integrity.** Both partial uniques (lot/no-lot) and coexistence; tracking rule on balances/movements/reservations; cross-tenant/cross-product/cross-lot FKs (`23503`); balance and movement CHECKs; movement shape matrix incl. HOLD/RELEASE same-key and WRITE_OFF no-side; append-only (runtime `42501`, owner `55000`) on all three ledgers; `occurredAt` server-set (D14).
4. **Reversal.** Once-only (partial unique), equal quantity, no reversal-of-reversal, rejected types (adjustment, count-line, discrepancy resolution), negative-balance rejection, reservation-linked issue does **not** resurrect the reservation (§5 R4), serial reversal guard (status must equal `statusAfter`, no later link; `SCRAPPED` terminal), transfer `TRANSFER_OUT` cancel-dispatch allowed before any effective `IN`, `TRANSFER_IN` reversal restores residue, `reverse_transfer_group` undo-both atomicity, **concurrent double reversal of the same movement**: exactly one succeeds, the other fails `23505` (or returns the stored response for the same idempotency key) with one reversal row.
5. **Idempotency.** Same key/same payload retry returns the stored response and posts nothing; same key/different payload `23514`; 10 concurrent same-key posts produce one movement and one completion; 10 concurrent different-payload same-key posts produce one success and nine mismatches; `PROCESSING` never observable on a committed row; `(org, idempotencyKey, legNo)` prevents partial duplicates in a multi-leg call.
6. **Counts (countedAt, disjoint buckets).** Snapshot with no movements; **receipt before `countedAt`** (UNQUARANTINED expectation +20, variance -20, balance after = counted); **receipt after `countedAt`** (expectation unchanged, variance 0, balance after = counted + 20 - the direct regression test that post-count movements are preserved); issue before/after `countedAt`; movement exactly at `snapshotAt` excluded and exactly at `countedAt` included; **recount** (movement between the two `countedAt` values is neutralised, later ones preserved); **`QUARANTINE_HOLD` before `countedAt`** (UNQUARANTINED expectation -q, QUARANTINED expectation +q) and **after `countedAt`** (preserved, not variance; both line invariants hold); `QUARANTINE_RELEASE` before/after; **quarantined shortage counted once** (QUARANTINED line variance negative creates `ADJUSTMENT` state `QUARANTINED`, UNQUARANTINED line variance 0; onHand and quarantined each decrease once); quarantined overage; **sum of both lines = physical total** (counted unquarantined + counted quarantined, and post-posting onHand invariant); movement on another key/lot ignored; concurrent posting with the count (committed first and `occurredAt <= countedAt` is included; later blocks and applies after); per-line invariant asserted after posting; zero-variance line produces no movement; negative variance below reserved/quarantined rejected with named constraint; double posting rejected; SoD/permission failures.
7. **Reservations and events.** Lifecycle, partial consumption (D18), available enforcement (including quarantined stock never reservable), expiry sweep, event sign rules and append-only, `SUM(delta)` per reservation invariant, `reserved` rebuild equals stored, consume vs expire race, double consume race, reserve-vs-issue race on the same available quantity.
8. **Permissions (item 5).** For every public function: actor without the required permission -> `42501 inventory_permission_denied`, zero rows written; actor from another organization or INVITED/INACTIVE actor -> `42501 inventory_actor_invalid`; INACTIVE organization -> rejected; SoD approver = creator -> `23514 approval_separation_of_duties`; direct `UPDATE StockAdjustment/InventoryCount/ProductSerial(status)` as runtime -> `42501`; direct `INSERT StockBalance/StockMovement` -> `42501`; `prosecdef`, `proacl` (no PUBLIC `=X/`), and `proconfig` asserted for the function set.
9. **Reconciliation and property test.** After a seeded RNG run of >= 500 mixed valid operations (receipts incl. quarantined, holds/releases, issues, production runs, transfers with discrepancies, reservation lifecycle, adjustments, counts, reversals), `reconcile_stock_balances()` returns zero drift and `stock_in_transit` matches the expected residue; an owner-side balance tamper is reported exactly; in-transit residue never negative.
10. **Definer boundary and rollback.** Runtime `INSERT StockMovement` / `UPDATE StockBalance` / `UPDATE StockAdjustment.status` -> `42501`; owner mutations still blocked by append-only triggers; a forced mid-transaction failure (second transfer leg, count adjustment below reserved) leaves no movement, no balance change, no event, no idempotency record, no audit row.
11. **50 concurrent issues** of 1 against onHand 30 -> exactly 30 succeed, 20 rejected, final onHand 0 and zero drift.
12. **Opposite-order transfers** (A->B and B->A, 20 pairs) -> no deadlock; balances conserved; `pg_locks` wait proofs recorded where applicable. First-balance race: 20 concurrent first receipts on one key -> one balance row and summed quantity.
13. **DEF-14/15/16/18** scenarios as described in §12, including the two concurrency races (first receipt vs tracking-flag change; posting vs placement change).
14. **Lot created in the same transaction (A4).** A receipt whose transaction inserts a new lot for a lot-tracked product (lot insert first, posting function call second) succeeds: the DB-2 trigger takes the exclusive `product:` lock, and the function's later shared request is reentrant (the transaction already holds the exclusive lock) and does not wait; two concurrent first receipts of the same new product serialize on the lot insert. A lot committed before a failed posting remains as an unused zero-stock lot and is reused on a later receipt. A lot insert attempted after the posting locks is not a supported order and is excluded by the service protocol (the test pins the supported order rather than provoking a self-deadlock).
15. **Lazy expiry (A2).** An expired `ACTIVE` reservation that the sweep has not touched is expired by `create_stock_reservation` and by an `ISSUE` in the same transaction; the `EXPIRED` event and `reservedQuantity` reduction are written, the stock becomes available, `reserved = SUM(events)` holds, and two concurrent lazy-expiry callers produce exactly one `EXPIRED` event.
16. **Audit allow-list parity (A7, owner connection).** `inventory_audit_allowed_keys()` equals the TypeScript `AUDIT_METADATA_ALLOWED_KEYS` as a set in both directions.
17. **Serial transit/loss statuses (A6).** DB-3a: `TRANSFER_OUT` -> `IN_TRANSIT`; `TRANSFER_IN` -> `IN_STOCK`; invalid transitions rejected; dispatch cancellation reverses `IN_TRANSIT -> IN_STOCK`; an in-transit serial has no balance row and appears only in the transit view. DB-3b adds `TRANSFER_RETURN` -> `IN_STOCK`, `TRANSFER_WRITE_OFF` -> `LOST`, and rejection of reversing a `LOST`/`SCRAPPED` movement.

## Custom SQL inventory (implementation phase)

Partial unique indexes (§1, §3.1, §5, §6.1, §11); CHECK constraints (balance, movement, reservation, event signs, shape); triggers (tracking, shape, append-only x3, serial transition guard, approval SoD, DEF-18 placement); SECURITY DEFINER posting functions and internal helpers (§8.1); `product_has_stock_evidence` redefinition (DEF-14); views `stock_balance_available`, `stock_in_transit`, `stock_rebuild_expected` (§9); `reconcile_stock_balances`, reservation-invariant check, expiry sweep; 6 permission seeds and role grants; explicit `GRANT`/`REVOKE` (§14) including DEF-17 `SELECT`s. Prisma generates tables, enums, plain indexes, and FKs only; the migrate-diff output is reviewed to ensure custom objects are not dropped and partial indexes are re-added if Prisma cannot see them.

## 16. Decision status

| ID | Decision | Status |
|---|---|---|
| D1 | Posting authority: SECURITY DEFINER functions, runtime has no table writes | **Approved**, extended by item 5 (§8) |
| D2 | Single-row movement with source/dest sides, not double-entry legs | Approved |
| D3 | Reversal whole-movement only | Approved |
| D4 | Quarantine via movement types, one ledger | Approved |
| D5 | Direct-to-quarantine receipts and returns; **production output may land quarantined** | Approved with amendment |
| D6 | Paired transfer legs + `transferGroupId` | Approved |
| D7 | Available exposed as a view | Approved |
| D8 | Idempotency retention 365 days | Approved |
| D9 | `StockMovementSerial` join table | Approved |
| D10 | Serial status set | Approved, **amended**: status set per §13 includes `RETURNED_TO_SUPPLIER`, `IN_TRANSIT`, `LOST` (A6) |
| D11 | Single-line adjustments | Approved |
| D12 | Count variance basis (posting-time balance) | **Rejected** |
| D12' | Variance = snapshot + net movements since `snapshotAt` | **Rejected** (review of revision 2 - algebraically identical to D12) |
| D12'' | Variance = counted - (snapshot + effects in `(snapshotAt, countedAt]`), with server-set `countedAt` per line | **Approved with revision 4 amendment** (disjoint UNQUARANTINED/QUARANTINED buckets; §11.2) |
| D13 | DEF-15 INACTIVE rules | Approved |
| D14 | `occurredAt` server-set only | Approved |
| D15 | READ COMMITTED + explicit locks | Approved |
| D16 | Six permission codes | Approved |
| D17 | In-transit derived, never stored | Approved, amended by item 3 (discrepancy resolution, §10) |
| D18 | Partial reservation consumption | Approved |
| **D19** | Transfer discrepancy document + `TRANSFER_RETURN`/`TRANSFER_WRITE_OFF`, cancel-dispatch reversal rule, paired undo | **Approved with A5** (§5, §10) |
| **D20** | Append-only `StockReservationEvent` makes `reserved` rebuildable | **Approved** (§6.1) |
| **D21** | Reversing a reservation-consuming issue does not resurrect the reservation | **Approved** (§5 R4) |
| **D22** | Reversal exclusions (adjustment, count-line, discrepancy resolution) and serial reversal guards incl. terminal `SCRAPPED` | **Approved** (§5) |
| **D23** | Shared posting locks / exclusive identity-placement locks / global `(class, key)` order and lock matrix | **Approved with A1, A2, A4** (§8.4) |
| **D24** | In-database actor + permission checks, state transitions only through functions, documented app-trust limitation | **Approved** (§8.2) |
| **D25** | Negative adjustment (and count variance) below `reserved`/`quarantined` rejected with named constraint | **Approved** (§11.1) |
| **D26** | Serial count variance requires an explicit serial-linked adjustment; status enum additions | **Approved with A6** (§13) |
| **D27** | Audit rows for inventory events written by a DB helper in the same transaction instead of `AuditService` | **Approved with A7** (§14) |

### Review amendments A1-A7 (incorporated)

| ID | Amendment | Sections |
|---|---|---|
| A1 | Unified idempotency key space: `StockMovement` unique on `(org, operation, idempotencyKey, legNo)`, `operation` column added | 3.1, 7 |
| A2 | Lazy expiry of due-but-unswept reservations in create/consume/issue paths, under the locks, audited | 6, 8.4 |
| A3 | ISSUE-with-reservation shows the projected `-q` reserved delta; event ledger remains authoritative | 3.2 |
| A4 | Lots/serials created before the shared product lock; DB-2-identical key strings; new-lot receipt test | 8.4, 15 |
| A5 | `TRANSFER_RETURN` optional ACTIVE destination in the source warehouse, so DEF-15 cannot trap residue | 3.2, 10 |
| A6 | Serial statuses `IN_TRANSIT` and `LOST` with transitions, terminal rules, reversal rules | 12, 13 |
| A7 | SQL/TypeScript audit allow-list parity asserted by test | 14, 15 |

Awaiting approval of revision 3 (D12'', §17 and A1-A7). DB-3a implementation starts only after that approval; DB-3b only after DB-3a is accepted.

## 17. Implementation split: DB-3a and DB-3b

Two sequential milestones, each with its own migration, integration tests, traceability matrix, test report, and commit. DB-3b starts only after DB-3a is **accepted in writing**, and may only make additive changes to DB-3a objects (enum values, CHECK/trigger extension, new tables/functions/grants).

### 17.1 DB-3a - inventory ledger core

In scope:

- `StockBalance` (partial uniques, CHECKs, tracking trigger), `stock_balance_available`.
- `StockMovement` with `operation`/`idempotencyKey`/`legNo` unique (A1), shape trigger, append-only triggers.
- Movement types: `RECEIPT`, `ISSUE`, `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT`, `TRANSFER_OUT`, `TRANSFER_IN`, `CUSTOMER_RETURN`, `SUPPLIER_RETURN`, `SCRAP`, `QUARANTINE_HOLD`, `QUARANTINE_RELEASE`, `REVERSAL` (no `ADJUSTMENT`/`TRANSFER_RETURN`/`TRANSFER_WRITE_OFF` yet).
- `StockMovementSerial` + serial status enum and guard (DEF-16); `IN_TRANSIT` reachable via transfer legs, `LOST` defined but not yet reachable.
- `StockReservation`, `StockReservationEvent`, lifecycle functions, lazy expiry (A2).
- `IdempotencyRecord` + claim protocol + key space; `post_movement`, `post_production`, `reverse_movement`, `reverse_transfer_group`, reservation operations in the CHECK.
- Reversal rules (§5), including transfer cancel/undo; adjustment/count/discrepancy exclusions are enforced by the links that exist (`reversalOfMovementId`, `transferGroupId`) and extended in 3b.
- Transfers without discrepancies: paired legs, `stock_in_transit` view, residue visible but unresolvable (documented limitation until 3b).
- Reconciliation: `stock_rebuild_expected`, `reconcile_stock_balances`, reservation invariant function.
- DEF-14, DEF-15 (for the types above), DEF-16, DEF-17, DEF-18 - full closure.
- Permissions `inventory.read`, `inventory.create_movement`, `inventory.manage_reservations`; runtime grants and function EXECUTE (§14).
- Audit helper, 3a events, allow-list parity test (A7).
- Tests: §15 tests 1-5, 7, 8 (3a public-function permission subset), 9 (3a operation set), 10 (3a failure subset), 11-16, and 17 (transit part). Count test 6, adjustment/count/discrepancy SoD and D25, reversal exclusions for those links, and the `LOST`/write-off part of test 17 are added in 3b, which also extends the per-type matrix, structural/reversal fixtures, property run, and permission tests.

**DB-3a exit criteria** (all required):

1. Migration generated only via `pnpm db:generate-migration`, reviewed; migrate-diff output shows no dropped custom objects; `pnpm db:migrate` + fresh-chain `pnpm test:integration` pass.
2. All DB-3a integration tests green on real PostgreSQL as `stockflow_runtime` and as owner for the owner-only assertions, covering the 3a subset of tests 1-5, 7-17: permission subset, 3a reconciliation property run, DEF tests, lazy expiry, new-lot receipt, and audit parity; counts reported in the test report.
3. DEF-14, DEF-15, DEF-16, DEF-17, DEF-18 each demonstrated by a named test.
4. `reconcile_stock_balances()` returns zero drift after the 500+ operation property run; `stock_in_transit` residue matches expectation; in-transit residue never negative; `reserved = SUM(events)` per key and per reservation.
5. Runtime privilege matrix asserted: `SELECT`-only on all 3a tables, no table `INSERT/UPDATE/DELETE`, `EXECUTE` only on the public functions, `PUBLIC` revoked, pinned `search_path`, `prosecdef` only on the posting functions.
6. Traceability matrix, test report, README/deployment notes updated; single commit for 3a.
7. Limitation recorded explicitly: transfer residue cannot be resolved until DB-3b.

### 17.2 DB-3b - adjustments, counts, transfer discrepancies

In scope:

- `StockAdjustment` (reasons, SoD, approval/post functions, `ADJUSTMENT` movement, D25).
- `InventoryCount`/`InventoryCountLine` with `countedAt`, disjoint `{UNQUARANTINED, QUARANTINED}` bucket measures (`onHand - quarantined` and `quarantined`), snapshot creation under `place` locks, recount, variance (§11.2), posting and the post-posting measure invariant assertion.
- `TransferDiscrepancy` with approve/cancel/resolve functions, optional return destination (A5), `TRANSFER_RETURN`/`TRANSFER_WRITE_OFF`, `LOST` serial status (A6).
- Enum/CHECK extensions: `ADJUSTMENT`, `TRANSFER_RETURN`, `TRANSFER_WRITE_OFF`; `adjustmentId`/`countLineId`/`discrepancyId` columns + FKs; extension of the reversal trigger to the new exclusions.
- New permissions `inventory.adjust`, `inventory.approve_adjustment`, `inventory.count` plus their role seeds; new idempotency operation values; new audit events (allow-list parity test re-run).
- Tests: count matrix (§15.6); adjustment SoD/D25; discrepancy lifecycle and resolution incl. a deactivated source location; reversal exclusions; permissions; and the 3b extensions of tests 1, 4, 5, 8, 9, 10, 13, 16, and 17 (write-off/`LOST` part). The complete 3a suite reruns as regression.

**DB-3b exit criteria** (all required):

1. Additive migration from the accepted 3a state, reviewed; no dropped custom objects; fresh chain passes.
2. Full 3b test set green **plus** the complete 3a suite as regression.
3. Count tests assert both the variance and `measure(bucket) = countedQuantity + effects after countedAt (excluding the count's own adjustments)` for receipts before/after `countedAt`, recount, boundaries, concurrent posting, `QUARANTINE_HOLD` before/after `countedAt` on both lines, quarantined shortage counted once, and sum of both lines = physical total.
4. Discrepancy resolution succeeds when the original source location is INACTIVE (A5) and when serials are in transit (A6); `LOST` terminal and non-reversible.
5. D25 rejection paths (`adjustment_below_reserved`, `count_variance_below_reserved`) and SoD for adjust/approve/post demonstrated.
6. Permission tests for the three new codes, including direct-write denials.
7. Traceability matrix, report, README/deployment notes updated; single commit for 3b; DB-3 accepted only when both phases pass.




