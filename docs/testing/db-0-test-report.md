# DB-0 Test Report

> **Historical report.** This records the DB-0 completion run. DB-1 later added the Organization and Access schema, the runtime role, and updated the integration harness so `stockflow_test` is recreated per run and migration history is read as owner. See the [DB-1 test report](db-1-test-report.md) for current results.

- **Date:** 2026-12-15
- **Host:** Windows, Node.js 24.14.1, pnpm 11.8.0
- **Database:** PostgreSQL 18.7 in Docker, host port 5433, healthy
- **Result:** All executed DB-0 checks passed in the final run.

## 1. Toolchain compatibility tests

Run in a throwaway lab under the approved temp directory before versions were pinned.

| Test | Outcome |
|---|---|
| TypeScript 7.0.2 — `nest build` | **Failed** (exit 1): Nest CLI requires the TypeScript programmatic compiler API not exposed by 7.0.2. |
| TypeScript 7.0.2 — Jest/ts-jest | **Failed** (exit 1): ts-jest requires the JavaScript compiler API not exposed by 7.0.2; 0 tests ran. |
| TypeScript 7.0.2 — `pnpm peers check` | **Failed**: `@nestjs/schematics` wants `^6.0.0`; `ts-jest` wants `>=4.3 <7`. |
| TypeScript 7.0.2 — Prisma validate/generate | Passed (exit 0). Not sufficient to adopt. |
| TypeScript 6.0.3 — peer check, ESM lab | Passed: no peer dependency issues. |
| TypeScript 6.0.3 — `nest build`, `tsc --noEmit` | Passed (exit 0). |
| TypeScript 6.0.3 — Jest/ts-jest ESM lab test | 1 suite, 1 test passed. |
| TypeScript 6.0.3 — Prisma validate/generate | Passed (exit 0). |

The failed lab runs also showed that CommonJS test wiring cannot load ESM-only NestJS 12 packages. The accepted configuration is therefore ESM with `NodeNext`.

## 2. Final project verification

Command: `pnpm verify`

Sequence: `prisma:validate` → `typecheck` (includes `prisma generate`) → unit tests → integration tests → build.

| Stage | Result |
|---|---|
| `pnpm install --frozen-lockfile` | Passed, exit 0 |
| `pnpm peers check` | Passed: no peer dependency issues found |
| `pnpm prisma:validate` | Passed: schema valid |
| `pnpm db:migrate` | Passed: applied `20261215000000_db0_baseline` |
| `pnpm db:status` | Passed: 1 migration, database schema up to date |
| `pnpm typecheck` | Passed, exit 0 |
| `pnpm test` | **2 suites passed, 10 tests passed, 0 failed** |
| `pnpm test:integration` | **1 suite passed, 4 tests passed, 0 failed** |
| `pnpm build` | Passed, exit 0 |
| `pnpm verify` (consolidated final run) | **Passed, exit 0** |

### Unit tests: 10 passed

`apps/api/src/config/env.spec.ts` (8 tests):

- Loads valid environment with default port and CORS origin.
- Rejects missing `DATABASE_URL`.
- Rejects non-PostgreSQL URL schemes.
- Rejects invalid `API_PORT` values `0`, `65536`, `abc`, and `3000.5`.
- Accepts explicit port and CORS origin.

`apps/api/src/health/health.service.spec.ts` (2 tests):

- Reports `{ status: 'ok', database: 'up' }` after a successful query and returns a parseable timestamp.
- Throws a sanitized `ServiceUnavailableException` with HTTP 503 when the query fails, without exposing the connection string from the underlying error.

### Integration tests: 4 passed

`apps/api/test/db0.integration-spec.ts`, against the real local PostgreSQL through NestJS, Supertest, Prisma, and `@prisma/adapter-pg`:

1. `GET /api/v1/health` returns HTTP 200 with `{ status: 'ok', database: 'up', checkedAt }`.
2. `20261215000000_db0_baseline` exists in `_prisma_migrations` with a completion timestamp and no rollback timestamp.
3. The `public` schema contains no base tables except `_prisma_migrations`; no business table was created.
4. An interactive Prisma transaction that creates `db0_rollback_probe`, inserts a row, and throws is rolled back; `to_regclass('public.db0_rollback_probe')` returns `NULL` afterward.

## 3. Runtime smoke test

After `pnpm build`, ran `node apps/api/dist/main.js` with the local `.env` and the PostgreSQL container running.

- Nest mapped `{/api/v1/health, GET}` and started successfully.
- Live HTTP request returned:

```json
{"status":"ok","database":"up","checkedAt":"2026-12-15T19:09:50.659Z"}
```

- The test process was stopped after the request. The PostgreSQL container remains running and healthy on port 5433.

## 4. Failures found and corrected during DB-0

| Failure | Resolution |
|---|---|
| TypeScript 7.0.2 incompatible with Nest CLI and ts-jest | Tested and adopted TypeScript 6.0.3 with ESM configuration. |
| CommonJS lab wiring could not load ESM NestJS 12 modules | Switched API, tsconfig, Jest config, and Prisma generator to ESM. |
| pnpm 11 blocked Prisma install scripts | Explicitly allowed `prisma` and `@prisma/engines` builds in `pnpm-workspace.yaml`; denied `@parcel/watcher`. |
| First unit run: `ReferenceError: jest is not defined` in 2 tests | ESM Jest does not inject the `jest` global. Replaced `jest.fn()` with plain async functions; rerun passed 10/10. |

## 5. Not executed / not yet proven

- No inventory or business-invariant tests, because no business schema exists.
- No concurrency, load, performance, or backup/restore tests.
- No test with PostgreSQL actually stopping mid-request; the 503 path is covered by a unit test with a failing query function.
- No CI pipeline execution, container image build for the API, or deployment test.
- No frontend build or end-to-end browser tests.
- Prisma's CLI printed an update notice for 8.0.0-rc.43; it was not installed or evaluated.
