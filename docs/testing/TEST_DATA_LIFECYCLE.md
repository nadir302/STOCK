# Test Data Lifecycle

- Prepare DB: `prepare-test-db.mjs` (recreates only `*_test`).
- Seed E2E fixtures: `seed-e2e-fixtures.mjs` (adds disposable orgs/users; stockflow_test only).
- Cleanup: rerun `prepare-test-db.mjs` for full reset (authorized, stockflow_test only).
- No destructive ops outside stockflow_test.
