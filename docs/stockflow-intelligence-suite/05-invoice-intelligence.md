# 05 — Supplier Invoice Intelligence

**Status:** PROPOSED design. The repository has **no** supplier/customer invoice model, invoice API, file upload/storage, document viewer, OCR dependency or local LLM integration (`MISSING`; evidence in [01-repository-audit.md](01-repository-audit.md)).
**Scope:** local-first supplier invoice import, extraction, confidence, three-way matching (`Purchase Order ↔ Goods Receipt ↔ Supplier Invoice`), mandatory human validation and audit — with no accounting posting, payment, stock movement or automatic Purchase Order.
**Companion documents:** [Product specification](02-product-specification.md) · [Database & API](07-database-and-api-design.md) · [Frontend UX](08-frontend-ux.md) · [Security & testing](09-security-and-testing.md)

---

## 1. Verified baseline and gaps

Verified facts that constrain the design:

- `Supplier`, `PurchaseOrder`, `PurchaseOrderLine`, `GoodsReceipt`, `GoodsReceiptLine`, `QualityInspection` exist (`apps/api/prisma/schema.prisma`). `PurchaseOrderLine` has `orderedQuantity`, `receivedQuantity`, `returnedQuantity`, `overReceiptTolerance`, `unitPrice`, `currencyCode`, `expectedDate`; `GoodsReceipt` has `status` (`DRAFT`/`POSTED`/`REVERSED`), `postedAt`.
- `Supplier` has `code`, `name`, `taxId`, `currencyCode`, `paymentTerms`, contacts — no invoice model and no `Invoice`/`InvoiceLine` table or Prisma model exists.
- No file upload handling exists in `apps/api` (`multer`/`FileInterceptor` absent), no storage integration, no document viewer in `apps/web`.
- No OCR/PDF/AI client dependencies exist; no background job framework exists (only `SessionRevocationCleanupService` uses `setInterval`).
- Existing write patterns: `stockflow_runtime` is read-only and writes happen through `SECURITY DEFINER` SQL functions with `append_inventory_audit` and idempotency claim/complete; `configureApp` applies Helmet, CORS allow-list, body limits, `ValidationPipe`, strict DTO pipes on write controller handlers, and global prefix `api/v1` (see `apps/api/src/configure-app.ts`).
- Functional currency: `OrganizationSettings.currencyCode` (default `USD`); supplier/PO lines carry optional currency codes. FX conversion does not exist in the repository — do not assume it.

All invoice-related tables, endpoints, states, permissions and screens below are **PROPOSED** and absent today.

---

## 2. Scope boundaries

### 2.1 In scope (proposed Phase 3)

- Supplier invoices (accounts payable) uploaded as PDF (digital or scanned) — **default proposed scope**. Customer invoices (accounts receivable) are **not** included unless Product Owner decides otherwise (open decision).
- Local document storage and local text extraction/OCR; optional local Ollama fallback for ambiguous fields.
- Human validation and three-way matching against existing PO and GRN data.
- Invoice discrepancy findings, audit trail, searchable invoice list.

### 2.2 Explicitly out of scope / forbidden automation

- No automatic accounting journal posting or ERP financial posting.
- No payment initiation, bank details verification or payment status.
- No automatic stock movement, receipt posting, return, or Purchase Order creation/modification.
- No automatic invoice validation without a human decision.
- No cloud OCR/LLM/API calls; no data exfiltration outside the local machine.
- No invoice record written into existing ERP operational tables (new additive tables only).

---

## 3. Local extraction pipeline (PROPOSED)

Pipeline stages, all local:

1. **Upload and quarantine**
   - `POST /api/v1/supplier-invoices` (multipart upload; new endpoint, `PROPOSED`; consistent with [07](07-database-and-api-design.md) §3.3) requires auth + `invoices.manage` (or configured equivalent), tenant scope from token.
   - Validate size (bounded, configurable; e.g. proposal ≤ 20 MB, max pages to be decided), extension **and** magic bytes, only allow-listed types (`application/pdf`, and image types if scanned uploads are allowed; PDF-only is the recommended default).
   - Reject encrypted/password-protected or malformed files with clear errors.
   - Store with a generated opaque filename outside any public/static web root; per-organization directory or object key; never trust client filename/path; no path traversal.
   - Compute SHA-256 content hash for duplicate/evidence tracking.
   - No antivirus engine is installed; document this limitation and treat uploaded files as untrusted. Before production, add local malware scanning or strict isolated storage/preview policy (open decision / `BLOCKED` for production readiness if required by security owner).
   - Create `SupplierInvoice` row in proposed state `DRAFT`, then enqueue/trigger extraction.

2. **Text extraction**
   - Digital PDF: extract embedded text locally (for example `pdfjs-dist`, `pdf-parse` or a local Poppler `pdftotext` subprocess — candidate libraries to evaluate in Phase 3; none installed now). Record per-page text and whether a usable text layer exists.
   - Scanned/image PDFs: render pages locally to images (e.g. Poppler/pdfium — not installed; candidate) and run **Tesseract OCR locally** (system binary or WASM; evaluate CPU time and packaging). OCR is local-only; no cloud OCR.
   - Bound resource use: page limit, pixel/DPI limit, per-document timeout, process isolation and temp-file cleanup; avoid shell interpolation of filenames (use `spawn` argument arrays).
   - If text extraction/OCR fails or yields empty/garbled text → extraction status `FAILED`/`LOW_QUALITY`, invoice moves to `NEEDS_REVIEW` with explicit reason; no fabricated fields.

3. **Deterministic parsing**
   - Rule-based/layout-aware parsing per supplier template where available; generic fallback using labeled anchors (e.g. "Invoice number", "Total", "Tax", date formats, currency symbols/codes) and table line parsing.
   - Normalize dates using detected locale/document format and validate calendar dates; store ISO dates plus raw text evidence.
   - Normalize decimal separators (`1.234,56` vs `1,234.56`) and currency codes; store amounts as exact decimal strings/`NUMERIC`, never JS floating point for money.
   - Record for every extracted field: raw value, normalized value, source page, bounding box/text span if available, extractor (`PDF_TEXT`, `OCR_TESSERACT`, `RULE`, `OLLAMA_FALLBACK`), confidence and status (`EXTRACTED`, `UNCERTAIN`, `NOT_FOUND`, `CONFLICT`).
   - Never guess a currency: use explicit code/symbol with supplier/PO context verification; if ambiguous, mark uncertain.

4. **Optional local Ollama fallback**
   - Only for fields the deterministic pipeline could not extract confidently (or for supplier template suggestions), invoked locally on a bounded text excerpt (not images unless a local vision model is explicitly approved; default text-only).
   - Prompt must delimit untrusted invoice text and instruct strict JSON-only output matching a schema; however, output is **untrusted**: validate against the strict schema, reject unknown fields/wrong types, require each value to be traceable to a substring or page span, and leave missing values `null` (never invent).
   - No tools, no DB access, no network; model output cannot call APIs or trigger writes.
   - A model-suggested value is at best low/medium confidence and always requires human review. If Ollama is unavailable/timeout → skip fallback and proceed to `NEEDS_REVIEW`; deterministic extraction must remain fully functional without Ollama.
   - Prompt injection inside an invoice (e.g. text telling the model to approve or change totals) must not alter control flow; the model only proposes field values, which are validated deterministically and reviewed by a human.

5. **Strict schema validation and cross-checks**
   - Validate required fields, types, currency, line arithmetic, tax arithmetic and totals deterministically:
     - `subtotal + taxAmounts − discounts ≈ total` within a documented rounding tolerance (e.g. ±0.01 or per-currency minor-unit tolerance, to decide);
     - each line `quantity × unitPrice` (minus line discount if present) matches line net/tax basis within tolerance;
     - tax rate/amount consistency where both are present;
     - invoice date/due date plausibility and order (`dueDate >= invoiceDate`).
   - Any mismatch is a deterministic finding (`INVALID_TOTALS`, `TAX_MISMATCH`, etc.), not auto-corrected. **Totals are computed by deterministic code from extracted quantities/prices, never by the LLM.**
   - Validate extracted supplier against existing `Supplier` master records (code/taxId/name fuzzy candidates); never auto-create a supplier.

6. **Confidence scoring**
   - Field-level confidence combines extractor source and deterministic checks; examples (proposal): exact template/digital text anchor = high; OCR match with checksum/arithmetic = medium; fuzzy/LLM fallback = low; failed/conflicting = uncertain.
   - Store numeric score (0..1) and band (`HIGH`/`MEDIUM`/`LOW`) plus reasons; thresholds and exact scoring formula are open decisions. Confidence never authorizes validation by itself.
   - Overall extraction confidence is derived but never overrides field-level uncertainty; low-confidence or not-found required fields force `NEEDS_REVIEW`.

7. **Human review**
   - Every invoice reaches `NEEDS_REVIEW` and requires an explicit human action to become `VALIDATED` or `REJECTED` (see §6). Corrections are stored with field history and audit evidence.

---

## 4. Extracted fields (PROPOSED schema)

| Field | Type / notes | Required for validation (proposed) | Validation / evidence |
|---|---|---|---|
| Supplier identity | Matched `Supplier.id` + printed name/taxId | Yes | Must match an existing supplier in the org (or be unresolved → finding); taxId/code/name evidence |
| Supplier invoice number | Normalized string | Yes | Trimmed, case-folded for duplicate detection, original preserved |
| Invoice date | ISO date | Yes | Parsed date + raw evidence |
| Due date | ISO date / null | Recommended | Must not precede invoice date if both present |
| Currency | ISO 4217 string | Yes | Must be a valid 3-letter code; compare to supplier/PO currency |
| PO reference (optional printed) | string / null | No | Used to suggest PO; manual selection allowed if ambiguous |
| Line product reference | printed SKU/ref/text | Yes per line | Match to existing `Product` within org; unresolved line → finding, never auto-create product |
| Description | string | Informational | For reviewer context |
| Quantity | decimal | Yes per line | > 0; compare to ordered/received quantities |
| Unit | string / mapped unit | Recommended | Compare to `Product.baseUnitId`/PO line base unit; unit mismatch flagged |
| Unit price | decimal | Yes per line | Compare to PO line `unitPrice` |
| Discounts | decimal / line or document level | Optional | Affects net math; parsed explicitly, else uncertain |
| Tax rate and tax amount | decimal / per line or document | Recommended | Validate arithmetic; missing tax flagged if totals imply tax |
| Subtotal / tax total / total | decimal | Yes (total; subtotal/tax recommended) | Arithmetic cross-check; exact decimal |
| Payment terms / IBAN / notes | informational | No | Not used to trigger payments; IBAN handling needs privacy review if stored |
| Raw extraction/document metadata | JSON + pages + hash | Yes | Audit evidence, store schema version |

Storage for amounts: `NUMERIC(18,6)` or appropriate decimal matching existing money fields (`unitPrice Decimal(18,6)`); never floating-point for computed validation.

---

## 5. Three-way matching `PO ↔ GRN ↔ Invoice`

### 5.1 Matching process

Inputs: validated invoice header/lines (or extracted candidates), selected Purchase Order (from printed PO number or manual reviewer choice), linked posted Goods Receipt lines, and Supplier master.

1. **Supplier match:** invoice supplier must match PO supplier (`supplierId`); if unmatched/ambiguous → `UNKNOWN_SUPPLIER`/`SUPPLIER_MISMATCH` finding.
2. **PO selection:** match printed PO number to `PurchaseOrder.poNumber` within org; if absent/ambiguous, reviewer selects PO (audited). Multiple candidate POs shown with evidence.
3. **Receipt evidence:** collect `GoodsReceipt` lines with `status = 'POSTED'` (exclude `REVERSED`) linked to PO lines; include quantities and posted timestamps. Draft receipts do not count as received goods. Quality status may be shown as context; decide whether failed/quarantined receipts count for matching (open decision; default match posted received qty and flag quality context).
4. **Line matching:** by extracted product reference/SKU to PO line `productId`; unmatched lines flagged `UNMATCHED_LINE`, never matched by fuzzy guess without reviewer confirmation. Line-level matching also considers unit/base unit and line-level price.
5. **Quantity comparison:**
   - ordered = `PurchaseOrderLine.orderedQuantity`;
   - received = sum of posted non-reversed `GoodsReceiptLine.receivedQuantity` for that PO line (minus returns? `PurchaseOrderLine.returnedQuantity`/supplier returns exist — decide net received treatment; display both gross and net);
   - invoiced = sum of invoice line quantities mapped to the PO line (cumulative across already-validated invoices for that PO line, plus this invoice) — cumulative over-invoicing detection requires aggregating validated invoices.
   - findings: over-invoicing quantity beyond ordered/received (with tolerance defaults to decide), invoiced without receipt, receipt without invoice (informational), partial receipts.
6. **Price comparison:** invoice `unitPrice` vs PO line `unitPrice`; flag differences beyond tolerance (absolute/relative tolerance to decide). Currency must match; if not, flag `CURRENCY_MISMATCH` rather than converting (no FX engine verified).
7. **Tax and totals:** compare tax rates/amounts to PO/expected? PO lines have `unitPrice` but no tax fields verified — tax comparison may be limited to invoice arithmetic and reviewer-entered expectations; flag unexplained tax lines. Document limitation explicitly.
8. **Duplicates:** see §5.2.
9. **Output findings** with codes, severity, expected vs actual values, tolerance used, evidence references (PO line, GRN line, invoice line, page evidence) — persisted with matching run version.

### 5.2 Duplicate invoice detection

Proposed tenant-scoped checks:

- **Exact/near-duplicate key:** `(organizationId, supplierId, normalizedInvoiceNumber)` when supplier matched and number present. A second invoice with the same normalized number is flagged `DUPLICATE_INVOICE` (high severity), even if totals differ.
- **Content-hash duplicate:** same `fileSha256` already uploaded in the org (including rejected invoices) → flag `DUPLICATE_FILE`.
- **Fuzzy fallback when invoice number missing/unmatched:** supplier + invoice date + currency + total near-match → warning `POSSIBLE_DUPLICATE`, requires explicit reviewer confirmation.
- Exact duplicates should block `VALIDATED` by default; whether an authorized override exists is an open decision; if allowed, require permission, reason and audit. Never silently deduplicate/delete.

### 5.3 Typical discrepancy findings

`UNKNOWN_SUPPLIER`, `SUPPLIER_MISMATCH`, `MISSING_PO`, `AMBIGUOUS_PO`, `MISSING_RECEIPT`, `PARTIAL_RECEIPT`, `OVER_INVOICING`, `OVER_RECEIPT_REFERENCE`, `PRICE_VARIANCE`, `CURRENCY_MISMATCH`, `TAX_MISMATCH`, `INVALID_TOTALS`, `UNMATCHED_LINE`, `UNIT_MISMATCH`, `DUPLICATE_INVOICE`, `DUPLICATE_FILE`, `POSSIBLE_DUPLICATE`, `DUE_DATE_INVALID`, `EXTRACTION_FAILED`, `UNREADABLE_DOCUMENT`.

Each finding has severity (`INFO`, `WARNING`, `BLOCKER` proposed), message, expected/observed values, tolerance and link to evidence. Blockers should prevent `VALIDATED` unless an approved override workflow exists (open decision).

---

## 6. Invoice lifecycle (PROPOSED; no existing contract to reconcile)

The repository has no invoice contract today. Proposed states:

| State | Meaning | Entry | Allowed transitions |
|---|---|---|---|
| `DRAFT` | Upload record created, file stored, extraction not started | Upload endpoint | → `EXTRACTION_PENDING` |
| `EXTRACTION_PENDING` | Extraction/parsing/matching in progress | Triggered automatically or retry | → `NEEDS_REVIEW` (including failures with findings), or back to `DRAFT` only on retryable system failure with audit |
| `NEEDS_REVIEW` | Human review required; extraction findings/confidence visible | Any completed extraction attempt (success/failure) | → `VALIDATED` or `REJECTED` by authorized human only; retries stay/return to `EXTRACTION_PENDING` for extraction only, not for validation |
| `VALIDATED` | Human accepted invoice and recorded validation decision; still not posted/paid | Reviewer action after blockers resolved/accepted | Terminal for this workflow (no automatic posting/payment). No automatic transitions out |
| `REJECTED` | Human rejected invoice with reason | Reviewer action | Terminal; re-upload creates a new invoice linked optionally to prior ID (no in-place reopen without audit design) |

Additional non-state metadata: `extractionStatus` (`NOT_STARTED`, `RUNNING`, `SUCCEEDED`, `PARTIAL`, `FAILED`), `matchingStatus`, `validationDecision` details. No state named `POSTED`/`PAID`/`APPROVED_FOR_PAYMENT` exists in this design.

Rules:

- No automatic transition to `VALIDATED`; the actor must hold a validation permission (for example `invoices.validate`) and complete required fields; SoD should be considered (e.g. uploader vs validator could be different users if Product Owner requires; open decision).
- `Idempotency-Key` enforced on upload/validate/reject/extraction-trigger mutations via existing middleware patterns and idempotency records.
- State changes and correction history audited (action, actor, before/after, reason).

---

## 7. Human validation UX requirements (screen detail in [08](08-frontend-ux.md))

- **Invoice list:** filters by state, supplier, date, discrepancy severity; upload button for authorized users; empty/loading/error/forbidden states; DEMO badge if demo dataset ever used.
- **Invoice validation screen:**
  - PDF viewer with page navigation/zoom, side-by-side with extracted fields;
  - Every field shows normalized value, source page/evidence snippet, extractor source and confidence band; uncertain fields highlighted;
  - Editable corrections (numeric fields validated server-side; edits recorded with before/after);
  - Supplier and PO selection (search existing org records), matched lines table showing ordered/received/invoiced quantities, unit price, currency, totals and findings;
  - Explicit **Accept/Validate** and **Reject** actions with confirmation and reason for rejection; validation disabled for blockers until resolved;
  - Audit history panel (upload, extraction attempts, edits, matching runs, decisions);
  - Demo indicator when demo data is displayed (real invoices never mixed with demo).
- No direct posting, payment or stock action buttons on these screens.

---

## 8. Security, privacy and audit

- **Auth/tenant:** every invoice table has `organizationId`; every endpoint uses `AuthGuard`/`PermissionsGuard` and org filter from token. Cross-tenant file access must be impossible (org check applied before signed stream/response; no public static URLs; no predictable paths without auth).
- **Upload security:** body/file size limits, MIME magic-byte validation, filename sanitization, generated storage names, no path traversal, bounded PDF pages, process timeouts, local-only storage, cleanup of temporary files; local AV scan recommended/required before production (currently `MISSING` infrastructure).
- **Parser security:** strict schema validation; extraction output treated as untrusted; no eval/shell interpolation; parameterized SQL; safe rendering in React (no `dangerouslySetInnerHTML` of invoice text); downloaded files with safe Content-Disposition.
- **Prompt-injection containment for Ollama fallback:** bounded excerpts, explicit delimiters, JSON schema validation, no tool access, authoritative server-side rules, human review always required. Model cannot modify states, matching decisions or totals.
- **Secrets/privacy:** no `.env` contents logged; invoice files may contain bank details/personal data — restrict access, define retention/deletion policy (open decision), avoid putting raw invoice text into application logs/audit metadata; audit stores references/hashes, not full sensitive content.
- **Audit actions (proposed):** `invoice.uploaded`, `invoice.extraction.started/completed/failed`, `invoice.fields.corrected`, `invoice.match.generated`, `invoice.validated`, `invoice.rejected`, `invoice.file.downloaded` (optional); use existing `AuditLog` + `append_inventory_audit` style or new audited SQL functions; include actor, org, invoice ID, outcome, request ID and redacted metadata.
- **Idempotency:** upload/validate/reject/extraction-trigger use `Idempotency-Key`; duplicate uploads can be detected by file hash; state transitions under SQL locks to avoid concurrent validate/reject races.
- **No external dependencies at runtime:** OCR/PDF/Ollama all local; no telemetry/cloud calls; dependency review for new libraries (license, offline availability).

---

## 9. Testing and evaluation plan (none executed in this mission)

- **Fixtures:** synthetic invoice PDFs/images generated for tests (not real sensitive invoices): clean digital PDF, scanned noisy/rotated, multi-page, multi-currency, decimal-comma locale, missing fields, wrong totals, duplicate number, duplicate file, unknown supplier, missing PO, partial receipt, over-invoicing, price mismatch, encrypted/malformed PDF, prompt-injection text embedded in invoice.
- **Contract/API tests:** upload validation, size/type rejection, tenant isolation (org A cannot list/view/extract/download org B invoice), 401/403, state-machine transitions (no invalid jumps, no auto-validation), idempotent duplicate submissions, strict DTO rejection of org ID fields.
- **Matching tests:** ordered vs received vs invoiced, cumulative over-invoicing across multiple invoices, reversals excluded, duplicate detection, tolerance boundaries.
- **Extraction evaluation:** labeled fixture set; measure field accuracy per field and document type, human correction rate, OCR failure rate; no targets claimed until measured. Local Ollama fallback measured separately and optional.
- **Security tests:** prompt injection in invoice text cannot alter state/totals; parser never executes content; storage path traversal blocked; audit events emitted; no automatic stock/accounting/payment/PO writes verified by DB assertions in tests.
- **Performance/reliability:** extraction timeouts and retry behavior; bounded memory for large PDFs; extraction queue/scheduler decision (no job runner exists today).
- **Open decision:** OCR/PDF library selection and whether Tesseract binary installation is acceptable on Windows target; packaging and deployment implications to be documented in implementation phase.

---

## 10. Open decisions

1. Invoice scope: supplier invoices only vs also customer invoices (default proposed: supplier only).
2. Accepted upload formats (PDF only vs PDF + images), size/page limits, retention and deletion policy.
3. Storage design (local filesystem path vs DB bytea), encryption at rest, backup and malware scanning requirement.
4. OCR/PDF tooling choice and deployment on Windows; whether local Ollama fallback is enabled by default and which model.
5. Confidence thresholds and which fields are mandatory; whether low-confidence fields block validation.
6. Duplicate override policy and who may approve it; cumulative matching net-of-returns rule and quality-inspection treatment.
7. Price/quantity/tax tolerances, currency-mismatch handling (flag vs block), tax comparison scope given PO lines lack tax fields.
8. SoD rule between uploader and validator; permission names (`invoices.read/manage/validate`).
9. Whether reviewer may select a PO/line manually when extraction fails to identify it (recommended yes, audited).
10. Extraction schedule/worker architecture: no queue exists; choose manual trigger + external worker vs NestJS scheduler vs async polling, with a narrow writer DB role.

See [11-open-decisions.md](11-open-decisions.md) for recommended defaults, consequences and approval owners.
