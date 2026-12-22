# FRONTEND IMPLEMENTATION AUDIT (Phase A)

Date: 2026-12-22
Branch: `backend-finish`
HEAD (audit start): `13cd8b13687c44695f5ece00085bc998891dc7fc` (clean before frontend work)
Repo: `C:\Users\PC WIN 10\Desktop\stockflow`

## 1. Repository baseline
- Monorepo (pnpm workspace): `apps/api` (NestJS/Prisma backend), `apps/web` (placeholder only before this pass), `docs/`.
- Frontend existed as placeholder only: `apps/web/package.json` (name `@stockflow/web`, no dependencies/scripts) + `README.md` ("reserved; initialized in a later phase"). No src, no routing, no UI, no tests, no build config.
- Root scripts target API only (`build/typecheck/test/verify` = API). No existing frontend CI/test/lint scripts.

## 2. Frontend stack (selected, justified by absence of existing stack)
- Vite 7 + React 19 + TypeScript 5 (strict) — minimal, standard, no existing stack to preserve.
- React Router 7 (routing), TanStack Query 5 (server-state/caching), lucide-react (icons).
- Styling: centralized CSS design tokens + global utility classes (`src/styles/tokens.css`, `src/styles/global.css`) — no Tailwind dependency; matches existing "no unnecessary deps" rule.
- No i18n library added (no existing i18n). UI strings are centralized in components/pages; translation architecture documented as follow-up.

## 3. Architecture implemented
- `src/lib/api.ts`: typed fetch client, Bearer token, JSON parsing, ApiError normalization, auto Idempotency-Key for mutating requests (except login/logout), network error mapping. No secrets logged.
- `src/lib/auth.tsx`: session bootstrap (`/auth/me`), login/logout, permission helpers (`hasPermission/hasAnyPermission`), localStorage token+user (existing backend JWT model; no refresh token exists).
- `src/lib/theme.tsx`: light/dark theme, persisted key `stockflow_theme`, system preference fallback.
- `src/layouts/AppShell.tsx`: responsive sidebar/header/breadcrumb/user menu/theme toggle/sign-out; permission-filtered nav.
- `src/app/App.tsx`: protected/public routes; dev-only `/design` route (`import.meta.env.DEV`).
- Pages: Login, Dashboard, Products list/create, Product detail/edit/archive, Inventory balances, Warehouses, Movements, Reports, Admin Users, Audit, module overview (Procurement/Manufacturing/Quality/Transfers/Sales & Delivery), AI Intelligence Center (planned/honest), Design reference, 404.

## 4. Backend/API contract evidence (authoritative)
- OpenAPI: `docs/api/openapi.json` (163 operations, 88 DTO schemas / 90 components total). Contract test exists in API.
- Base `/api/v1`. Auth: `POST /auth/login` (public, rate-limited), `GET /auth/me`, `POST /auth/logout`. Bearer JWT. Idempotency-Key required on business mutating POSTs.
- Standard error envelope `{error:{code,message,requestId,details}}`. 401/403/404/409/429/5xx mapped.
- Modules (real): catalog(11), warehouses(12), inventory(29), manufacturing(10), supply-chain(47 incl. procurement/sales/returns/quality), reports(9), transfers(8), transportation(16), admin(16)+invitation accept, auth(3), health(1).
- Permissions enforced server-side (47-permission catalog). Frontend hides by permission but treats backend as authoritative.

## 5. Endpoint-to-screen mapping (implemented)
| Screen | Endpoints | Permission | Status |
|---|---|---|---|
| Login | `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/logout` | public/authenticated | PASS (real) |
| Dashboard | `/api/v1/products`, `/api/v1/inventory/balances`, `/api/v1/inventory/movements`, `/api/v1/reports/low-stock`, `/api/v1/reports/inventory-valuation` | products.read/inventory.read/reports.read | PASS (real, permission-gated) |
| Products list/create | `GET/POST /api/v1/products`, `GET /api/v1/units`, `GET /api/v1/categories` | products.read/products.manage | PASS (real) |
| Product detail/edit/archive | `GET /api/v1/products/:id`, `POST /api/v1/products/:id/update`, `POST /api/v1/products/:id/archive` | products.read/products.manage | PASS (real) |
| Inventory balances | `GET /api/v1/inventory/balances` | inventory.read | PASS (real) |
| Warehouses | `GET /api/v1/warehouses` | warehouses.read | PASS (real) |
| Movements | `GET /api/v1/inventory/movements` | inventory.read | PASS (real) |
| Reports | 9 report endpoints (load on demand) | reports.read | PASS (real) |
| Admin users | `GET /api/v1/admin/users` | admin.read_users | PASS (real, read) |
| Audit history | `GET /api/v1/admin/audit-logs` | admin.read_audit_logs | PASS (real, read) |
| Procurement/Manufacturing/Quality/Transfers/Sales/Delivery | existing backend endpoints (not all wired) | module perms | PARTIAL (honest overview, no fake actions) |
| AI Intelligence Center | none | none | DEFERRED (planned, no fake AI) |
| /design (dev only) | none | dev-only route | PASS |

## 6. Permission matrix (frontend navigation/guards)
- Products: `products.read` / `products.manage`
- Inventory/Movements: `inventory.read` (+ mutation perms for future actions)
- Warehouses: `warehouses.read`
- Reports: `reports.read`
- Admin users/roles: `admin.read_users` / `admin.read_roles`
- Audit: `admin.read_audit_logs`
- Manufacturing: `manufacturing.read`
- Quality: `quality.read`
- Procurement/Sales/Transfers/Transport: module read perms; nav hidden when absent.
- Backend remains authoritative (403/401 handled).

## 7. Supported / deferred
- Supported end-to-end (real API): auth/session restore/logout, permission-aware nav, dashboard KPIs from real reports, products CRUD-lite (list/create/detail/update/archive), inventory balances, warehouses list, movements list, reports on-demand (9), admin users list, audit list, theme, responsive shell, dev design reference.
- Wired operational consoles (real endpoints, backend-authoritative; some fields manual UUID entry, not full picker UX): Procurement (suppliers create/list, PO create/add-line/submit/approve/reject/cancel, GRN create/record-line/submit/post/reverse), Manufacturing (BOM create/add-line/activate/archive, production order create/record-component/post/reverse with explicit I1-A cost-basis 409 handling), Quality/Returns (inspection create/record-item/approve; customer return create/line/submit/post/reverse; disposition create/approve; approved-scope constraints shown), Transfers (create/add-line/approve/dispatch/receive/cancel), Transportation (vehicle/driver create, delivery shipment create/dispatch/confirm-delivery/report-exception/resolve-exception/cancel DRAFT-only).
- Deferred/not fully wired: rich detail screens/pickers for all relations, sales-order full workflow UI, supplier-return full UI, transfer discrepancy resolution UI, invitations/role assignment admin UI, file upload/download (no verified endpoints), CSV/Excel export, printing, E2E/browser tests, i18n framework, global search backend integration, notifications.
- Blocked by approved scope/business rules (must not be faked): platform org provisioning/auth, supplier-return doc linkage, partial/multi disposition, sampling/CAPA/reopen/quality gates, post-dispatch cancel/return-to-stock/partial-multi-leg/GPS-carrier, FIFO/landed/COGS/subledger, fake AI.

## 8. Test/build/lint commands
- Frontend typecheck: `cd apps/web && npx tsc --noEmit -p tsconfig.app.json` (PASS).
- Frontend build: `cd apps/web && npx vite build` (PASS).
- Frontend lint: NOT CONFIGURED (no eslint config in repo). Not run.
- Frontend unit/E2E tests: NOT CONFIGURED. Not run.
- API tests: not re-run (no backend changes).

## 9. Risks / limitations
- Frontend is a real foundation + core wired modules, not full coverage of all 163 endpoints.
- Token stored in localStorage (matches existing JWT-only backend; no httpOnly cookie session endpoint exists). No secrets logged.
- No refresh token flow (backend does not expose one).
- Some modules shown as honest overviews pending endpoint-by-endpoint wiring.
- No automated frontend tests yet; confidence based on typecheck+build+manual code review.

## 10. Recommended next sequence
1. Wire procurement (suppliers/PO/GRN) end-to-end.
2. Wire manufacturing (BOM/orders/post with I1-A cost-basis error handling).
3. Wire quality inspections and customer-return disposition (approved scope only).
4. Wire transfers/transportation workflows.
5. Add frontend tests (Vitest/RTL) and lint config.
6. Add i18n extraction and CSV export where backend supports.
