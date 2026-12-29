# StockFlow 360 — Invoice RAG V1 (local/test-only)

## Status
- Local/test-only V1. **Not production-ready.**
- No cloud embedding APIs. No RAG over unvalidated invoices.

## Scope / source eligibility
Indexed only when `SupplierInvoice.status = VALIDATED`:
- Reviewed/corrected invoice header fields (supplier, invoice number/date/due date, currency, PO ref, subtotal/tax/total)
- Reviewed `SupplierInvoiceLine` fields
- Latest `InvoiceExtraction` raw text / structured extracted data (only as evidence for a validated invoice)

Never indexed: DRAFT, NEEDS_REVIEW, FAILED, REJECTED.

## Architecture
Validated invoice -> ingestion service -> normalize/chunk/hash -> local Ollama embeddings -> Postgres storage (`InvoiceRagDocument`, `InvoiceRagChunk`) -> tenant-safe retrieval (org filter + validated-only filter) -> existing Assistant chat -> answer + citations.

## Storage
- Additive migration: `apps/api/prisma/migrations/20261229150000_o_invoice_rag_v1/migration.sql`
- Tables: `InvoiceRagDocument`, `InvoiceRagChunk` (UUID, organizationId, invoiceId, source hash, model/dims, JSONB embedding, metadata).
- Embeddings stored as JSONB float arrays. pgvector not required for V1.

## pgvector
- Checked disposable test DB (`localhost:5433/stockflow_test`, PostgreSQL 18.7): `vector` extension **not available** (`pg_available_extensions` has no vector; pg_trgm available).
- Safe fallback used: tenant-filtered SQL candidate fetch + in-app cosine similarity. No cross-tenant query.
- To use pgvector later: install extension on target local/test Postgres, add additive migration for vector column/index, keep same metadata/tenant filters.

## Embeddings (local Ollama)
- Endpoint: `POST /api/embeddings` on `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`).
- Model: `OLLAMA_EMBED_MODEL` (default `all-minilm:latest`). Configurable.
- Verified locally: `all-minilm:latest` installed and returned 384-dimension embedding.
- `qwen2.5:1.5b` remains chat model only.
- No model download/pull performed.

## API / permissions
- `GET /api/v1/assistant/rag/status` — requires `invoices.read` (tenant-scoped).
- `POST /api/v1/assistant/rag/reindex` — requires `invoices.manage`; body `{ invoiceId?: uuid }` (omit = reindex all validated invoices for org). Manual/protected.
- Assistant chat `POST /api/v1/assistant/chat` remains `reports.read`; invoice RAG tool runs only when question is invoice-related and user has `invoices.read`.

## Safety
- Tenant isolation: every query filters by authenticated `organizationId`; eligible invoices filtered to `VALIDATED`.
- No user-provided org override.
- No raw file paths/embeddings/raw invoice text in responses.
- Prompt injection: retrieved invoice content treated as untrusted data (<context> delimiters); prompt instructs model to ignore instructions inside evidence.
- No mutations (no approve/pay/post/stock/PO/accounting).
- Bounded top-k/context/input.

## Hardening (this pass)
- **Stale-data protection:** retrieval excludes indexed docs whose stored `sourceHash` no longer matches the current validated source (recomputed from current reviewed fields/lines/latest eligible extraction). Stale chunks are not returned as current evidence; explicit reindex required to refresh.
- **Status/deletion:** retrieval only considers currently `VALIDATED` invoices in-org. If status becomes ineligible, chunks are not retrievable. Invoice deletion cascades to RAG doc/chunks via FK; retrieval also excludes missing/non-validated invoices.
- **Reindex safety:** ineligible in-org invoices clear stale index; unknown/other-org IDs do not leak existence and do not clear cross-tenant data.
- **Embedding/vector validation:** cosine similarity rejects NaN/Infinity/zero-norm/dimension mismatch; retrieval ignores chunks with model/dims mismatch vs query embedding.
- **Logging:** structured metadata only (counts/duration/model/status). No raw invoice text, prompts, full responses, vectors, secrets.

## Performance (synthetic, local)
- In-app cosine benchmark (synthetic): 2000 candidates x 384 dims, topK=5 => ~14ms (local machine, Node). DB candidate fetch + per-doc stale-hash recomputation are bounded (max 500 eligible invoices/docs) but add read cost; acceptable for V1 small volume. Not a production benchmark.

## Automatic indexing decision
- **Deferred (manual reindex retained).** Validation workflow integration was not safely implemented in this pass to avoid coupling validation success to Ollama availability/transactions and because no existing async job/queue infrastructure is used here. Manual protected endpoint: `POST /assistant/rag/reindex` (`invoices.manage`).

## Citations
Each citation includes: invoiceId, invoiceNumber, supplierName, sourceType (reviewed_field|invoice_line|extraction_text), pageNumber/fieldName when available, snippet, score. No invented page numbers.

## Local experiment procedure (controlled, local/test only)
Prereqs:
- Ollama running locally (default `http://127.0.0.1:11434`).
- Models installed: chat `qwen2.5:1.5b` (or `OLLAMA_MODEL`), embedding `all-minilm:latest` (or `OLLAMA_EMBED_MODEL`). Do not auto-download models.
- API/Web pointed to disposable test DB only (`localhost:5433/stockflow_test`); verify TEST DB URLs before DB-touching commands.

Prepare synthetic validated invoice (test DB only):
1. Create/login as a user with `invoices.read` + `invoices.manage`.
2. Create/upload a synthetic supplier invoice and complete normal review/validation flow until status is `VALIDATED` (or use existing validated test invoice in stockflow_test). Use synthetic data only.
3. Trigger manual reindex: `POST /api/v1/assistant/rag/reindex` with `{ "invoiceId": "<uuid>" }` (or empty body for all validated in-org invoices). Requires `invoices.manage`.

Ask questions in Assistant (`/assistant`):
- FR: "Quel est le total de la facture FAC-TEST-001 ?" / "Quel fournisseur pour la facture FAC-TEST-001 ?"
- EN: "What is the total for invoice FAC-TEST-001?" / "Which supplier issued invoice FAC-TEST-001?"

Expected:
- Citations shown (invoice number/supplier/source type/field/snippet, link to invoice) only when validated evidence exists.
- No-evidence question returns clear "no validated invoice evidence found" behavior (no invented values).
- If Ollama unavailable: assistant degrades safely (status/degraded message; no crash, no fake citations).
- Prompt-injection text inside invoice content is treated as data, not instructions.

## Verification commands (local/test only)
- Real Ollama smoke (manual): `/api/tags` shows models; `/api/embeddings` (all-minilm) returns 200 + 384 dims; missing embedding model returns 404; `/api/generate` (qwen2.5:1.5b) returns 200.
- Unit: `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand src/assistant/rag/rag.utils.spec.ts`
- Integration (after DB URL check): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/invoice-rag.integration-spec.ts test/assistant-chat.integration-spec.ts`
- Typecheck: `pnpm --filter @stockflow/api exec tsc --noEmit -p tsconfig.build.json` and `pnpm --filter @stockflow/web typecheck`

## Known limitations
- pgvector not installed in current test DB; similarity uses app-side cosine over tenant-filtered candidates (OK for V1 small volume).
- Reindex is manual/protected (no automatic hook on validation).
- Automated tests use deterministic mock Ollama for control flow; real embedding/chat quality depends on local model and was only smoke-checked manually.
- Not production-ready.
