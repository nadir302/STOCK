# Investigation: `pg` DeprecationWarning from `@prisma/adapter-pg`

- **Date:** 2026-12-15
- **Status:** Investigated, no stable fix available; pinned versions unchanged
- **Affected versions:** `@prisma/adapter-pg` 7.10.1, `pg` 8.23.1, Prisma Client 7.10.1

## Summary

The warning is real and is emitted by `pg@8.23.1` when Prisma issues more than one query concurrently on the same `pg.Client`/transaction connection. In the current pinned stack, `pg` still queues those calls FIFO on the single connection, so SQL execution remains serialized on one backend connection; explicit sequential interactive transactions are correct and did not warn. The warning is a forward-compatibility problem: `pg@9.0` will remove this queueing. No patched stable release currently exists. A dev release of `@prisma/adapter-pg` (`7.11.0-dev.18`) contains a query serializer for client/transaction queryables, but upgrading to a dev tag requires explicit approval and a full verification run.

## Exact warning

```text
DeprecationWarning: Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0. Use async/await or an external async flow control mechanism instead.
```

Observed stack with `NODE_OPTIONS=--trace-deprecation`:

```text
at Client.query (.../node_modules/.pnpm/pg@8.23.1/node_modules/pg/lib/client.js:780:7)
at PgTransaction.performIO (.../node_modules/.pnpm/@prisma+adapter-pg@7.10.1/node_modules/@prisma/adapter-pg/dist/index.mjs:645:40)
at PgTransaction.queryRaw (.../node_modules/.pnpm/@prisma+adapter-pg@7.10.1/node_modules/@prisma/adapter-pg/dist/index.mjs:595:41)
at .../@prisma/client/runtime bundled query-interpreter.ts:202
at e.#withChunkTransaction [as interpretNode] (... query-interpreter.ts:196)
at ... query-interpreter.ts:261:39
at Array.map (<anonymous>)
```

The repository's normal integration run also emitted the warning once in `db1-integration-1.log`; it is not limited to trace mode.

## Trigger and cause

- `pg@8.23.1` emits the notice in `lib/client.js` when `this._queryQueue.length > 0 && !this.pipeline`, then pushes the new query onto `_queryQueue`. That means another query is already queued or executing on this `Client`.
- `@prisma/adapter-pg@7.10.1` `PgQueryable.performIO` calls `this.client.query(...)` directly for both the pool adapter and `PgTransaction`; it has no query lock (`dist/index.mjs` lines 641-665 and 595/645).
- Prisma's query interpreter `join` node runs child query interpretations through `Promise.all` (`query-interpreter.ts:251-265`), and chunked statements are handled through `#withChunkTransaction`. A query plan that loads multiple relation branches (or runs multiple rendered chunks) can therefore call `queryRaw` more than once before the first query completes, on the same `PgTransaction` connection.

Concrete reproducibility in this repository:

```powershell
$env:NODE_OPTIONS='--trace-deprecation'
node --experimental-vm-modules ./node_modules/jest/bin/jest.js `
  --config ./jest.integration.config.cjs --runInBand db1-prisma-relations
```

Result: `2 passed`, warning emitted from the relation-loading spec (`include` of Department parent/children and AuditLog actor relations). The same probes for the other DB-1 specs and a simple interactive `$transaction` with sequential awaited operations emitted no warning. When `db1-prisma-relations` previously used nested-connect writes as well, the warning was also present; rewriting its writes to v1 scalar keys did not remove it, so relation-loaded query plans are sufficient to trigger it.

## Version status (checked 2026-12-15)

| Package | Dist-tag / version checked | Finding |
|---|---|---|
| `@prisma/adapter-pg` | `latest` = `7.10.1` | Installed version. No query serialization in `PgQueryable.performIO`. |
| `@prisma/adapter-pg` | `dev` = `7.11.0-dev.18` | Tarball inspected: adds `serializeQueries = true` and a promise-based `#queryLock` in `PgQueryable.performIO`; `PrismaPgAdapter` sets `serializeQueries = false` (pool handles its own concurrency); `PgTransaction` adds closed-transaction/running-statement guards. The source comment states: "`pg.Client` and `pg.PoolClient` are single connections and don't support concurrent queries (deprecated in pg@8, an error in pg@9), so queries must be serialized. `pg.Pool` handles concurrency itself and must not be serialized." |
| `@prisma/adapter-pg` | `8.1.0-dev.12` | Tarball inspected: does **not** contain `serializeQueries`/`#queryLock`; `performIO` still calls `this.client.query` directly. |
| `pg` | `latest` = `8.23.1` | Installed version. Emits the warning; still queues FIFO. |
| `pg` | `beta` = `8.14.2-alpha.1` | No `9.0` release exists. |

No patched **stable** release exists. `7.11.0-dev.18` is a prerelease and was not installed or wired into the project. Package pins remain `@prisma/adapter-pg@7.10.1` and `pg@8.23.1`.

## Does it affect locking or correctness for interactive transactions?

**Current pinned versions (`@prisma/adapter-pg@7.10.1` + `pg@8.23.1`): no correctness or locking change observed.**

- The warning comes from calls queued on one `pg.Client`. PostgreSQL still receives statements one at a time on that backend; `pg@8` runs the queue in FIFO order. The statements are not interleaved on the wire and the transaction cannot accidentally switch connections/backends.
- A Prisma interactive transaction acquires one connection and wraps it in `PgTransaction`; all statements including `BEGIN`/`COMMIT`/`ROLLBACK` run on that same `pg.Client`. Locks taken by statements in that transaction are ordinary PostgreSQL transaction locks held until commit/rollback. The client-side duplicate-call queueing does not commit, rollback early, or release a connection.
- Explicit sequential `await` calls inside `prisma.$transaction(async (tx) => ...)` did not emit the warning in our probe. Prisma plans that issue concurrent `queryRaw` calls inside a transaction (for example relation includes using join branches) do warn, but under `pg@8` they remain serialized by the driver queue.
- The dedicated two-connection race tests (department cycle and last `ORG_ADMIN`) use `pg.Client` directly, not the adapter, and were unaffected.

**Forward risk:** `pg@9` removes this queueing, and Prisma's query plans in `@prisma/adapter-pg@7.10.1` can rely on it. Upgrading `pg` to 9 while keeping the 7.10.1 adapter would make such concurrent calls fail rather than silently queue. Until an adapter release with serialization is adopted, keep `pg` pinned to 8.23.1 and avoid raising pg's major version independently.

## Recommendation

1. Keep the current pins; do not adopt the dev prerelease without explicit approval.
2. Track the dependency item in [deferred backlog](../backlog-deferred-tests.md) under dependency maintenance: upgrade `@prisma/adapter-pg`/Prisma Client when a stable release includes query serialization for `PgQueryable`, then run `pnpm verify` plus the relation spec under `NODE_OPTIONS=--trace-deprecation` to confirm the warning is gone.
3. Do not upgrade `pg` to 9 independently of the adapter fix.
4. Existing interactive transactions in DB-1/DB-2 remain correct on the pinned stack; future inventory transactions should still avoid `Promise.all` over operations sharing one interactive `tx` client and use sequential awaits within the transaction.
