import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { RequestUser } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { AppError } from '../common/errors.js';
import { mapDbError } from '../common/db-error.js';
import { hashPayload } from '../common/canonical-json.js';
import { claimIdempotency, completeIdempotency } from '../common/idempotency-db.js';
import { applyCursorPagination, parseCursorPagination } from '../common/pagination.js';
import { optionalUuid, requiredString, requiredUuid } from '../common/validate.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  readInvoiceFile,
  saveInvoiceFile,
  validateInvoiceFile,
} from './invoice-storage.js';
import { extractInvoiceDocument } from './invoice-extraction.js';
import {
  formatMicros,
  normalizeInvoiceNumberKey,
  normalizeMoneyString,
  normalizeQuantityString,
  normalizeSupplierNameKey,
  toMicros,
  type ParsedInvoice,
} from './invoice-parser.js';
import type {
  InvoiceLineCorrectionDto,
  ListSupplierInvoicesQueryDto,
  MatchSupplierInvoiceDto,
  RejectSupplierInvoiceDto,
  UpdateSupplierInvoiceDto,
  ValidateSupplierInvoiceDto,
} from './dto/invoice.dto.js';

const INVOICE_PERMISSIONS = ['invoices.read', 'invoices.manage', 'invoices.validate'] as const;
const RULES_VERSION = 'invoice-match-v1';
const MONEY_TOLERANCE_MICROS = 10_000n;
const MAX_RAW_TEXT_STORED = 100_000;
const INVOICE_STATUSES = ['DRAFT', 'EXTRACTION_PENDING', 'NEEDS_REVIEW', 'VALIDATED', 'REJECTED'] as const;
const SEVERITIES = ['INFO', 'WARNING', 'BLOCKER'] as const;

type FindingDraft = {
  severity: 'INFO' | 'WARNING' | 'BLOCKER';
  code: string;
  message: string;
  field: string | null;
  expectedValue: string | null;
  observedValue: string | null;
  tolerance: string | null;
  evidence?: Record<string, unknown> | null;
};

function decStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && typeof (value as any).toString === 'function') {
    const s = (value as any).toString();
    return s === 'NaN' ? null : s;
  }
  return String(value);
}

function dateOnly(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}

function isoDateTime(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function parseIsoDateInput(value: string | null | undefined, field: string): Date | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new AppError('VALIDATION_FAILED', { message: `Invalid ${field}`, details: { field } });
  }
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new AppError('VALIDATION_FAILED', { message: `Invalid calendar date for ${field}`, details: { field } });
  }
  return dt;
}

function normalizeDecimalInput(value: unknown, field: string, opts: { allowNegative?: boolean } = {}): string | null {
  if (value === null || value === undefined) return null;
  const s = typeof value === 'string' ? value.trim() : String(value);
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    throw new AppError('VALIDATION_FAILED', { message: `Invalid decimal for ${field}`, details: { field } });
  }
  const norm = normalizeMoneyString(s);
  if (norm === null) {
    throw new AppError('VALIDATION_FAILED', { message: `Invalid decimal for ${field}`, details: { field } });
  }
  if (!opts.allowNegative && toMicros(norm)! < 0n) {
    throw new AppError('VALIDATION_FAILED', { message: `${field} must be non-negative`, details: { field } });
  }
  return norm;
}

function asJsonArray(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function auditValueSummary(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value.length > 48 ? `${value.slice(0, 45)}...` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.length} item(s)]`;
  if (typeof value === 'object') return '{...}';
  return String(value).slice(0, 48);
}

function auditMetadataForFindings(findings: FindingDraft[]): string[] {
  return [...new Set(findings.map((f) => f.code))].slice(0, 20);
}

@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  readiness() {
    return {
      status: 'LOCAL_TEST_ONLY',
      feature: 'invoice_intelligence',
      implemented: {
        ui: true,
        readinessEndpoint: true,
        upload: true,
        extraction: true,
        matching: true,
        humanReviewWorkflow: true,
        duplicateDetection: true,
        audit: true,
      },
      permissions: [...INVOICE_PERMISSIONS],
      message:
        'Local/test-only supplier invoice OCR is enabled: local Tesseract OCR and PDF text extraction, human review, duplicate detection, PO/GRN matching and validate/reject. No accounting posting, payment, PO/GRN mutation or stock movement is performed.',
      blockers: [
        'Malware/antivirus scanning is not implemented (local/test only; required before production).',
        'File retention/privacy policy and production storage approval remain pending.',
        'No cloud OCR or LLM service is used; only local Tesseract/PDF extraction.',
      ],
      safety: {
        autoPost: false,
        autoPay: false,
        autoCreatePo: false,
        autoReceiveGoods: false,
        inventoryMutation: false,
        accountingMutation: false,
        paymentMutation: false,
      },
    };
  }

  private async recordAudit(
    user: RequestUser,
    action: string,
    invoiceId: string,
    requestId: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      context: {
        actorType: 'USER',
        organizationId: user.organizationId,
        actorUserId: user.userId,
      },
      action,
      targetType: 'SupplierInvoice',
      targetId: invoiceId,
      outcome: 'SUCCESS',
      requestId,
      metadata,
    });
  }

  private validateUploadBody(body: any): { supplierId?: string; purchaseOrderId?: string } {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const allowed = new Set(['supplierId', 'purchaseOrderId']);
      for (const key of Object.keys(body)) {
        if (!allowed.has(key)) {
          throw new AppError('VALIDATION_FAILED', {
            message: `Unknown field "${key}" is not allowed`,
            details: { field: key },
          });
        }
      }
    }
    const supplierId = optionalUuid(body?.supplierId, 'supplierId');
    const purchaseOrderId = optionalUuid(body?.purchaseOrderId, 'purchaseOrderId');
    return { supplierId, purchaseOrderId };
  }

  async upload(
    user: RequestUser,
    file: Express.Multer.File | undefined,
    body: any,
    idempotencyKey: string,
    requestId: string | null,
  ) {
    const meta = this.validateUploadBody(body);
    const validated = validateInvoiceFile({
      buffer: file?.buffer,
      declaredMime: file?.mimetype,
      originalName: file?.originalname,
    });
    const fileSha256 = createHash('sha256').update(validated.buffer).digest('hex');
    const payloadHash = hashPayload({
      fileSha256,
      mimeType: validated.mimeType,
      originalFilename: validated.originalFilename,
      size: validated.buffer.length,
      supplierId: meta.supplierId ?? null,
      purchaseOrderId: meta.purchaseOrderId ?? null,
    });

    let invoiceId: string;
    let replayed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        if (meta.supplierId) {
          const supplier = await tx.supplier.findFirst({
            where: { id: meta.supplierId, organizationId: user.organizationId },
            select: { id: true, name: true },
          });
          if (!supplier) throw new AppError('RESOURCE_NOT_FOUND');
        }
        if (meta.purchaseOrderId) {
          const po = await tx.purchaseOrder.findFirst({
            where: { id: meta.purchaseOrderId, organizationId: user.organizationId },
            select: { id: true },
          });
          if (!po) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'invoice.upload',
          idempotencyKey,
          payloadHash,
        });
        if (!claim.claimed) {
          return { id: claim.responseId ?? '', replayed: true as const };
        }
        let supplierNameRaw: string | null = null;
        let supplierNameNormalized: string | null = null;
        if (meta.supplierId) {
          const supplier = await tx.supplier.findFirst({
            where: { id: meta.supplierId, organizationId: user.organizationId },
            select: { name: true },
          });
          if (supplier) {
            supplierNameRaw = supplier.name;
            supplierNameNormalized = normalizeSupplierNameKey(supplier.name);
          }
        }
        const storageKey = saveInvoiceFile(user.organizationId, validated.extension, validated.buffer);
        const created = await tx.supplierInvoice.create({
          data: {
            organizationId: user.organizationId,
            supplierId: meta.supplierId ?? null,
            supplierNameRaw,
            supplierNameNormalized,
            status: 'EXTRACTION_PENDING',
            extractionStatus: 'NOT_STARTED',
            matchingStatus: 'NOT_RUN',
            fileStorageKey: storageKey,
            originalFilename: validated.originalFilename,
            fileSha256,
            mimeType: validated.mimeType,
            fileSizeBytes: BigInt(validated.buffer.length),
            uploadedByUserId: user.userId,
            purchaseOrderId: meta.purchaseOrderId ?? null,
            correctionHistory: [] as any,
          },
          select: { id: true },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'invoice.upload',
          idempotencyKey,
          responseType: 'SupplierInvoice',
          responseId: created.id,
        });
        return { id: created.id, replayed: false as const };
      });
      invoiceId = result.id;
      replayed = result.replayed;
    } catch (e) {
      mapDbError(e);
      throw e;
    }

    if (replayed) return this.getDetail(user, invoiceId);

    await this.recordAudit(user, 'invoice.uploaded', invoiceId, requestId, {
      invoiceId,
      fileSha256,
      status: 'EXTRACTION_PENDING',
      ...(meta.supplierId ? { supplierId: meta.supplierId } : {}),
      ...(meta.purchaseOrderId ? { purchaseOrderId: meta.purchaseOrderId } : {}),
    });
    await this.performExtraction(user, invoiceId, requestId);
    return this.getDetail(user, invoiceId);
  }

  private async performExtraction(user: RequestUser, invoiceId: string, requestId: string | null): Promise<void> {
    let invoice: any;
    try {
      invoice = await this.prisma.supplierInvoice.findFirst({
        where: { id: invoiceId, organizationId: user.organizationId },
      });
      if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
      if (invoice.status === 'VALIDATED' || invoice.status === 'REJECTED') {
        throw new AppError('INVALID_STATE_TRANSITION');
      }
      const lastAttempt = await this.prisma.invoiceExtraction.findFirst({
        where: { organizationId: user.organizationId, invoiceId },
        orderBy: { attemptNo: 'desc' },
        select: { attemptNo: true },
      });
      const attemptNo = (lastAttempt?.attemptNo ?? 0) + 1;
      const startedAt = new Date();
      const extractionRow = await this.prisma.invoiceExtraction.create({
        data: {
          organizationId: user.organizationId,
          invoiceId,
          attemptNo,
          status: 'RUNNING',
          extractorVersion: 'invoice-extraction-v1',
          extractedData: {} as any,
          fieldEvidence: {} as any,
          warnings: [] as any,
          startedAt,
        },
        select: { id: true },
      });
      await this.recordAudit(user, 'invoice.extraction.started', invoiceId, requestId, {
        invoiceId,
        extractionAttemptNo: attemptNo,
        status: 'RUNNING',
      });

      const buffer = readInvoiceFile(invoice.fileStorageKey);
      const outcome = await extractInvoiceDocument(buffer, invoice.mimeType as any);
      const parsed = outcome.parsed;
      const ocrWarnings = [...outcome.warnings];
      let status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' = 'SUCCEEDED';
      if (!outcome.ok || !parsed) status = 'FAILED';
      else if (outcome.warnings.length > 0 || parsed.checks.some((c) => c.severity === 'BLOCKER')) status = 'PARTIAL';

      const fieldEvidence = parsed
        ? Object.fromEntries(Object.entries(parsed.fields).map(([k, v]) => [k, {
            value: v.value, raw: v.raw, source: v.source, extractor: v.extractor,
            confidence: v.confidence, status: v.status, evidence: v.evidence,
          }]))
        : {};

      await this.prisma.invoiceExtraction.update({
        where: { id: extractionRow.id },
        data: {
          status,
          ocrEngine: outcome.ocrEngine,
          extractedData: (parsed ?? {}) as any,
          fieldEvidence: fieldEvidence as any,
          warnings: ocrWarnings as any,
          rawText: outcome.rawText ? outcome.rawText.slice(0, MAX_RAW_TEXT_STORED) : null,
          errorCode: outcome.errorCode,
          completedAt: new Date(),
        },
      });

      if (!parsed || !outcome.ok) {
        await this.prisma.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            status: 'NEEDS_REVIEW',
            extractionStatus: 'FAILED',
            pageCount: outcome.pageCount,
          },
        });
        await this.recordAudit(user, 'invoice.extraction.failed', invoiceId, requestId, {
          invoiceId,
          extractionAttemptNo: attemptNo,
          status: 'FAILED',
          reasonCode: outcome.errorCode ?? 'EXTRACTION_FAILED',
        });
      } else {
        const fields = parsed.fields;
        // Resolve supplier by exact name against tenant suppliers if not already selected.
        let supplierId: string | null = invoice.supplierId ?? null;
        let supplierNameRaw = invoice.supplierNameRaw ?? fields.supplierName.value ?? null;
        let supplierNameNormalized = normalizeSupplierNameKey(supplierNameRaw);
        if (supplierId) {
          const linked = await this.prisma.supplier.findFirst({
            where: { id: supplierId, organizationId: user.organizationId },
            select: { name: true },
          });
          if (linked) {
            supplierNameRaw = linked.name;
            supplierNameNormalized = normalizeSupplierNameKey(linked.name);
          }
        } else if (fields.supplierName.value) {
          const supplier = await this.prisma.supplier.findFirst({
            where: {
              organizationId: user.organizationId,
              name: { equals: fields.supplierName.value, mode: 'insensitive' },
            },
            select: { id: true, name: true },
          });
          if (supplier) {
            supplierId = supplier.id;
            supplierNameRaw = supplier.name;
            supplierNameNormalized = normalizeSupplierNameKey(supplier.name);
          }
        }

        const lineRefs = [...new Set(parsed.lines.map((l) => l.extractedProductReference).filter((r): r is string => !!r))];
        const products = lineRefs.length > 0
          ? await this.prisma.product.findMany({
              where: { organizationId: user.organizationId, sku: { in: lineRefs, mode: 'insensitive' } },
              select: { id: true, sku: true },
            })
          : [];
        const productBySku = new Map(products.map((p) => [p.sku.toUpperCase(), p.id]));

        await this.prisma.$transaction(async (tx) => {
          await tx.supplierInvoiceLine.deleteMany({ where: { organizationId: user.organizationId, invoiceId } });
          if (parsed.lines.length > 0) {
            await tx.supplierInvoiceLine.createMany({
              data: parsed.lines.map((l) => ({
                organizationId: user.organizationId,
                invoiceId,
                lineNo: l.lineNo,
                productId: l.extractedProductReference
                  ? productBySku.get(l.extractedProductReference.toUpperCase()) ?? null
                  : null,
                extractedProductReference: l.extractedProductReference,
                description: l.description,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                discountAmount: '0',
                lineTotal: l.lineTotal,
              })),
            });
          }
          await tx.supplierInvoice.update({
            where: { id: invoiceId },
            data: {
              supplierId,
              supplierNameRaw,
              supplierNameNormalized,
              invoiceNumber: fields.invoiceNumber.value,
              normalizedInvoiceNumber: normalizeInvoiceNumberKey(fields.invoiceNumber.value),
              invoiceDate: fields.invoiceDate.value ? parseIsoDateInput(fields.invoiceDate.value, 'invoiceDate') : null,
              dueDate: fields.dueDate.value ? parseIsoDateInput(fields.dueDate.value, 'dueDate') : null,
              currencyCode: fields.currencyCode.value,
              poReference: fields.poReference.value,
              subtotal: fields.subtotal.value,
              taxTotal: fields.taxTotal.value,
              total: fields.total.value,
              status: 'NEEDS_REVIEW',
              extractionStatus: status,
              matchingStatus: 'NOT_RUN',
              pageCount: outcome.pageCount,
            },
          });
        });

        await this.recordAudit(user, 'invoice.extraction.completed', invoiceId, requestId, {
          invoiceId,
          extractionAttemptNo: attemptNo,
          status,
          ...(supplierId ? { supplierId } : {}),
        });
      }

      try {
        await this.runMatchingForInvoice(this.prisma as any, user, invoiceId, requestId, {
          autoDetect: true,
          explicitPurchaseOrder: undefined,
        });
      } catch (e) {
        // Matching failure must not hide the extraction result; record a failed finding run would be ideal,
        // but keep invoice in review with matching NOT_RUN.
        await this.prisma.supplierInvoice.update({
          where: { id: invoiceId },
          data: { matchingStatus: 'NOT_RUN' },
        }).catch(() => undefined);
        if (e instanceof AppError && e.status < 500) throw e;
      }
    } catch (e) {
      if (e instanceof AppError && e.code === 'INVALID_STATE_TRANSITION') throw e;
      if (e instanceof AppError && e.code === 'RESOURCE_NOT_FOUND') throw e;
      // Unexpected extraction failure: ensure invoice leaves EXTRACTION_PENDING.
      await this.prisma.supplierInvoice.updateMany({
        where: { id: invoiceId, organizationId: user.organizationId, status: 'EXTRACTION_PENDING' },
        data: { status: 'NEEDS_REVIEW', extractionStatus: 'FAILED' },
      }).catch(() => undefined);
      throw e;
    }
  }

  private async getOrThrow(user: RequestUser, id: string) {
    const invoiceId = requiredUuid(id, 'id');
    const invoice = await this.prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, organizationId: user.organizationId },
    });
    if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
    return invoice;
  }

  async getDetail(user: RequestUser, id: string) {
    const invoice = await this.getOrThrow(user, id);
    const [lines, extractions, runs] = await Promise.all([
      this.prisma.supplierInvoiceLine.findMany({
        where: { organizationId: user.organizationId, invoiceId: invoice.id },
        orderBy: { lineNo: 'asc' },
      }),
      this.prisma.invoiceExtraction.findMany({
        where: { organizationId: user.organizationId, invoiceId: invoice.id },
        orderBy: { attemptNo: 'desc' },
      }),
      this.prisma.invoiceMatchRun.findMany({
        where: { organizationId: user.organizationId, invoiceId: invoice.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    const latestRun = runs[0] ?? null;
    const findings = latestRun
      ? await this.prisma.invoiceMatchFinding.findMany({
          where: { organizationId: user.organizationId, invoiceId: invoice.id, matchRunId: latestRun.id },
          orderBy: [{ severity: 'asc' }, { createdAt: 'asc' }],
        })
      : [];
    const audit = await this.prisma.auditLog.findMany({
      where: { organizationId: user.organizationId, targetType: 'SupplierInvoice', targetId: invoice.id },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { id: true, action: true, outcome: true, actorUserId: true, requestId: true, metadata: true, occurredAt: true },
    });
    const latestExtraction = extractions[0] ?? null;
    return {
      id: invoice.id,
      organizationId: invoice.organizationId,
      supplierId: invoice.supplierId,
      supplierNameRaw: invoice.supplierNameRaw,
      supplierNameNormalized: invoice.supplierNameNormalized,
      supplierName: invoice.supplierNameRaw ?? null,
      invoiceNumber: invoice.invoiceNumber,
      normalizedInvoiceNumber: invoice.normalizedInvoiceNumber,
      invoiceDate: dateOnly(invoice.invoiceDate),
      dueDate: dateOnly(invoice.dueDate),
      currencyCode: invoice.currencyCode,
      poReference: invoice.poReference,
      subtotal: decStr(invoice.subtotal),
      taxTotal: decStr(invoice.taxTotal),
      total: decStr(invoice.total),
      status: invoice.status,
      extractionStatus: invoice.extractionStatus,
      matchingStatus: invoice.matchingStatus,
      originalFilename: invoice.originalFilename,
      mimeType: invoice.mimeType,
      fileSizeBytes: Number(invoice.fileSizeBytes),
      fileSha256: invoice.fileSha256,
      pageCount: invoice.pageCount,
      uploadedByUserId: invoice.uploadedByUserId,
      validatedByUserId: invoice.validatedByUserId,
      validatedAt: isoDateTime(invoice.validatedAt),
      rejectedByUserId: invoice.rejectedByUserId,
      rejectedAt: isoDateTime(invoice.rejectedAt),
      rejectionReason: invoice.rejectionReason,
      purchaseOrderId: invoice.purchaseOrderId,
      overrideReason: invoice.overrideReason,
      correctionHistory: asJsonArray(invoice.correctionHistory),
      createdAt: isoDateTime(invoice.createdAt),
      updatedAt: isoDateTime(invoice.updatedAt),
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        extractedProductReference: l.extractedProductReference,
        description: l.description,
        quantity: decStr(l.quantity),
        unitText: l.unitText,
        baseUnitId: l.baseUnitId,
        unitPrice: decStr(l.unitPrice),
        discountAmount: decStr(l.discountAmount),
        taxRate: decStr(l.taxRate),
        taxAmount: decStr(l.taxAmount),
        lineTotal: decStr(l.lineTotal),
        matchStatus: l.matchStatus,
        matchNotes: l.matchNotes,
      })),
      extraction: latestExtraction
        ? {
            id: latestExtraction.id,
            attemptNo: latestExtraction.attemptNo,
            status: latestExtraction.status,
            extractorVersion: latestExtraction.extractorVersion,
            ocrEngine: latestExtraction.ocrEngine,
            extractedData: latestExtraction.extractedData,
            fieldEvidence: latestExtraction.fieldEvidence,
            warnings: latestExtraction.warnings,
            rawText: latestExtraction.rawText,
            errorCode: latestExtraction.errorCode,
            startedAt: isoDateTime(latestExtraction.startedAt),
            completedAt: isoDateTime(latestExtraction.completedAt),
          }
        : null,
      extractions: extractions.map((x) => ({
        id: x.id,
        attemptNo: x.attemptNo,
        status: x.status,
        ocrEngine: x.ocrEngine,
        errorCode: x.errorCode,
        startedAt: isoDateTime(x.startedAt),
        completedAt: isoDateTime(x.completedAt),
      })),
      match: latestRun
        ? {
            id: latestRun.id,
            purchaseOrderId: latestRun.purchaseOrderId,
            rulesVersion: latestRun.rulesVersion,
            createdByUserId: latestRun.createdByUserId,
            summary: latestRun.summary,
            createdAt: isoDateTime(latestRun.createdAt),
            findings: findings.map((f) => ({
              id: f.id,
              severity: f.severity,
              code: f.code,
              message: f.message,
              field: f.field,
              expectedValue: f.expectedValue,
              observedValue: f.observedValue,
              tolerance: f.tolerance,
              evidence: f.evidence,
              createdAt: isoDateTime(f.createdAt),
            })),
          }
        : null,
      audit: audit.map((a) => ({
        id: a.id,
        action: a.action,
        outcome: a.outcome,
        actorUserId: a.actorUserId,
        requestId: a.requestId,
        metadata: a.metadata,
        createdAt: isoDateTime(a.occurredAt),
      })),
      safety: {
        autoPost: false,
        autoPay: false,
        autoCreatePo: false,
        autoReceiveGoods: false,
        inventoryMutation: false,
        accountingMutation: false,
        paymentMutation: false,
      },
    };
  }

  async list(user: RequestUser, query: ListSupplierInvoicesQueryDto) {
    const q = (query ?? {}) as Record<string, unknown>;
    const cursor = typeof q.cursor === 'string' && q.cursor.trim() ? q.cursor.trim() : null;
    const rawLimit = typeof q.limit === 'string'
      ? q.limit
      : typeof q.limit === 'number'
        ? String(q.limit)
        : undefined;
    const { cursor: parsedCursor, limit } = parseCursorPagination({ cursor, limit: rawLimit ?? null });
    const status = typeof q.status === 'string' && q.status.trim() ? q.status.trim() : undefined;
    if (status && !(INVOICE_STATUSES as readonly string[]).includes(status)) {
      throw new AppError('VALIDATION_FAILED', { message: 'Invalid status', details: { field: 'status' } });
    }
    const supplierId = optionalUuid(q.supplierId, 'supplierId');
    const severity = typeof q.severity === 'string' && q.severity.trim() ? q.severity.trim() : undefined;
    if (severity && !(SEVERITIES as readonly string[]).includes(severity)) {
      throw new AppError('VALIDATION_FAILED', { message: 'Invalid severity', details: { field: 'severity' } });
    }
    const where: any = { organizationId: user.organizationId };
    if (status) where.status = status;
    if (supplierId) where.supplierId = supplierId;
    if (severity) {
      const rows = await this.prisma.invoiceMatchFinding.findMany({
        where: { organizationId: user.organizationId, severity: severity as any },
        select: { invoiceId: true },
        distinct: ['invoiceId'],
      });
      const ids = rows.map((r) => r.invoiceId);
      if (ids.length === 0) return { items: [], nextCursor: null };
      where.id = { in: ids };
    }
    if (parsedCursor) where.id = { ...(where.id ?? {}), gt: parsedCursor };
    const rows = await this.prisma.supplierInvoice.findMany({
      where,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    const page = applyCursorPagination(rows, limit, null, (r) => r.id);
    const invoiceIds = page.items.map((r) => r.id);
    let countsByInvoice = new Map<string, { blocker: number; warning: number; info: number }>();
    if (invoiceIds.length > 0) {
      const runs = await this.prisma.invoiceMatchRun.findMany({
        where: { organizationId: user.organizationId, invoiceId: { in: invoiceIds } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, invoiceId: true },
      });
      const latestByInvoice = new Map<string, string>();
      for (const run of runs) {
        if (!latestByInvoice.has(run.invoiceId)) latestByInvoice.set(run.invoiceId, run.id);
      }
      const latestRunIds = [...new Set(latestByInvoice.values())];
      if (latestRunIds.length > 0) {
        const findings = await this.prisma.invoiceMatchFinding.findMany({
          where: { organizationId: user.organizationId, matchRunId: { in: latestRunIds } },
          select: { invoiceId: true, severity: true },
        });
        countsByInvoice = new Map();
        for (const f of findings) {
          const c = countsByInvoice.get(f.invoiceId) ?? { blocker: 0, warning: 0, info: 0 };
          if (f.severity === 'BLOCKER') c.blocker += 1;
          else if (f.severity === 'WARNING') c.warning += 1;
          else c.info += 1;
          countsByInvoice.set(f.invoiceId, c);
        }
      }
    }
    return {
      items: page.items.map((i) => ({
        id: i.id,
        supplierId: i.supplierId,
        supplierName: i.supplierNameRaw,
        invoiceNumber: i.invoiceNumber,
        invoiceDate: dateOnly(i.invoiceDate),
        dueDate: dateOnly(i.dueDate),
        currencyCode: i.currencyCode,
        total: decStr(i.total),
        status: i.status,
        extractionStatus: i.extractionStatus,
        matchingStatus: i.matchingStatus,
        purchaseOrderId: i.purchaseOrderId,
        originalFilename: i.originalFilename,
        fileSizeBytes: Number(i.fileSizeBytes),
        createdAt: isoDateTime(i.createdAt),
        updatedAt: isoDateTime(i.updatedAt),
        findingCounts: countsByInvoice.get(i.id) ?? { blocker: 0, warning: 0, info: 0 },
      })),
      nextCursor: page.nextCursor,
    };
  }

  async getFile(user: RequestUser, id: string) {
    const invoice = await this.getOrThrow(user, id);
    const buffer = readInvoiceFile(invoice.fileStorageKey);
    const ext = invoice.mimeType === 'application/pdf' ? 'pdf' : invoice.mimeType === 'image/png' ? 'png' : 'jpg';
    return {
      buffer,
      mimeType: invoice.mimeType,
      filename: `invoice-${invoice.id}.${ext}`,
    };
  }

  async extract(
    user: RequestUser,
    id: string,
    _body: any,
    idempotencyKey: string,
    requestId: string | null,
  ) {
    const invoiceId = requiredUuid(id, 'id');
    let replayed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const invoice = await tx.supplierInvoice.findFirst({
          where: { id: invoiceId, organizationId: user.organizationId },
        });
        if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
        if (invoice.status === 'VALIDATED' || invoice.status === 'REJECTED' || invoice.status === 'DRAFT') {
          throw new AppError('INVALID_STATE_TRANSITION');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'invoice.extract',
          idempotencyKey,
          payloadHash: hashPayload({ invoiceId, force: Boolean(_body?.force) }),
        });
        if (!claim.claimed) return { replayed: true as const };
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: { status: 'EXTRACTION_PENDING', matchingStatus: 'NOT_RUN' },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'invoice.extract',
          idempotencyKey,
          responseType: 'SupplierInvoice',
          responseId: invoiceId,
        });
        return { replayed: false as const };
      });
      replayed = result.replayed;
    } catch (e) {
      mapDbError(e);
      throw e;
    }
    if (!replayed) {
      await this.performExtraction(user, invoiceId, requestId);
    }
    return this.getDetail(user, invoiceId);
  }

  private async validateUpdateBody(user: RequestUser, body: UpdateSupplierInvoiceDto) {
    const data: Record<string, any> = {};
    const changes: Array<{ field: string; before: unknown; after: unknown }> = [];

    if (Object.prototype.hasOwnProperty.call(body, 'supplierId')) {
      const supplierId = body.supplierId ?? null;
      if (supplierId) {
        const supplier = await this.prisma.supplier.findFirst({
          where: { id: supplierId, organizationId: user.organizationId },
          select: { id: true, name: true },
        });
        if (!supplier) throw new AppError('RESOURCE_NOT_FOUND');
        data.supplierId = supplier.id;
        if (!Object.prototype.hasOwnProperty.call(body, 'supplierName')) {
          data.supplierNameNormalized = normalizeSupplierNameKey(supplier.name);
        }
      } else {
        data.supplierId = null;
      }
      changes.push({ field: 'supplierId', before: undefined, after: supplierId });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'supplierName')) {
      const raw = body.supplierName?.trim() ? body.supplierName.trim() : null;
      data.supplierNameRaw = raw;
      data.supplierNameNormalized = normalizeSupplierNameKey(raw);
      if (!Object.prototype.hasOwnProperty.call(body, 'supplierId')) {
        if (raw) {
          const supplier = await this.prisma.supplier.findFirst({
            where: { organizationId: user.organizationId, name: { equals: raw, mode: 'insensitive' } },
            select: { id: true, name: true },
          });
          data.supplierId = supplier?.id ?? null;
          if (supplier) data.supplierNameNormalized = normalizeSupplierNameKey(supplier.name);
        } else {
          data.supplierId = null;
        }
      }
      changes.push({ field: 'supplierName', before: undefined, after: raw });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'invoiceNumber')) {
      const value = body.invoiceNumber?.trim() ? body.invoiceNumber.trim() : null;
      data.invoiceNumber = value;
      data.normalizedInvoiceNumber = normalizeInvoiceNumberKey(value);
      changes.push({ field: 'invoiceNumber', before: undefined, after: value });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'invoiceDate')) {
      const value = body.invoiceDate ?? null;
      data.invoiceDate = parseIsoDateInput(value, 'invoiceDate');
      changes.push({ field: 'invoiceDate', before: undefined, after: value });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'dueDate')) {
      const value = body.dueDate ?? null;
      data.dueDate = parseIsoDateInput(value, 'dueDate');
      changes.push({ field: 'dueDate', before: undefined, after: value });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'currencyCode')) {
      const value = body.currencyCode ? body.currencyCode.trim().toUpperCase() : null;
      if (value && !/^[A-Z]{3}$/.test(value)) {
        throw new AppError('VALIDATION_FAILED', { message: 'Invalid currencyCode', details: { field: 'currencyCode' } });
      }
      data.currencyCode = value;
      changes.push({ field: 'currencyCode', before: undefined, after: value });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'poReference')) {
      const value = body.poReference?.trim() ? body.poReference.trim() : null;
      data.poReference = value;
      changes.push({ field: 'poReference', before: undefined, after: value });
    }
    for (const [field, key] of [['subtotal', 'subtotal'], ['taxTotal', 'taxTotal'], ['total', 'total']] as const) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        const value = normalizeDecimalInput((body as any)[key], field);
        data[field] = value;
        changes.push({ field, before: undefined, after: value });
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'purchaseOrderId')) {
      const purchaseOrderId = body.purchaseOrderId ?? null;
      if (purchaseOrderId) {
        const po = await this.prisma.purchaseOrder.findFirst({
          where: { id: purchaseOrderId, organizationId: user.organizationId },
          select: { id: true },
        });
        if (!po) throw new AppError('RESOURCE_NOT_FOUND');
      }
      data.purchaseOrderId = purchaseOrderId;
      changes.push({ field: 'purchaseOrderId', before: undefined, after: purchaseOrderId });
    }

    let normalizedLines: any[] | null = null;
    if (body.lines !== undefined) {
      if (!Array.isArray(body.lines)) {
        throw new AppError('VALIDATION_FAILED', { message: 'lines must be an array', details: { field: 'lines' } });
      }
      const seenLineNos = new Set<number>();
      const lineRefs = [...new Set(body.lines.map((l) => l.extractedProductReference).filter((r): r is string => !!r))];
      const products = lineRefs.length > 0
        ? await this.prisma.product.findMany({
            where: { organizationId: user.organizationId, sku: { in: lineRefs, mode: 'insensitive' } },
            select: { id: true, sku: true },
          })
        : [];
      const productBySku = new Map(products.map((p) => [p.sku.toUpperCase(), p.id]));
      const providedProductIds = [...new Set(body.lines.map((l) => l.productId).filter((v): v is string => !!v))];
      if (providedProductIds.length > 0) {
        const existingProducts = await this.prisma.product.findMany({
          where: { organizationId: user.organizationId, id: { in: providedProductIds } },
          select: { id: true },
        });
        if (existingProducts.length !== providedProductIds.length) throw new AppError('RESOURCE_NOT_FOUND');
      }
      normalizedLines = [];
      for (const line of body.lines as InvoiceLineCorrectionDto[]) {
        if (seenLineNos.has(line.lineNo)) {
          throw new AppError('VALIDATION_FAILED', { message: 'Duplicate lineNo', details: { field: 'lineNo' } });
        }
        seenLineNos.add(line.lineNo);
        const quantity = normalizeQuantityString(line.quantity);
        const unitPrice = normalizeMoneyString(line.unitPrice);
        const lineTotal = normalizeMoneyString(line.lineTotal);
        const discountAmount = line.discountAmount !== undefined ? normalizeMoneyString(line.discountAmount) : '0.00';
        const taxAmount = line.taxAmount !== undefined && line.taxAmount !== null ? normalizeMoneyString(line.taxAmount) : null;
        if (quantity === null || unitPrice === null || lineTotal === null || discountAmount === null) {
          throw new AppError('VALIDATION_FAILED', { message: 'Invalid decimal in line', details: { field: 'lines' } });
        }
        if (toMicros(quantity)! <= 0n) {
          throw new AppError('VALIDATION_FAILED', { message: 'Line quantity must be positive', details: { field: 'quantity' } });
        }
        if (toMicros(unitPrice)! < 0n || toMicros(lineTotal)! < 0n || toMicros(discountAmount)! < 0n || (taxAmount !== null && toMicros(taxAmount)! < 0n)) {
          throw new AppError('VALIDATION_FAILED', { message: 'Line amounts must be non-negative', details: { field: 'lines' } });
        }
        if (line.taxRate !== undefined && line.taxRate !== null) {
          const tr = normalizeMoneyString(line.taxRate);
          if (tr === null || toMicros(line.taxRate)! < 0n) {
            throw new AppError('VALIDATION_FAILED', { message: 'Invalid taxRate', details: { field: 'taxRate' } });
          }
        }
        const extractedRef = line.extractedProductReference?.trim() ? line.extractedProductReference.trim() : null;
        const productId = line.productId ?? (extractedRef ? productBySku.get(extractedRef.toUpperCase()) ?? null : null);
        normalizedLines.push({
          lineNo: line.lineNo,
          productId,
          extractedProductReference: extractedRef,
          description: line.description?.trim() ?? '',
          quantity,
          unitText: line.unitText?.trim() ? line.unitText.trim() : null,
          baseUnitId: line.baseUnitId ?? null,
          unitPrice,
          discountAmount,
          taxRate: line.taxRate ?? null,
          taxAmount,
          lineTotal,
        });
      }
    }

    return { data, changes, normalizedLines };
  }

  async update(
    user: RequestUser,
    id: string,
    body: UpdateSupplierInvoiceDto,
    idempotencyKey: string,
    requestId: string | null,
  ) {
    const invoiceId = requiredUuid(id, 'id');
    const prepared = await this.validateUpdateBody(user, body);
    let replayed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const invoice = await tx.supplierInvoice.findFirst({
          where: { id: invoiceId, organizationId: user.organizationId },
        });
        if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
        if (invoice.status === 'VALIDATED' || invoice.status === 'REJECTED') {
          throw new AppError('INVALID_STATE_TRANSITION');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'invoice.update',
          idempotencyKey,
          payloadHash: hashPayload({ invoiceId, ...body }),
        });
        if (!claim.claimed) return { replayed: true as const };

        const existingLines = await tx.supplierInvoiceLine.findMany({
          where: { organizationId: user.organizationId, invoiceId },
          orderBy: { lineNo: 'asc' },
        });
        const oldValues: Record<string, unknown> = {
          supplierId: invoice.supplierId,
          supplierName: invoice.supplierNameRaw,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: dateOnly(invoice.invoiceDate),
          dueDate: dateOnly(invoice.dueDate),
          currencyCode: invoice.currencyCode,
          poReference: invoice.poReference,
          subtotal: decStr(invoice.subtotal),
          taxTotal: decStr(invoice.taxTotal),
          total: decStr(invoice.total),
          purchaseOrderId: invoice.purchaseOrderId,
          lines: existingLines,
        };
        const history = asJsonArray(invoice.correctionHistory);
        const changedFields: string[] = [];
        const changesWithBefore = prepared.changes.map((c) => {
          changedFields.push(c.field);
          const before = c.field === 'supplierName' ? invoice.supplierNameRaw : oldValues[c.field];
          return { field: c.field, before: before ?? null, after: c.after ?? null };
        });
        if (prepared.normalizedLines !== null) {
          changedFields.push('lines');
          changesWithBefore.push({
            field: 'lines',
            before: existingLines.map((l) => ({
              lineNo: l.lineNo, description: l.description, quantity: decStr(l.quantity),
              unitPrice: decStr(l.unitPrice), lineTotal: decStr(l.lineTotal),
            })) as any,
            after: prepared.normalizedLines as any,
          });
        }
        if (changesWithBefore.length === 0) {
          await completeIdempotency(tx, {
            organizationId: user.organizationId,
            operation: 'invoice.update',
            idempotencyKey,
            responseType: 'SupplierInvoice',
            responseId: invoiceId,
          });
          return { replayed: false as const, noChanges: true as const };
        }
        history.push({
          at: new Date().toISOString(),
          byUserId: user.userId,
          changes: changesWithBefore,
        });
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            ...prepared.data,
            correctionHistory: history as any,
            matchingStatus: 'NOT_RUN',
          },
        });
        if (prepared.normalizedLines !== null) {
          await tx.supplierInvoiceLine.deleteMany({ where: { organizationId: user.organizationId, invoiceId } });
          if (prepared.normalizedLines.length > 0) {
            await tx.supplierInvoiceLine.createMany({
              data: prepared.normalizedLines.map((l) => ({
                ...l,
                organizationId: user.organizationId,
                invoiceId,
              })),
            });
          }
        }
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'invoice.update',
          idempotencyKey,
          responseType: 'SupplierInvoice',
          responseId: invoiceId,
        });
        const fieldChanges = changesWithBefore.slice(0, 6).map((c) =>
          `${c.field}: ${auditValueSummary(c.before)} -> ${auditValueSummary(c.after)}`.slice(0, 110),
        );
        return { replayed: false as const, noChanges: false as const, changedFields, fieldChanges };
      });
      replayed = result.replayed;
      if (!replayed && !result.noChanges) {
        await this.recordAudit(user, 'invoice.fields.corrected', invoiceId, requestId, {
          invoiceId,
          changedFields: result.changedFields ?? [],
          fieldChanges: result.fieldChanges ?? [],
          status: 'NEEDS_REVIEW',
        });
        await this.runMatchingForInvoice(this.prisma as any, user, invoiceId, requestId, {
          autoDetect: true,
          explicitPurchaseOrder: undefined,
        });
      }
    } catch (e) {
      mapDbError(e);
      throw e;
    }
    return this.getDetail(user, invoiceId);
  }

  async match(
    user: RequestUser,
    id: string,
    body: MatchSupplierInvoiceDto,
    idempotencyKey: string,
    requestId: string | null,
  ) {
    const invoiceId = requiredUuid(id, 'id');
    const hasExplicitPo = Object.prototype.hasOwnProperty.call(body ?? {}, 'purchaseOrderId');
    const explicitPoInput = hasExplicitPo ? body.purchaseOrderId ?? null : undefined;
    const auto = Boolean(body?.auto);
    let replayed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const invoice = await tx.supplierInvoice.findFirst({
          where: { id: invoiceId, organizationId: user.organizationId },
        });
        if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
        if (invoice.status === 'VALIDATED' || invoice.status === 'REJECTED') {
          throw new AppError('INVALID_STATE_TRANSITION');
        }
        if (explicitPoInput) {
          const po = await tx.purchaseOrder.findFirst({
            where: { id: explicitPoInput, organizationId: user.organizationId },
            select: { id: true },
          });
          if (!po) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'invoice.match',
          idempotencyKey,
          payloadHash: hashPayload({ invoiceId, purchaseOrderId: explicitPoInput ?? null, auto }),
        });
        if (!claim.claimed) return { replayed: true as const };
        let targetPoId: string | null = invoice.purchaseOrderId;
        if (hasExplicitPo) targetPoId = explicitPoInput ?? null;
        if (!targetPoId && auto && invoice.poReference) {
          const found = await tx.purchaseOrder.findFirst({
            where: { organizationId: user.organizationId, poNumber: { equals: invoice.poReference, mode: 'insensitive' } },
            select: { id: true },
          });
          if (found) targetPoId = found.id;
        }
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: { purchaseOrderId: targetPoId, matchingStatus: 'NOT_RUN' },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'invoice.match',
          idempotencyKey,
          responseType: 'SupplierInvoice',
          responseId: invoiceId,
        });
        return { replayed: false as const };
      });
      replayed = result.replayed;
      if (!replayed) {
        await this.runMatchingForInvoice(this.prisma as any, user, invoiceId, requestId, {
          autoDetect: auto,
          explicitPurchaseOrder: hasExplicitPo ? explicitPoInput ?? null : undefined,
        });
      }
    } catch (e) {
      mapDbError(e);
      throw e;
    }
    return this.getDetail(user, invoiceId);
  }

  private computeIntrinsicFindings(invoice: any, lines: any[], latestExtraction: any | null): FindingDraft[] {
    const findings: FindingDraft[] = [];
    if (!invoice.supplierId && !invoice.supplierNameRaw && !invoice.supplierNameNormalized) {
      findings.push({
        severity: 'BLOCKER', code: 'MISSING_FIELD', message: 'Supplier is required before validation',
        field: 'supplierName', expectedValue: null, observedValue: null, tolerance: null,
      });
    }
    if (!invoice.invoiceNumber) {
      findings.push({
        severity: 'BLOCKER', code: 'MISSING_FIELD', message: 'Invoice number is required before validation',
        field: 'invoiceNumber', expectedValue: null, observedValue: null, tolerance: null,
      });
    }
    if (!invoice.invoiceDate) {
      findings.push({
        severity: 'BLOCKER', code: 'MISSING_FIELD', message: 'Invoice date is required before validation',
        field: 'invoiceDate', expectedValue: null, observedValue: null, tolerance: null,
      });
    }
    if (!invoice.currencyCode) {
      findings.push({
        severity: 'BLOCKER', code: 'MISSING_FIELD', message: 'Currency code is required before validation',
        field: 'currencyCode', expectedValue: null, observedValue: null, tolerance: null,
      });
    }
    if (invoice.total === null || invoice.total === undefined) {
      findings.push({
        severity: 'BLOCKER', code: 'MISSING_FIELD', message: 'Invoice total is required before validation',
        field: 'total', expectedValue: null, observedValue: null, tolerance: null,
      });
    }
    const subtotal = toMicros(decStr(invoice.subtotal));
    const tax = toMicros(decStr(invoice.taxTotal));
    const total = toMicros(decStr(invoice.total));
    if (subtotal !== null && tax !== null && total !== null) {
      const sum = subtotal + tax;
      const diff = sum > total ? sum - total : total - sum;
      if (diff > MONEY_TOLERANCE_MICROS) {
        findings.push({
          severity: 'BLOCKER', code: 'INVALID_TOTALS',
          message: 'Invoice arithmetic mismatch: subtotal plus tax does not equal total',
          field: 'total', expectedValue: formatMicros(sum, 2), observedValue: formatMicros(total, 2), tolerance: '0.01',
        });
      }
    }
    let lineTotalsSum = 0n;
    let lineTaxSum = 0n;
    let allLinesHaveTax = lines.length > 0;
    for (const line of lines) {
      const q = toMicros(decStr(line.quantity));
      const u = toMicros(decStr(line.unitPrice));
      const d = toMicros(decStr(line.discountAmount) ?? '0') ?? 0n;
      const t = toMicros(decStr(line.lineTotal));
      if (q !== null && u !== null && t !== null) {
        const expected = (q * u) / 1_000_000n - d;
        lineTotalsSum += t;
        const diff = expected > t ? expected - t : t - expected;
        if (diff > MONEY_TOLERANCE_MICROS) {
          findings.push({
            severity: 'BLOCKER', code: 'INVALID_TOTALS',
            message: `Line ${line.lineNo} arithmetic mismatch: quantity × unit price does not equal line total`,
            field: `lines[${line.lineNo}]`, expectedValue: formatMicros(expected, 2), observedValue: formatMicros(t, 2), tolerance: '0.01',
          });
        }
      }
      if (line.taxAmount !== null && line.taxAmount !== undefined) {
        lineTaxSum += toMicros(decStr(line.taxAmount)) ?? 0n;
      } else {
        allLinesHaveTax = false;
      }
    }
    if (lines.length > 0 && subtotal !== null && lineTotalsSum > 0n) {
      const diff = lineTotalsSum > subtotal ? lineTotalsSum - subtotal : subtotal - lineTotalsSum;
      if (diff > MONEY_TOLERANCE_MICROS) {
        findings.push({
          severity: 'WARNING', code: 'INVALID_TOTALS',
          message: 'Sum of invoice lines does not equal invoice subtotal',
          field: 'subtotal', expectedValue: formatMicros(lineTotalsSum, 2), observedValue: formatMicros(subtotal, 2), tolerance: '0.01',
        });
      }
    }
    if (allLinesHaveTax && tax !== null) {
      const diff = lineTaxSum > tax ? lineTaxSum - tax : tax - lineTaxSum;
      if (diff > MONEY_TOLERANCE_MICROS) {
        findings.push({
          severity: 'BLOCKER', code: 'TAX_MISMATCH',
          message: 'Sum of line tax amounts does not equal invoice tax total',
          field: 'taxTotal', expectedValue: formatMicros(lineTaxSum, 2), observedValue: formatMicros(tax, 2), tolerance: '0.01',
        });
      }
    }
    if (invoice.dueDate && invoice.invoiceDate) {
      const due = new Date(invoice.dueDate).getTime();
      const inv = new Date(invoice.invoiceDate).getTime();
      if (Number.isFinite(due) && Number.isFinite(inv) && due < inv) {
        findings.push({
          severity: 'WARNING', code: 'DUE_DATE_INVALID',
          message: 'Due date precedes invoice date',
          field: 'dueDate', expectedValue: dateOnly(invoice.invoiceDate), observedValue: dateOnly(invoice.dueDate), tolerance: null,
        });
      }
    }
    if (invoice.extractionStatus === 'FAILED') {
      const failureCode = latestExtraction?.errorCode === 'UNREADABLE_DOCUMENT' ? 'UNREADABLE_DOCUMENT' : 'EXTRACTION_FAILED';
      findings.push({
        severity: 'BLOCKER', code: failureCode,
        message: failureCode === 'UNREADABLE_DOCUMENT'
          ? 'Document could not be read; review and correct fields manually or upload a clearer file'
          : 'Document extraction failed; review and correct fields or retry extraction',
        field: null, expectedValue: null, observedValue: latestExtraction?.errorCode ?? null, tolerance: null,
      });
    }
    const extracted = latestExtraction?.extractedData as ParsedInvoice | null;
    if (extracted && extracted.fields) {
      const fieldMap = extracted.fields as Record<string, any>;
      for (const [name, f] of Object.entries(fieldMap)) {
        if (f && f.value !== null && typeof f.confidence === 'number' && f.confidence < 0.6) {
          findings.push({
            severity: 'WARNING', code: 'LOW_CONFIDENCE',
            message: `Field ${name} has low extraction confidence (${f.confidence})`,
            field: name, expectedValue: null, observedValue: String(f.value), tolerance: null,
          });
        }
      }
    }
    return findings;
  }

  private async detectDuplicateFindings(client: any, invoice: any): Promise<{ findings: FindingDraft[]; duplicateMatches: any[] }> {
    const others = await client.supplierInvoice.findMany({
      where: { organizationId: invoice.organizationId, id: { not: invoice.id } },
      select: {
        id: true, status: true, supplierId: true, supplierNameNormalized: true,
        invoiceNumber: true, normalizedInvoiceNumber: true, invoiceDate: true,
        currencyCode: true, total: true, fileSha256: true, createdAt: true,
      },
    });
    const findings: FindingDraft[] = [];
    const duplicateMatches: any[] = [];
    const sameSupplier = (o: any): boolean => {
      if (invoice.supplierId && o.supplierId) return invoice.supplierId === o.supplierId;
      if (invoice.supplierNameNormalized && o.supplierNameNormalized) {
        return invoice.supplierNameNormalized === o.supplierNameNormalized;
      }
      return false;
    };
    const fileMatches = others.filter((o: any) => o.fileSha256 === invoice.fileSha256);
    if (fileMatches.length > 0) {
      const other = fileMatches[0];
      findings.push({
        severity: 'BLOCKER', code: 'DUPLICATE_FILE',
        message: `This file content was already uploaded as invoice ${other.invoiceNumber ?? other.id}`,
        field: 'fileSha256', expectedValue: null, observedValue: invoice.fileSha256, tolerance: null,
        evidence: { otherInvoiceId: other.id, otherStatus: other.status },
      });
      duplicateMatches.push({ type: 'DUPLICATE_FILE', otherInvoiceId: other.id });
    }
    const numberMatches = invoice.normalizedInvoiceNumber
      ? others.filter((o: any) => o.normalizedInvoiceNumber === invoice.normalizedInvoiceNumber && sameSupplier(o))
      : [];
    if (numberMatches.length > 0) {
      const other = numberMatches[0];
      findings.push({
        severity: 'BLOCKER', code: 'DUPLICATE_INVOICE',
        message: `Another invoice with the same supplier and invoice number already exists (${other.invoiceNumber ?? other.id})`,
        field: 'invoiceNumber', expectedValue: null, observedValue: invoice.invoiceNumber, tolerance: null,
        evidence: { otherInvoiceId: other.id, otherStatus: other.status, normalizedInvoiceNumber: invoice.normalizedInvoiceNumber },
      });
      duplicateMatches.push({ type: 'DUPLICATE_INVOICE', otherInvoiceId: other.id });
    }
    const fuzzyDate = dateOnly(invoice.invoiceDate);
    const fuzzyTotal = decStr(invoice.total);
    if (numberMatches.length === 0 && invoice.currencyCode && fuzzyDate && fuzzyTotal !== null) {
      const fuzzy = others.find((o: any) =>
        sameSupplier(o) &&
        dateOnly(o.invoiceDate) === fuzzyDate &&
        o.currencyCode === invoice.currencyCode &&
        decStr(o.total) === fuzzyTotal &&
        !(invoice.normalizedInvoiceNumber && o.normalizedInvoiceNumber === invoice.normalizedInvoiceNumber),
      );
      if (fuzzy) {
        findings.push({
          severity: 'WARNING', code: 'POSSIBLE_DUPLICATE',
          message: 'Possible duplicate: same supplier, date, currency and total as another invoice',
          field: 'total', expectedValue: null, observedValue: fuzzyTotal, tolerance: null,
          evidence: { otherInvoiceId: fuzzy.id, otherStatus: fuzzy.status },
        });
        duplicateMatches.push({ type: 'POSSIBLE_DUPLICATE', otherInvoiceId: fuzzy.id });
      }
    }
    return { findings, duplicateMatches };
  }

  private async runMatchingForInvoice(
    client: any,
    user: RequestUser,
    invoiceId: string,
    requestId: string | null,
    opts: { autoDetect: boolean; explicitPurchaseOrder: string | null | undefined },
  ) {
    const invoice = await client.supplierInvoice.findFirst({
      where: { id: invoiceId, organizationId: user.organizationId },
    });
    if (!invoice) return null;
    const lines = await client.supplierInvoiceLine.findMany({
      where: { organizationId: user.organizationId, invoiceId },
      orderBy: { lineNo: 'asc' },
    });
    const latestExtraction = await client.invoiceExtraction.findFirst({
      where: { organizationId: user.organizationId, invoiceId },
      orderBy: { attemptNo: 'desc' },
    });
    const findings: FindingDraft[] = this.computeIntrinsicFindings(invoice, lines, latestExtraction);
    const dup = await this.detectDuplicateFindings(client, invoice);
    findings.push(...dup.findings);

    let targetPoId: string | null = invoice.purchaseOrderId ?? null;
    if (opts.explicitPurchaseOrder !== undefined) targetPoId = opts.explicitPurchaseOrder;
    if (!targetPoId && opts.autoDetect && invoice.poReference) {
      const found = await client.purchaseOrder.findFirst({
        where: { organizationId: user.organizationId, poNumber: { equals: invoice.poReference, mode: 'insensitive' } },
        select: { id: true },
      });
      if (found) targetPoId = found.id;
    }

    const summary: Record<string, any> = {
      rulesVersion: RULES_VERSION,
      purchaseOrderId: targetPoId,
      duplicateMatches: dup.duplicateMatches,
      lines: [],
      totals: {
        invoiceSubtotal: decStr(invoice.subtotal),
        invoiceTax: decStr(invoice.taxTotal),
        invoiceTotal: decStr(invoice.total),
        currencyCode: invoice.currencyCode,
      },
    };
    const lineMatchStatus = new Map<string, { status: string | null; notes: string | null }>();

    if (targetPoId) {
      const po = await client.purchaseOrder.findFirst({
        where: { id: targetPoId, organizationId: user.organizationId },
        include: {
          supplier: true,
          lines: true,
          goodsReceipts: { where: { status: 'POSTED' }, include: { lines: true } },
        },
      });
      if (!po) throw new AppError('RESOURCE_NOT_FOUND');
      if (invoice.purchaseOrderId !== targetPoId) {
        await client.supplierInvoice.update({ where: { id: invoiceId }, data: { purchaseOrderId: targetPoId } });
        invoice.purchaseOrderId = targetPoId;
      }

      if (!invoice.supplierId) {
        findings.push({
          severity: 'WARNING', code: 'UNKNOWN_SUPPLIER',
          message: 'Invoice supplier is not linked to a supplier master record',
          field: 'supplierId', expectedValue: po.supplierId, observedValue: invoice.supplierNameRaw ?? null, tolerance: null,
        });
      } else if (invoice.supplierId !== po.supplierId) {
        findings.push({
          severity: 'BLOCKER', code: 'SUPPLIER_MISMATCH',
          message: 'Invoice supplier does not match the purchase order supplier',
          field: 'supplierId', expectedValue: po.supplier.name, observedValue: invoice.supplierNameRaw ?? invoice.supplierId, tolerance: null,
          evidence: { purchaseOrderId: po.id, poSupplierId: po.supplierId, invoiceSupplierId: invoice.supplierId },
        });
      }
      if (invoice.poReference && po.poNumber && invoice.poReference.trim().toLowerCase() !== po.poNumber.trim().toLowerCase()) {
        findings.push({
          severity: 'WARNING', code: 'PO_REFERENCE_MISMATCH',
          message: 'Invoice purchase order reference differs from the linked purchase order number',
          field: 'poReference', expectedValue: po.poNumber, observedValue: invoice.poReference, tolerance: null,
        });
      }

      const poCurrencies = [...new Set(po.lines.map((l: any) => l.currencyCode).filter((c: any): c is string => !!c))];
      const expectedCurrency = poCurrencies[0] ?? po.supplier?.currencyCode ?? null;
      if (invoice.currencyCode && expectedCurrency && invoice.currencyCode !== expectedCurrency) {
        findings.push({
          severity: 'BLOCKER', code: 'CURRENCY_MISMATCH',
          message: 'Invoice currency differs from purchase order currency; no FX conversion is performed',
          field: 'currencyCode', expectedValue: expectedCurrency, observedValue: invoice.currencyCode, tolerance: null,
        });
      }

      const productIds = [...new Set([
        ...po.lines.map((l: any) => l.productId),
        ...lines.map((l: any) => l.productId).filter((v: any) => !!v),
      ])] as string[];
      const products = productIds.length > 0
        ? await client.product.findMany({
            where: { organizationId: user.organizationId, id: { in: productIds } },
            select: { id: true, sku: true, name: true, baseUnit: { select: { code: true, name: true } } },
          })
        : [];
      const productById = new Map<string, any>(products.map((p: any) => [p.id, p]));

      // Aggregate PO lines by product.
      const poByProduct = new Map<string, { productId: string; ordered: bigint; received: bigint; poLineIds: string[]; unitPrice: bigint | null; unitPriceRaw: string | null; lineNo: number }>();
      const postedReceiptLines = po.goodsReceipts.flatMap((gr: any) => gr.lines ?? []);
      for (const poLine of po.lines) {
        const entry: { productId: string; ordered: bigint; received: bigint; poLineIds: string[]; unitPrice: bigint | null; unitPriceRaw: string | null; lineNo: number } = poByProduct.get(poLine.productId) ?? {
          productId: poLine.productId,
          ordered: 0n,
          received: 0n,
          poLineIds: [],
          unitPrice: poLine.unitPrice !== null && poLine.unitPrice !== undefined ? toMicros(decStr(poLine.unitPrice)) : null,
          unitPriceRaw: decStr(poLine.unitPrice),
          lineNo: poLine.lineNo,
        };
        entry.ordered += toMicros(decStr(poLine.orderedQuantity)) ?? 0n;
        entry.poLineIds.push(poLine.id);
        poByProduct.set(poLine.productId, entry);
      }
      for (const grLine of postedReceiptLines) {
        for (const entry of poByProduct.values()) {
          if (entry.poLineIds.includes(grLine.purchaseOrderLineId)) {
            entry.received += toMicros(decStr(grLine.receivedQuantity)) ?? 0n;
          }
        }
      }

      // Previously validated invoices for the same PO (cumulative over-invoicing).
      const previousInvoices = await client.supplierInvoice.findMany({
        where: {
          organizationId: user.organizationId,
          purchaseOrderId: po.id,
          status: 'VALIDATED',
          id: { not: invoice.id },
        },
        select: { id: true },
      });
      const previousIds = previousInvoices.map((p: any) => p.id);
      const previousLines = previousIds.length > 0
        ? await client.supplierInvoiceLine.findMany({
            where: { organizationId: user.organizationId, invoiceId: { in: previousIds } },
            select: { invoiceId: true, productId: true, extractedProductReference: true, quantity: true },
          })
        : [];
      const previousByProduct = new Map<string, bigint>();
      for (const pl of previousLines) {
        const productId = pl.productId ?? null;
        if (!productId) continue;
        previousByProduct.set(productId, (previousByProduct.get(productId) ?? 0n) + (toMicros(decStr(pl.quantity)) ?? 0n));
      }

      // Map each invoice line to a PO product.
      const currentByProduct = new Map<string, bigint>();
      const lineProductMap = new Map<string, string | null>();
      for (const line of lines) {
        let productId: string | null = line.productId ?? null;
        if (!productId && line.extractedProductReference) {
          const ref = line.extractedProductReference.toUpperCase();
          const bySku = products.find((p: any) => String(p.sku).toUpperCase() === ref);
          if (bySku) productId = bySku.id;
        }
        if (!productId && line.description) {
          const desc = String(line.description).toLowerCase();
          const byName = products.find((p: any) => desc.includes(String(p.name).toLowerCase()));
          if (byName) productId = byName.id;
        }
        if (productId && !poByProduct.has(productId)) {
          // Try matching by product reference across PO products
          const product = productById.get(productId);
          if (product) {
            const bySku = [...poByProduct.keys()].find((pid) => {
              const p = productById.get(pid);
              return p && String(p.sku).toUpperCase() === String(product.sku).toUpperCase();
            });
            if (bySku) productId = bySku;
          }
        }
        const matchedPoProduct = productId && poByProduct.has(productId) ? productId : null;
        lineProductMap.set(line.id, matchedPoProduct);
        if (!matchedPoProduct) {
          findings.push({
            severity: 'WARNING', code: 'UNMATCHED_LINE',
            message: `Invoice line ${line.lineNo} could not be matched to a purchase order line`,
            field: `lines[${line.lineNo}]`, expectedValue: null, observedValue: line.description || line.extractedProductReference || `line ${line.lineNo}`,
            tolerance: null,
            evidence: { invoiceLineId: line.id, lineNo: line.lineNo, purchaseOrderId: po.id },
          });
          lineMatchStatus.set(line.id, { status: 'UNMATCHED', notes: 'No matching purchase order line' });
          summary.lines.push({
            lineNo: line.lineNo,
            description: line.description,
            matched: false,
            quantity: decStr(line.quantity),
            unitPrice: decStr(line.unitPrice),
            lineTotal: decStr(line.lineTotal),
          });
          continue;
        }
        currentByProduct.set(matchedPoProduct, (currentByProduct.get(matchedPoProduct) ?? 0n) + (toMicros(decStr(line.quantity)) ?? 0n));
        const poProduct = poByProduct.get(matchedPoProduct)!;
        const product = productById.get(matchedPoProduct);
        const lineFlags: string[] = [];

        // Price variance: tolerance max(0.01 absolute, 0.5% relative).
        const invUnit = toMicros(decStr(line.unitPrice));
        if (poProduct.unitPrice !== null && invUnit !== null) {
          const diff = invUnit > poProduct.unitPrice ? invUnit - poProduct.unitPrice : poProduct.unitPrice - invUnit;
          const relativeLimit = (poProduct.unitPrice * 5n) / 1000n;
          const tolerance = relativeLimit > MONEY_TOLERANCE_MICROS ? relativeLimit : MONEY_TOLERANCE_MICROS;
          if (diff > tolerance) {
            findings.push({
              severity: 'WARNING', code: 'PRICE_VARIANCE',
              message: `Unit price variance on line ${line.lineNo} exceeds tolerance`,
              field: `lines[${line.lineNo}]`,
              expectedValue: formatMicros(poProduct.unitPrice, 2),
              observedValue: invUnit !== null ? formatMicros(invUnit, 2) : null,
              tolerance: `${formatMicros(tolerance, 2)} (max 0.01 or 0.5%)`,
              evidence: { purchaseOrderId: po.id, productId: matchedPoProduct, invoiceLineId: line.id },
            });
            lineFlags.push('PRICE_VARIANCE');
          }
        }
        if (line.unitText && product?.baseUnit?.code && String(line.unitText).trim().toLowerCase() !== String(product.baseUnit.code).trim().toLowerCase()) {
          findings.push({
            severity: 'WARNING', code: 'UNIT_MISMATCH',
            message: `Unit on line ${line.lineNo} differs from product base unit`,
            field: `lines[${line.lineNo}]`,
            expectedValue: String(product.baseUnit.code),
            observedValue: String(line.unitText),
            tolerance: null,
            evidence: { purchaseOrderId: po.id, productId: matchedPoProduct, invoiceLineId: line.id },
          });
          lineFlags.push('UNIT_MISMATCH');
        }
        lineMatchStatus.set(line.id, { status: lineFlags.length ? 'VARIANCE' : 'MATCHED', notes: lineFlags.join(', ') || 'Matched to purchase order line' });
        summary.lines.push({
          lineNo: line.lineNo,
          invoiceLineId: line.id,
          productId: matchedPoProduct,
          productSku: product?.sku ?? null,
          productName: product?.name ?? null,
          description: line.description,
          matched: true,
          quantity: decStr(line.quantity),
          unitPrice: decStr(line.unitPrice),
          lineTotal: decStr(line.lineTotal),
          poOrderedQuantity: formatMicros(poProduct.ordered, 0),
          poReceivedQuantity: formatMicros(poProduct.received, 0),
          previouslyInvoicedQuantity: formatMicros(previousByProduct.get(matchedPoProduct) ?? 0n, 0),
          unitPriceExpected: poProduct.unitPriceRaw,
          unitPriceObserved: decStr(line.unitPrice),
        });
      }

      // PO-level quantity checks: missing receipt, partial receipt, cumulative over-invoicing.
      let anyReceipt = false;
      for (const entry of poByProduct.values()) {
        if (entry.received > 0n) anyReceipt = true;
        const product = productById.get(entry.productId);
        if (entry.received > 0n && entry.received < entry.ordered) {
          findings.push({
            severity: 'WARNING', code: 'PARTIAL_RECEIPT',
            message: `Purchase order line for ${product?.sku ?? entry.productId} is only partially received`,
            field: `poLines[${product?.sku ?? entry.productId}]`,
            expectedValue: formatMicros(entry.ordered, 0),
            observedValue: formatMicros(entry.received, 0),
            tolerance: '0',
            evidence: { purchaseOrderId: po.id, productId: entry.productId, lineNo: entry.lineNo },
          });
        }
        {
          const previous = previousByProduct.get(entry.productId) ?? 0n;
          const current = currentByProduct.get(entry.productId) ?? 0n;
          const cumulative = previous + current;
          if (current > 0n) {
            const evidence = {
              purchaseOrderId: po.id, productId: entry.productId,
              orderedQuantity: formatMicros(entry.ordered, 0),
              receivedQuantity: formatMicros(entry.received, 0),
              previouslyValidatedQuantity: formatMicros(previous, 0),
              currentInvoiceQuantity: formatMicros(current, 0),
            };
            if (cumulative > entry.ordered) {
              findings.push({
                severity: 'BLOCKER', code: 'OVER_INVOICING',
                message: `Cumulative invoiced quantity for ${product?.sku ?? entry.productId} exceeds ordered quantity`,
                field: `poLines[${product?.sku ?? entry.productId}]`,
                expectedValue: formatMicros(entry.ordered, 0),
                observedValue: formatMicros(cumulative, 0),
                tolerance: '0',
                evidence,
              });
              for (const line of lines) {
                if (lineProductMap.get(line.id) === entry.productId) {
                  const prev = lineMatchStatus.get(line.id);
                  lineMatchStatus.set(line.id, { status: 'VARIANCE', notes: [prev?.notes, 'OVER_INVOICING'].filter(Boolean).join(', ') });
                }
              }
            }
            if (cumulative > entry.received) {
              findings.push({
                severity: 'BLOCKER',
                code: entry.received === 0n ? 'OVER_RECEIPT_REFERENCE' : 'OVER_RECEIPT_REFERENCE',
                message: entry.received === 0n
                  ? `Invoice line for ${product?.sku ?? entry.productId} references quantity with no posted goods receipt`
                  : `Cumulative invoiced quantity for ${product?.sku ?? entry.productId} exceeds received quantity`,
                field: `poLines[${product?.sku ?? entry.productId}]`,
                expectedValue: formatMicros(entry.received, 0),
                observedValue: formatMicros(cumulative, 0),
                tolerance: '0',
                evidence,
              });
              for (const line of lines) {
                if (lineProductMap.get(line.id) === entry.productId) {
                  const prev = lineMatchStatus.get(line.id);
                  lineMatchStatus.set(line.id, { status: 'VARIANCE', notes: [prev?.notes, 'OVER_RECEIPT_REFERENCE'].filter(Boolean).join(', ') });
                }
              }
            }
          }
          for (const mline of summary.lines) {
            if (mline.productId === entry.productId) {
              mline.cumulativeInvoicedQuantity = formatMicros(cumulative, 0);
              mline.capQuantity = formatMicros(entry.received < entry.ordered ? entry.received : entry.ordered, 0);
            }
          }
        }
      }
      if (!anyReceipt) {
        findings.push({
          severity: 'BLOCKER', code: 'MISSING_RECEIPT',
          message: 'Purchase order has no posted goods receipt; invoice cannot be matched to a receipt',
          field: 'purchaseOrderId', expectedValue: 'POSTED goods receipt', observedValue: 'none', tolerance: null,
          evidence: { purchaseOrderId: po.id, goodsReceiptCount: 0 },
        });
      }
      summary.purchaseOrder = {
        id: po.id,
        poNumber: po.poNumber,
        status: po.status,
        supplierId: po.supplierId,
        supplierName: po.supplier?.name ?? null,
        currencyCode: expectedCurrency,
        lineCount: po.lines.length,
      };
    } else {
      findings.push({
        severity: 'WARNING', code: 'MISSING_PO',
        message: invoice.poReference
          ? `No matching purchase order found for reference ${invoice.poReference}`
          : 'No purchase order is linked to this invoice',
        field: 'purchaseOrderId', expectedValue: null, observedValue: invoice.poReference ?? null, tolerance: null,
      });
      summary.purchaseOrder = null;
    }

    const blockerCount = findings.filter((f) => f.severity === 'BLOCKER').length;
    const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
    const matchingStatus = !targetPoId
      ? 'NO_PO'
      : blockerCount > 0
        ? 'MATCHED_WITH_BLOCKERS'
        : warningCount > 0
          ? 'MATCHED_WITH_VARIANCE'
          : 'MATCHED';

    const run = await client.invoiceMatchRun.create({
      data: {
        organizationId: user.organizationId,
        invoiceId,
        purchaseOrderId: targetPoId,
        rulesVersion: RULES_VERSION,
        createdByUserId: user.userId,
        summary: summary as any,
      },
      select: { id: true },
    });
    if (findings.length > 0) {
      await client.invoiceMatchFinding.createMany({
        data: findings.map((f) => ({
          organizationId: user.organizationId,
          invoiceId,
          matchRunId: run.id,
          severity: f.severity,
          code: f.code,
          message: f.message,
          field: f.field,
          expectedValue: f.expectedValue,
          observedValue: f.observedValue,
          tolerance: f.tolerance,
          ...(f.evidence ? { evidence: f.evidence as any } : {}),
        })),
      });
    }
    await client.supplierInvoice.update({
      where: { id: invoiceId },
      data: { matchingStatus },
    });
    for (const line of lines) {
      const status = lineMatchStatus.get(line.id);
      if (targetPoId) {
        await client.supplierInvoiceLine.update({
          where: { id: line.id },
          data: { matchStatus: status?.status ?? null, matchNotes: status?.notes ?? null },
        });
      } else {
        await client.supplierInvoiceLine.update({
          where: { id: line.id },
          data: { matchStatus: null, matchNotes: null },
        });
      }
    }
    await this.recordAudit(user, 'invoice.match.generated', invoiceId, requestId, {
      invoiceId,
      invoiceMatchRunId: run.id,
      status: matchingStatus,
      ...(targetPoId ? { purchaseOrderId: targetPoId } : {}),
      findingCodes: auditMetadataForFindings(findings),
    });
    return { runId: run.id, matchingStatus, findings };
  }

  async validate(
    user: RequestUser,
    id: string,
    body: ValidateSupplierInvoiceDto,
    idempotencyKey: string,
    requestId: string | null,
  ) {
    const invoiceId = requiredUuid(id, 'id');
    const overrideReason = body?.overrideReason?.trim() ? body.overrideReason.trim() : null;
    let replayed = false;
    let blockerCodes: string[] = [];
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const invoice = await tx.supplierInvoice.findFirst({
          where: { id: invoiceId, organizationId: user.organizationId },
        });
        if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
        if (invoice.uploadedByUserId === user.userId) {
          throw new AppError('FORBIDDEN', { message: 'Uploader cannot validate or reject their own invoice' });
        }
        if (invoice.status !== 'NEEDS_REVIEW') {
          throw new AppError('INVALID_STATE_TRANSITION');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'invoice.validate',
          idempotencyKey,
          payloadHash: hashPayload({ invoiceId, overrideReason }),
        });
        if (!claim.claimed) return { replayed: true as const };
        const lines = await tx.supplierInvoiceLine.findMany({
          where: { organizationId: user.organizationId, invoiceId },
          orderBy: { lineNo: 'asc' },
        });
        const latestExtraction = await tx.invoiceExtraction.findFirst({
          where: { organizationId: user.organizationId, invoiceId },
          orderBy: { attemptNo: 'desc' },
        });
        const intrinsic = this.computeIntrinsicFindings(invoice, lines, latestExtraction);
        const dup = await this.detectDuplicateFindings(tx, invoice);
        const latestRun = await tx.invoiceMatchRun.findFirst({
          where: { organizationId: user.organizationId, invoiceId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true },
        });
        const storedFindings = latestRun
          ? await tx.invoiceMatchFinding.findMany({
              where: { organizationId: user.organizationId, invoiceId, matchRunId: latestRun.id, severity: 'BLOCKER' },
              select: { code: true, message: true, field: true },
            })
          : [];
        const blockers = new Map<string, FindingDraft>();
        for (const f of [...intrinsic, ...dup.findings]) {
          if (f.severity === 'BLOCKER') blockers.set(`${f.code}:${f.field ?? ''}`, f);
        }
        for (const f of storedFindings) {
          const key = `${f.code}:${f.field ?? ''}`;
          if (!blockers.has(key)) {
            blockers.set(key, {
              severity: 'BLOCKER', code: f.code, message: f.message, field: f.field,
              expectedValue: null, observedValue: null, tolerance: null,
            });
          }
        }
        const blockerList = [...blockers.values()];
        const hardBlockCodes = new Set(['DUPLICATE_INVOICE', 'DUPLICATE_FILE', 'MISSING_FIELD']);
        const hardBlockers = blockerList.filter((b) => hardBlockCodes.has(b.code));
        if (hardBlockers.length > 0) {
          throw new AppError('CONFLICT', {
            message: hardBlockers.some((b) => b.code === 'MISSING_FIELD')
              ? 'Invoice cannot be validated: required fields are missing'
              : 'Exact duplicate invoice or file blocks validation',
            details: { blockers: hardBlockers.map((b) => ({ code: b.code, field: b.field, message: b.message })) },
          });
        }
        if (blockerList.length > 0 && !overrideReason) {
          throw new AppError('CONFLICT', {
            message: 'Invoice cannot be validated: unresolved blockers',
            details: { blockers: blockerList.map((b) => ({ code: b.code, field: b.field, message: b.message })) },
          });
        }
        blockerCodes = blockerList.map((b) => b.code);
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            status: 'VALIDATED',
            validatedByUserId: user.userId,
            validatedAt: new Date(),
            overrideReason,
          },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'invoice.validate',
          idempotencyKey,
          responseType: 'SupplierInvoice',
          responseId: invoiceId,
        });
        return { replayed: false as const };
      });
      replayed = result.replayed;
    } catch (e) {
      mapDbError(e);
      throw e;
    }
    if (!replayed) {
      await this.recordAudit(user, 'invoice.validated', invoiceId, requestId, {
        invoiceId,
        previousStatus: 'NEEDS_REVIEW',
        nextStatus: 'VALIDATED',
        ...(overrideReason ? { overrideReason } : {}),
        ...(blockerCodes.length > 0 ? { findingCodes: blockerCodes.slice(0, 20) } : {}),
      });
    }
    return this.getDetail(user, invoiceId);
  }

  async reject(
    user: RequestUser,
    id: string,
    body: RejectSupplierInvoiceDto,
    idempotencyKey: string,
    requestId: string | null,
  ) {
    const invoiceId = requiredUuid(id, 'id');
    const reason = requiredString(body?.reason, 'reason', 500);
    let replayed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const invoice = await tx.supplierInvoice.findFirst({
          where: { id: invoiceId, organizationId: user.organizationId },
        });
        if (!invoice) throw new AppError('RESOURCE_NOT_FOUND');
        if (invoice.uploadedByUserId === user.userId) {
          throw new AppError('FORBIDDEN', { message: 'Uploader cannot validate or reject their own invoice' });
        }
        if (invoice.status !== 'NEEDS_REVIEW') {
          throw new AppError('INVALID_STATE_TRANSITION');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'invoice.reject',
          idempotencyKey,
          payloadHash: hashPayload({ invoiceId, reason }),
        });
        if (!claim.claimed) return { replayed: true as const };
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            status: 'REJECTED',
            rejectedByUserId: user.userId,
            rejectedAt: new Date(),
            rejectionReason: reason,
          },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'invoice.reject',
          idempotencyKey,
          responseType: 'SupplierInvoice',
          responseId: invoiceId,
        });
        return { replayed: false as const };
      });
      replayed = result.replayed;
    } catch (e) {
      mapDbError(e);
      throw e;
    }
    if (!replayed) {
      await this.recordAudit(user, 'invoice.rejected', invoiceId, requestId, {
        invoiceId,
        previousStatus: 'NEEDS_REVIEW',
        nextStatus: 'REJECTED',
        reason,
      });
    }
    return this.getDetail(user, invoiceId);
  }
}
