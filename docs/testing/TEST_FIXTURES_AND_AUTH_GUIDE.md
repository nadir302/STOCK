# Test Fixtures & Auth Guide

## Current state
- Backend integration tests provision fixtures/users/tenants programmatically via test helpers (`apps/api/test/helpers/*`).
- No hardcoded real credentials. No production backdoor.

## Gap (blocking browser E2E)
- Playwright backend-connected E2E requires a safe, documented test-user provisioning flow (or env-provided test credentials created by an approved fixture script). Not implemented.
- Do NOT invent credentials or bypass production auth.

## Safe next step (authorized)
- Add a test-only fixture seed script that runs ONLY when TEST_* DB names are verified as `stockflow_test`, creates disposable tenants/users/roles for E2E, and prints no secrets.
