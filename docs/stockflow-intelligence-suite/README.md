# StockFlow 360 — Intelligence Suite Blueprint

**Status:** BLUEPRINT + POLICY-NEUTRAL FOUNDATIONS - the blueprint remains design-only; a policy-neutral forecast readiness/data-quality foundation is now implemented without approving any open demand policy (see [12-feature-status-matrix.md](12-feature-status-matrix.md)).
**Repository:** `C:\Users\PC WIN 10\Desktop\stockflow`
**Branch:** `backend-finish`
**HEAD at audit:** `ca630a4cfabd0c94181275e9e1f9bb8eb408c47d`
**Audit timestamp:** `2026-12-28T17:14:31+01:00`
**Scope:** repository audit, product specification and implementation blueprint for an Intelligence Suite integrated into the existing StockFlow 360 ERP.

---

## 1. Initiative overview

StockFlow 360 is an existing multi-tenant ERP (NestJS 12, Prisma 7, PostgreSQL, React 19, Vite 7, TanStack Query 5). This blueprint describes how to add an Intelligence Suite **on top of the existing application**, without rewriting it, without weakening its security model, and without letting AI or QR scanning bypass existing workflows.

Labels used throughout all documents:

| Label | Meaning |
|---|---|
| `VERIFIED` | Confirmed in source code, migrations, contracts or tests. Always paired with an exact file reference. |
| `PARTIALLY_IMPLEMENTED` | Some infrastructure exists, gaps remain. |
| `MISSING` | Inspected and confirmed absent. |
| `PROPOSED` | New capability, contract or schema recommendation. Not implemented. |
| `BLOCKED` | Requires a missing contract, dependency or business decision. |
| `UNKNOWN` | Cannot be verified without database/runtime access. `UNKNOWN` is not `MISSING`. |

---

## 2. Business goals

1. **7-day demand forecasting (TOP PRIORITY)** per product × warehouse, deterministic baseline first, optional LightGBM only after reproducible backtesting proves a reliable gain.
2. **Stock risk and reorder recommendations** using verified stock, reservation, order and supplier timing data; suggestions only.
3. **QR-based stock management** as identification/navigation for warehouse operations, never as authorization or automatic movement.
4. **Supplier invoice intelligence** with local PDF text extraction, Tesseract OCR and optional local Ollama fallback, strict validation, three-way matching PO ↔ GRN ↔ invoice, and mandatory human review.
5. **Organization-aware AI assistant** using whitelisted read-only tools behind existing NestJS auth, permissions and tenant isolation; local Ollama only.
6. **Anomaly detection, data quality, smart alerts and traceability** built from deterministic rules first.

Original documentation mission non-goals: implementing modules, creating migrations, installing dependencies, connecting to databases or modifying existing source/tests/docs. In a later authorized implementation pass outside that original documentation mission, the policy-neutral forecast readiness foundation was added (see [12](12-feature-status-matrix.md)); no demand policy was approved and no migration was created.

---

## 3. Module map

| Module | Primary documents | Current repo status |
|---|---|---|
| Repository audit | [01-repository-audit.md](01-repository-audit.md) | VERIFIED baseline captured |
| Product specification | [02-product-specification.md](02-product-specification.md) | PROPOSED |
| AI Intelligence (forecast, risk, reorder, anomalies) | [03-ai-intelligence-architecture.md](03-ai-intelligence-architecture.md) | PARTIALLY_IMPLEMENTED (policy-neutral readiness/data-quality foundation and pure baseline/backtest helpers; numeric forecasts, risk/reorder/anomalies still proposed/blocked) |
| QR stock management | [04-qr-stock-management.md](04-qr-stock-management.md) | MISSING (proposed) |
| Supplier invoice intelligence | [05-invoice-intelligence.md](05-invoice-intelligence.md) | MISSING (proposed) |
| AI assistant | [06-ai-assistant.md](06-ai-assistant.md) | MISSING (proposed) |
| Database & API design | [07-database-and-api-design.md](07-database-and-api-design.md) | PROPOSED |
| Frontend UX | [08-frontend-ux.md](08-frontend-ux.md) | PROPOSED |
| Security & testing | [09-security-and-testing.md](09-security-and-testing.md) | PROPOSED test plan |
| Implementation roadmap | [10-implementation-roadmap.md](10-implementation-roadmap.md) | PROPOSED |
| Open decisions | [11-open-decisions.md](11-open-decisions.md) | OPEN |
| Feature status matrix | [12-feature-status-matrix.md](12-feature-status-matrix.md) | VERIFIED baseline + proposed |

---

## 4. Current implementation status (short)

- The ERP core is **VERIFIED existing**: auth/sessions, RBAC, tenant isolation, catalog, warehouses, inventory ledger, reservations, adjustments, counts, transfer discrepancies, purchasing, receiving, quality inspections, sales, shipments, returns, transfers, manufacturing, transportation/delivery, costing, reports, audit, idempotency. See [01-repository-audit.md](01-repository-audit.md).
- The **AI Center `/ai` page is now a read-only forecast-readiness and demand data-quality view** (`apps/web/src/pages/IntelligencePage.tsx`, route `/ai` in `apps/web/src/app/App.tsx`, gated by `reports.read`). It calls `GET /api/v1/forecasts/readiness` and explicitly shows the unapproved policy boundary; no numeric forecasts, assistant, risk, reorder or anomaly UI/API exists. Pure deterministic baseline/backtest/coverage helpers live in `apps/api/src/forecasts/` and are unit-tested; no forecast tables, migrations or permissions were added.
- **No supplier/customer invoice model, no upload endpoint, no file storage** exists.
- **No QR generation/scanning code** exists.
- **Reports** offer 9 read-only tenant-scoped GET endpoints protected by `reports.read` and are the primary reusable pattern.

---

## 5. Key architectural principles

1. **NestJS remains the authority** for authentication, authorization, validation, tenant scoping, business rules and audit.
2. **Existing workflows stay untouched**: QR, invoices and forecasts may suggest or pre-fill, but every stock movement must pass through existing authorized document workflows (receipts, shipments, transfers, counts, adjustments).
3. **No LLM direct database access, no LLM-generated SQL.** The assistant may only call whitelisted read-only tools.
4. **Local-only LLM for this project**: Ollama only; no cloud provider; RAG deferred; no vector database.
5. **Deterministic first**: baselines, rules and formulas come before any ML or LLM. `NEEDS_DATA` is a valid output.
6. **Demo isolation**: synthetic data must carry `isDemo=true` and `dataSource='DEMO_SYNTHETIC_V1'`, must stay out of core ERP tables, and must be visibly labeled.
7. **Additive only**: future migrations would be new additive migrations; historical migrations are never edited; `stockflow_runtime` stays read-only with narrow `GRANT EXECUTE` on reviewed functions.
8. **Reuse before new infrastructure**; every proposed addition is justified in the Reuse-or-Justify tables in [07-database-and-api-design.md](07-database-and-api-design.md) and [10-implementation-roadmap.md](10-implementation-roadmap.md).

---

## 6. Documentation index

1. [README.md](README.md) — this document
2. [01-repository-audit.md](01-repository-audit.md)
3. [02-product-specification.md](02-product-specification.md)
4. [03-ai-intelligence-architecture.md](03-ai-intelligence-architecture.md)
5. [04-qr-stock-management.md](04-qr-stock-management.md)
6. [05-invoice-intelligence.md](05-invoice-intelligence.md)
7. [06-ai-assistant.md](06-ai-assistant.md)
8. [07-database-and-api-design.md](07-database-and-api-design.md)
9. [08-frontend-ux.md](08-frontend-ux.md)
10. [09-security-and-testing.md](09-security-and-testing.md)
11. [10-implementation-roadmap.md](10-implementation-roadmap.md)
12. [11-open-decisions.md](11-open-decisions.md)
13. [12-feature-status-matrix.md](12-feature-status-matrix.md)

---

## 7. Important disclaimer

Every API endpoint, database table, permission, module name, screen and test still listed as `PROPOSED` in this suite is a design recommendation. The only implemented AI Intelligence foundation is the policy-neutral forecast readiness/data-quality endpoint, pure deterministic helpers/tests and `/ai` readiness view (evidence in [12](12-feature-status-matrix.md)). No migration was created, no demand policy was approved, and numeric forecasts/recommendations/automation remain unavailable; production readiness remains `UNKNOWN`.
