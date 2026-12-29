# Safe Test Fixture Architecture

## Components
- `apps/api/scripts/seed-e2e-fixtures.mjs` — creates 2 isolated test orgs + admin users/roles in `stockflow_test`.
- `apps/web/e2e/.auth/fixtures.json` — local gitignored output (secrets). Never committed/logged.
- Existing backend integration helpers remain source of truth for DB fixture patterns.

## Dependency map
`test database (stockflow_test) → test organization → test user/role/permissions → real login API → browser session → authenticated routes`
- test database: EXISTS (docker postgres + prepare-test-db.mjs)
- test organization/user/role: EXISTS via seed script / integration helpers
- authentication: EXISTS (real /api/v1/auth/login)
- browser session: POSSIBLE after backend runtime started with TEST_DATABASE_URL
- authenticated routes: BLOCKED in this session (backend+web runtime not orchestrated)

## Safety
- Script verifies TEST_* DB names == `stockflow_test` before any DB touch.
- Random password generated at runtime, written only to gitignored local file.
- No backdoor, no prod auth bypass, no hardcoded credentials.
