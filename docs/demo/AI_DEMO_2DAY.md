# StockFlow 360 — AI Demo (2-Day, Local Preview)

## Safety
- Use only `localhost:5433/stockflow_test`. Never use the dev/shared/production DB.
- No commit/push/reset/branch switch. No secrets printed.
- AI is read-only: no automatic orders, stock changes, or transfers. Forecasts are advisory previews only.

Verify the test DB env before any DB-touching command (run from repo root):
```powershell
$ok=$true; foreach($k in 'TEST_DATABASE_URL','TEST_MIGRATION_DATABASE_URL'){ $line=(Get-Content .env | Where-Object { $_ -match "^$k=" } | Select-Object -First 1); if(-not $line){ "$k=MISSING"; $ok=$false } elseif($line -match 'localhost:5433' -and $line -match 'stockflow_test'){ "$k=OK" } else { "$k=NOT_SAFE"; $ok=$false } }; if(-not $ok){ exit 2 }
```
Expected output: `TEST_DATABASE_URL=OK` and `TEST_MIGRATION_DATABASE_URL=OK`.

## Labels
- Forecast responses/UI: **PREVIEW - UNAPPROVED** (local preview policy D-01..D-05, provisional).
- Demo data: **SYNTHETIC_DEMO_DATA** (clearly labelled; organisation `demo-forecast-preview`).

## 1) Seed synthetic demo data (recreatable)
```powershell
node apps/api/scripts/seed-forecast-demo.mjs
```
The script resolves the repo-root `.env` itself, refuses any DB other than `localhost:5433/stockflow_test`, and can be re-run safely (it deletes and recreates the `demo-forecast-preview` organisation).

Creates:
- Organisation slug `demo-forecast-preview`, product `SKU-DEMO-001`, warehouse `WH-DEMO`, stock `12`, `minStockLevel` `10`, `maxStockLevel` `50`.
- 40 days of dated demand ending **yesterday (UTC)** relative to today, so the preview is never stale and the stock-out date is in the future.
- An **ACTIVE** demo user (`demo@example.test`) with all permissions, plus login fixtures in the gitignored file `apps/web/e2e/.auth/demo-forecast.json`.

Expected JSON summary includes `"ok":true`, `"label":"SYNTHETIC_DEMO_DATA"`, `"demandEndDate":"<yesterday>"`, `"permissionsGranted":47`. Credentials are never printed.

## 2) Find the demo login (without printing the password)
The only place the generated demo password is stored is the gitignored fixture file `apps/web/e2e/.auth/demo-forecast.json` (ignored by `apps/web/.gitignore`, pattern `e2e/.auth/`).

Show only the non-secret fields (never prints the password):
```powershell
$f = Get-Content apps/web/e2e/.auth/demo-forecast.json -Raw | ConvertFrom-Json
"orgSlug=$($f.orgSlug) email=$($f.email) passwordFieldPresent=$([bool]$f.password) db=$($f.db)"
```
Expected: `orgSlug=demo-forecast-preview email=demo@example.test passwordFieldPresent=True db=stockflow_test`.

Copy the password to the clipboard for manual login (does not display it):
```powershell
$f = Get-Content apps/web/e2e/.auth/demo-forecast.json -Raw | ConvertFrom-Json
$f.password | Set-Clipboard
```
Then sign in at `/login` with:
- **Organization slug**: `demo-forecast-preview`
- **Email**: `demo@example.test`
- **Password**: paste from clipboard (or read it directly from the fixture file).

Re-running the seed rotates the password; check the fixture file again after any seed.

## 3) Run API + Web
Use two terminals from the repo root.

```powershell
# terminal 1 — API (verifies test URLs, sets DATABASE_URL only in the child process,
# starts @stockflow/api "start": nest start, OLLAMA_TIMEOUT_MS=60000 by default)
node apps/web/e2e/start-local-api.mjs

# terminal 2 — Web (Vite, http://localhost:5173, proxies /api to http://localhost:3000)
pnpm --filter @stockflow/web dev
```
- API health: http://localhost:3000/api/v1/health
- Web: http://localhost:5173

Equivalent manual API start (only if you prefer not to use the helper):
```powershell
$env:DATABASE_URL = ((Get-Content .env | Where-Object { $_ -match '^TEST_DATABASE_URL=' } | Select-Object -First 1) -replace '^TEST_DATABASE_URL=', '').Trim()
$env:OLLAMA_TIMEOUT_MS = '60000'
pnpm --filter @stockflow/api start
```
Note: `pnpm --filter @stockflow/api dev` does **not** exist; use `start` (or `start:dev` for watch mode).

## 4) Optional: generate/store forecast preview runs
`POST /api/v1/forecasts/preview/run?limit=10` stores `ForecastRun`/`ForecastPoint` preview rows only (no business mutations). RBAC: `roles.manage` (the existing admin permission). `GET /api/v1/forecasts/preview` is read-only and requires `reports.read`. Both return `PREVIEW - UNAPPROVED` data.

## 5) 5-minute demo script
1. **Login** with the demo login above. If you land back on `/login`, the seed/fixture is stale or the API is pointed at the wrong DB.
2. **/ai (AI Intelligence Center)**: show the `PREVIEW - UNAPPROVED` banner.
   - Open **Forecast preview**: show forecast horizon (lead time + review period), stock `12`, incoming `0`, expected stock-out date (dynamically after today), suggested quantity `74` (API `73.999994`), method `MA7`, warnings, and the `SYNTHETIC` label.
   - History freshness fields: `lastObservedDemandDate`/`historyEndDate` = yesterday, `staleHistory: false`, no `STALE DATA` warning. Old series are zero-filled up to yesterday and flagged with `STALE DATA: ...`.
   - Open **Stock risk / Alerts / Reorder**: evidence only, no automatic action.
   - Open **Anomalies & signals**: heuristic observations, not approved thresholds.
3. **/assistant**: ask FR/EN questions:
   - "Quels produits risquent la rupture ?" / "Which products are at stock risk?"
   - "Show reorder suggestions"
   - "Find product SKU-DEMO-001"
   Show tool evidence (`stock_risk_summary`), status, duration, and degraded-safe behavior when Ollama is unavailable. Figures in the answer must match the DB (`available=12`, `minStockLevel=10`, `maxStockLevel=50`).
4. **Safety point**: read-only tools only; no orders/stock/transfers; tenant-scoped RBAC; local Ollama only.
5. **Limits**: PREVIEW-UNAPPROVED, synthetic demo data, D-01..D-05 provisional; production numeric forecasting not approved.

### Check DB figures used for comparison
```powershell
node apps/api/scripts/demo-db-figures.mjs
```
Read-only, test-DB-guarded. Expected: `available:12`, `onHand:12`, `minStockLevel:10`, `maxStockLevel:50`, `latestDemandDate:<yesterday>`, `yesterdayDemandLines:1`, `yesterdayDemandQty:5`.

## 6) Real Ollama check + warm-up question (local)
Check the local server and that the model is present:
```powershell
Invoke-RestMethod http://127.0.0.1:11434/api/tags
```
Warm up `qwen2.5:1.5b` before the demo (loads the model so the first UI question is fast):
```powershell
$body = @{ model = 'qwen2.5:1.5b'; prompt = 'Reply with the single word OK.'; stream = $false; options = @{ temperature = 0.1; num_predict = 10 } } | ConvertTo-Json -Depth 3
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:11434/api/generate -ContentType 'application/json' -Body $body -TimeoutSec 60 | Select-Object -ExpandProperty response
```
Expected response: `OK` (local CPU warm-up took under 1s; first real prompt can take ~10s, hence `OLLAMA_TIMEOUT_MS=60000`). The assistant uses local Ollama `qwen2.5:1.5b` by default; if unavailable it returns a degraded safe response.

## 7) Automated E2E (starts API + Web itself)
Playwright `webServer` starts both the API (via `e2e/start-local-api.mjs`) and Vite on port `5174` when `E2E_BACKEND=1`; `globalSetup` re-runs the demo seed. The spec logs in as the demo organisation, asserts real `/ai` forecast values (future stock-out date), and checks a real Ollama `/assistant` answer against DB figures.
```powershell
cd apps/web
$env:E2E_BACKEND='1'
pnpm exec playwright test e2e/ai-assistant.spec.ts --reporter=line
```
Stop the manually started terminals first (ports 3000/5174 must be free).

## Quick verification commands
```powershell
pnpm --filter @stockflow/api typecheck
pnpm --filter @stockflow/api test
pnpm --filter @stockflow/web typecheck
pnpm --filter @stockflow/web lint
pnpm --filter @stockflow/web test -- --run
```
