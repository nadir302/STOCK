# Authenticated Playwright Setup

## Prereqs
- stockflow_test available. Verify TEST_* DB names == stockflow_test before every DB-touching command.
- Seed fixtures (after DB-name verification): cd apps/api && node scripts/seed-e2e-fixtures.mjs (writes gitignored pps/web/e2e/.auth/fixtures.json; no secrets printed).

## Start runtime (test-only)
1. Verify TEST_* db names = stockflow_test (print names only).
2. Start API with test env (set DATABASE_URL= in-process only; test-only auth secrets via env). Confirm API health.
3. Start web: cd apps/web && ='http://localhost:3000'; npx vite --port 5174 --strictPort (adjust if API port differs).
4. Run Playwright: cd apps/web && ='1'; ='http://localhost:5174'; npx playwright test.

## Evidence (2026-12-22)
- Real backend-connected run: 10 passed, 0 failed (login org A/B, session refresh, logout, post-logout redirect, invalid password, protected redirect, axe smoke, mobile).

## Safety
- Never print secrets/tokens/passwords. Fixture file is gitignored.
- Never use dev/prod/Neon/shared/customer DB.
