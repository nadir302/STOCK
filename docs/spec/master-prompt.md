# StockFlow Master Prompt (Coordination / Placeholder)

**Status:** PLACEHOLDER COORDINATION DOCUMENT - full owner master prompt text not stored in repo.  
**Last audit:** 2026-12-17 (Phase 0). Do not treat this file as a complete actionable master specification.

## What this file is
This file records the verified project numbering/coordination context used for coverage tracking. The actual execution instruction used on 2026-12-17 was provided in chat; it is not reproduced here as an invented spec. Requirements below are only those verified from existing repository docs/code.

## Verified numbering (owner-specified; used by coverage matrix)
- Modules 01-15: 01 Organization, 02 Access, 03 Catalog, 04 Procurement, 05 Production, 06 Quality, 07 Warehouse, 08 Inventory, 09 Transfers, 10 Sales, 11 Transportation, 12 Delivery, 13 Returns, 14 Finance/Costing, 15 Analytics/AI
- Workflows A-F: A Procurement, B Manufacturing, C Warehouse Transfer, D Sales, E Returns, F Traceability
- Parts 7-13: 7 API Design, 8 Security, 9 UX, 10 Reporting, 11 AI, 12 Testing, 13 Non-functional

## Verified non-negotiable constraints (from repo docs/governance)
- DB-first, additive migrations only; no `prisma migrate dev`; never rewrite historical migrations silently.
- Fresh `stockflow_test` proof before dev migration; dev backup outside repo (non-overwriting); runtime `stockflow_runtime` for app/tests.
- Preserve DB invariants: `StockBalance` mutable projection only as designed; append-only movement/reservation ledgers; SECURITY DEFINER functions pinned to `pg_catalog, public`; PUBLIC revoked; runtime EXECUTE only on intended public functions; tenant isolation via composite FKs/functions; idempotency claim/complete/replay+payload hash conflict; reconciliation zero drift; audit allow-list parity DB == TS.
- No secrets in logs/reports; no destructive production operations; no deployment.
- No DONE claim without code + verification evidence.

## Audit references
- Coverage matrix: `docs/project-status-coverage.md`
- P0 design: `docs/api/api-foundation-design.md`
- P0 validation report: `docs/api/p0-validation-report.md`
- Deferred/known issues: `docs/backlog-deferred-tests.md` (DEF-30/31/32 etc.)

When the full master prompt text is added by the owner, recheck the coverage matrix and this file for any additional requirement not captured here.
