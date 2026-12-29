import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RequestUser } from '../../auth/auth.types.js';
import { AppError } from '../../common/errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OllamaEmbeddingClient, embeddingModel } from './ollama-embedding.client.js';
import { chunkText, clip, cosineSimilarity, normalizeText, safeSnippet, sha256 } from './rag.utils.js';
import type { RagCitation, RagIngestResult, RagSearchResult, RagSourceType } from './rag.types.js';
import type { ChunkDraft } from './rag.utils.js';

type EligibleInvoice = {
  id: string;
  organizationId: string;
  supplierId: string | null;
  supplierNameRaw: string | null;
  supplierNameNormalized: string | null;
  invoiceNumber: string | null;
  invoiceDate: Date | null;
  dueDate: Date | null;
  currencyCode: string | null;
  poReference: string | null;
  subtotal: any;
  taxTotal: any;
  total: any;
  status: string;
  fileSha256: string;
  updatedAt: Date;
  lines: Array<{
    lineNo: number;
    description: string;
    quantity: any;
    unitPrice: any;
    lineTotal: any;
    discountAmount: any;
    taxRate: any;
    taxAmount: any;
    extractedProductReference: string | null;
  }>;
  extractions: Array<{
    id: string;
    status: string;
    rawText: string | null;
    extractedData: any;
    fieldEvidence: any;
    warnings: any;
    createdAt: Date;
  }>;
};

const MAX_CHUNKS_PER_INVOICE = 40;
const MAX_CONTENT_CHARS = 1800;
const MAX_EVIDENCE_CHARS = 3500;
const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 8;

@Injectable()
export class InvoiceRagService {
  private readonly logger = new Logger(InvoiceRagService.name);
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly embeddings: OllamaEmbeddingClient,
  ) {}

  async status(user: RequestUser) {
    const [indexedDocs, indexedChunks, eligibleValidated] = await Promise.all([
      (this.prisma as any).invoiceRagDocument.count({ where: { organizationId: user.organizationId, status: 'INDEXED' } }),
      (this.prisma as any).invoiceRagChunk.count({ where: { organizationId: user.organizationId } }),
      this.prisma.supplierInvoice.count({ where: { organizationId: user.organizationId, status: 'VALIDATED' as any } }),
    ]);
    return {
      available: true,
      mode: 'local-test',
      embeddingModel: embeddingModel(),
      pgvectorAvailable: false,
      retrievalStrategy: 'tenant_filtered_app_cosine',
      indexedDocuments: indexedDocs,
      indexedChunks,
      eligibleValidatedInvoices: eligibleValidated,
      limits: { maxTopK: MAX_TOP_K, maxEvidenceChars: MAX_EVIDENCE_CHARS, maxChunksPerInvoice: MAX_CHUNKS_PER_INVOICE },
    };
  }

  async reindexInvoice(user: RequestUser, invoiceId: string): Promise<RagIngestResult> {
    const invoice = await this.loadEligibleInvoice(user.organizationId, invoiceId);
    if (!invoice) {
      // Only clear index if this invoice exists in-org but is not eligible.
      const existsInOrg = await this.prisma.supplierInvoice.findFirst({
        where: { organizationId: user.organizationId, id: invoiceId },
        select: { id: true },
      });
      if (existsInOrg) await this.clearInvoiceIndex(user.organizationId, invoiceId);
      return { invoiceId, status: 'SKIPPED_INELIGIBLE', chunkCount: 0, embeddingModel: embeddingModel() };
    }
    return this.ingestEligibleInvoice(invoice);
  }

  async reindexAllValidated(user: RequestUser): Promise<{ indexed: number; skipped: number; cleared: number; results: RagIngestResult[] }> {
    const ids = await this.prisma.supplierInvoice.findMany({
      where: { organizationId: user.organizationId, status: 'VALIDATED' as any },
      select: { id: true },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    const results: RagIngestResult[] = [];
    for (const row of ids) {
      const r = await this.reindexInvoice(user, row.id);
      results.push(r);
    }
    // clear stale docs for invoices that are no longer VALIDATED
    const stale = await (this.prisma as any).invoiceRagDocument.findMany({
      where: { organizationId: user.organizationId },
      select: { invoiceId: true },
    });
    const eligibleSet = new Set(ids.map((i) => i.id));
    let cleared = 0;
    for (const doc of stale) {
      if (!eligibleSet.has(doc.invoiceId)) {
        await this.clearInvoiceIndex(user.organizationId, doc.invoiceId);
        cleared++;
        results.push({ invoiceId: doc.invoiceId, status: 'CLEARED', chunkCount: 0, embeddingModel: embeddingModel() });
      }
    }
    return {
      indexed: results.filter((r) => r.status === 'INDEXED').length,
      skipped: results.filter((r) => r.status === 'SKIPPED_UNCHANGED' || r.status === 'SKIPPED_INELIGIBLE').length,
      cleared,
      results,
    };
  }

  async search(user: RequestUser, query: string, topK = DEFAULT_TOP_K): Promise<RagSearchResult> {
    const started = Date.now();
    const q = normalizeText(query).slice(0, 1000);
    if (!q) return { chunks: [], citations: [], evidenceText: '' };
    const limit = Math.max(1, Math.min(MAX_TOP_K, Math.floor(topK || DEFAULT_TOP_K)));
    const model = embeddingModel();

    // Only validated invoices in this tenant.
    const eligible = await this.prisma.supplierInvoice.findMany({
      where: { organizationId: user.organizationId, status: 'VALIDATED' as any },
      select: { id: true, invoiceNumber: true, supplierNameRaw: true, supplierNameNormalized: true, updatedAt: true, fileSha256: true },
      take: 500,
    });
    if (eligible.length === 0) return { chunks: [], citations: [], evidenceText: '' };
    const eligibleIds = new Set(eligible.map((i) => i.id));
    const invoiceMeta = new Map(eligible.map((i) => [i.id, i]));

    // Exclude stale/incompatible indexed docs. A doc is usable only when its
    // sourceHash matches the current validated source and embedding model matches.
    const docs = await (this.prisma as any).invoiceRagDocument.findMany({
      where: { organizationId: user.organizationId, status: 'INDEXED', invoiceId: { in: [...eligibleIds] } },
      select: { id: true, invoiceId: true, sourceHash: true, embeddingModel: true, embeddingDims: true },
      take: 500,
    });
    const usableDocIds = new Set<string>();
    for (const doc of docs) {
      if (doc.embeddingModel !== model) continue;
      const current = await this.loadEligibleInvoice(user.organizationId, doc.invoiceId);
      if (!current) continue; // status/tenant guard
      const { sourceHash } = this.buildSourceChunks(current);
      if (sourceHash !== doc.sourceHash) {
        this.logger.warn(`RAG stale index excluded invoice=${doc.invoiceId} reason=SOURCE_HASH_MISMATCH`);
        continue;
      }
      usableDocIds.add(doc.id);
    }
    if (usableDocIds.size === 0) {
      this.logger.log(`RAG search no usable docs org tenant-scoped candidates=0 durationMs=${Date.now() - started}`);
      return { chunks: [], citations: [], evidenceText: '' };
    }

    const rows = await (this.prisma as any).invoiceRagChunk.findMany({
      where: { organizationId: user.organizationId, documentId: { in: [...usableDocIds] }, invoiceId: { in: [...eligibleIds] } },
      select: { id: true, invoiceId: true, sourceType: true, sourceField: true, pageNumber: true, content: true, embedding: true, metadata: true, embeddingModel: true, embeddingDims: true },
      take: 2000,
    });
    if (rows.length === 0) return { chunks: [], citations: [], evidenceText: '' };

    let queryEmbedding: number[];
    let queryDims = 0;
    try {
      const emb = await this.embeddings.embed(q);
      queryEmbedding = emb.vector;
      queryDims = emb.dims;
    } catch (e: any) {
      this.logger.warn(`RAG embedding failed reason=${e?.message || 'unknown'}`);
      throw new AppError('SERVICE_UNAVAILABLE', {
        message: 'RAG embedding unavailable (local Ollama embedding model missing or unreachable).',
        details: { reason: e?.message || 'EMBED_UNAVAILABLE', embeddingModel: model },
      });
    }

    const scored = rows.map((r: any) => {
      const emb = Array.isArray(r.embedding) ? (r.embedding as number[]) : [];
      const score = (r.embeddingModel === model && r.embeddingDims === queryDims && emb.length === queryDims)
        ? cosineSimilarity(queryEmbedding, emb)
        : -1;
      const inv = invoiceMeta.get(r.invoiceId);
      const citation: RagCitation = {
        invoiceId: r.invoiceId,
        invoiceNumber: inv?.invoiceNumber ?? null,
        supplierName: inv?.supplierNameRaw ?? inv?.supplierNameNormalized ?? null,
        sourceType: r.sourceType as RagSourceType,
        pageNumber: typeof r.pageNumber === 'number' ? r.pageNumber : null,
        fieldName: r.sourceField ?? null,
        snippet: safeSnippet(r.content, 240),
        score,
      };
      return { ...r, score, citation };
    }).filter((r: any) => Number.isFinite(r.score) && r.score > 0.05)
      .sort((a: any, b: any) => b.score - a.score || String(a.id).localeCompare(String(b.id)))
      .slice(0, limit);

    const citations = scored.map((s: any) => s.citation);
    const evidenceText = this.buildEvidenceText(scored);
    this.logger.log(`RAG search org-scoped candidates=${rows.length} compared=${rows.length} returned=${scored.length} model=${model} durationMs=${Date.now() - started}`);
    return { chunks: scored, citations, evidenceText };
  }

  private buildEvidenceText(scored: any[]): string {
    const parts: string[] = [];
    let total = 0;
    for (const s of scored) {
      const header = `[SOURCE invoiceId=${s.invoiceId} invoiceNumber=${s.citation.invoiceNumber ?? 'N/A'} supplier=${s.citation.supplierName ?? 'N/A'} type=${s.citation.sourceType} field=${s.citation.fieldName ?? 'N/A'} page=${s.citation.pageNumber ?? 'N/A'} score=${s.score.toFixed(4)}]`;
      const block = `${header}\n${clip(normalizeText(s.content), 800)}`;
      if (total + block.length > MAX_EVIDENCE_CHARS) break;
      parts.push(block);
      total += block.length;
    }
    return parts.join('\n\n');
  }

  private async loadEligibleInvoice(organizationId: string, invoiceId: string): Promise<EligibleInvoice | null> {
    const invoice = await this.prisma.supplierInvoice.findFirst({
      where: { organizationId, id: invoiceId, status: 'VALIDATED' as any },
    }) as any;
    if (!invoice) return null;
    const [lines, extractions] = await Promise.all([
      (this.prisma as any).supplierInvoiceLine.findMany({
        where: { organizationId, invoiceId },
        orderBy: { lineNo: 'asc' },
      }),
      (this.prisma as any).invoiceExtraction.findMany({
        where: { organizationId, invoiceId },
        orderBy: { attemptNo: 'desc' },
        take: 1,
      }),
    ]);
    return { ...invoice, lines, extractions } as EligibleInvoice;
  }

  private buildSourceChunks(invoice: EligibleInvoice): { chunks: ChunkDraft[]; sourceVersion: string; sourceHash: string } {
    const supplierName = invoice.supplierNameRaw || invoice.supplierNameNormalized || '';
    const chunks: ChunkDraft[] = [];
    const fields: Array<[string, string | null | undefined]> = [
      ['invoiceNumber', invoice.invoiceNumber],
      ['supplierName', supplierName],
      ['invoiceDate', invoice.invoiceDate ? invoice.invoiceDate.toISOString().slice(0, 10) : null],
      ['dueDate', invoice.dueDate ? invoice.dueDate.toISOString().slice(0, 10) : null],
      ['currencyCode', invoice.currencyCode],
      ['poReference', invoice.poReference],
      ['subtotal', invoice.subtotal?.toString?.() ?? null],
      ['taxTotal', invoice.taxTotal?.toString?.() ?? null],
      ['total', invoice.total?.toString?.() ?? null],
      ['status', invoice.status],
    ];
    const reviewedLines = fields
      .filter(([, v]) => normalizeText(v as any))
      .map(([k, v]) => `${k}: ${normalizeText(String(v))}`);
    if (reviewedLines.length) {
      chunks.push({
        sourceType: 'reviewed_field',
        sourceField: 'invoice_header',
        pageNumber: null,
        content: `Validated supplier invoice (reviewed fields)\n${reviewedLines.join('\n')}`,
        metadata: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, supplierName },
      });
    }

    for (const line of invoice.lines || []) {
      const content = normalizeText([
        `Invoice line ${line.lineNo}`,
        line.extractedProductReference ? `productReference: ${line.extractedProductReference}` : '',
        `description: ${line.description || ''}`,
        `quantity: ${line.quantity?.toString?.() ?? ''}`,
        `unitPrice: ${line.unitPrice?.toString?.() ?? ''}`,
        `discountAmount: ${line.discountAmount?.toString?.() ?? '0'}`,
        line.taxRate != null ? `taxRate: ${line.taxRate?.toString?.() ?? ''}` : '',
        line.taxAmount != null ? `taxAmount: ${line.taxAmount?.toString?.() ?? ''}` : '',
        `lineTotal: ${line.lineTotal?.toString?.() ?? ''}`,
      ].filter(Boolean).join('\n'));
      if (!content) continue;
      chunks.push({
        sourceType: 'invoice_line',
        sourceField: `line_${line.lineNo}`,
        pageNumber: null,
        content,
        metadata: { invoiceId: invoice.id, lineNo: line.lineNo, invoiceNumber: invoice.invoiceNumber },
      });
    }

    const latestExtraction = (invoice.extractions || []).find((e) => e.status === 'SUCCEEDED' || e.status === 'PARTIAL') || (invoice.extractions || [])[0] || null;
    if (latestExtraction?.rawText) {
      const raw = normalizeText(latestExtraction.rawText);
      for (const piece of chunkText(raw, { maxChars: 900, overlap: 120 }).slice(0, 20)) {
        chunks.push({
          sourceType: 'extraction_text',
          sourceField: 'rawText',
          pageNumber: null,
          content: piece,
          metadata: { invoiceId: invoice.id, extractionId: latestExtraction.id, invoiceNumber: invoice.invoiceNumber },
        });
      }
    }
    // structured extractedData as evidence (small)
    if (latestExtraction?.extractedData && typeof latestExtraction.extractedData === 'object') {
      const data = latestExtraction.extractedData as any;
      const pairs: string[] = [];
      for (const k of ['supplierName','invoiceNumber','invoiceDate','dueDate','currencyCode','poReference','subtotal','taxTotal','total']) {
        const v = data?.[k];
        if (v !== null && v !== undefined && normalizeText(String(v))) pairs.push(`${k}: ${normalizeText(String(v))}`);
      }
      if (pairs.length) {
        chunks.push({
          sourceType: 'extraction_text',
          sourceField: 'extractedData',
          pageNumber: null,
          content: `Extraction structured data (validated invoice context)\n${pairs.join('\n')}`,
          metadata: { invoiceId: invoice.id, extractionId: latestExtraction.id, invoiceNumber: invoice.invoiceNumber },
        });
      }
    }

    const bounded = chunks
      .map((c) => ({ ...c, content: clip(normalizeText(c.content), MAX_CONTENT_CHARS) }))
      .filter((c) => c.content.length > 0)
      .slice(0, MAX_CHUNKS_PER_INVOICE);

    const sourceVersion = [
      invoice.updatedAt?.toISOString?.() ?? '',
      invoice.fileSha256 ?? '',
      latestExtraction?.id ?? '',
      String(invoice.lines?.length ?? 0),
    ].join('|');
    const sourceHash = sha256(JSON.stringify({
      organizationId: invoice.organizationId,
      invoiceId: invoice.id,
      sourceVersion,
      chunks: bounded.map((c) => ({ t: c.sourceType, f: c.sourceField, p: c.pageNumber, h: sha256(c.content) })),
    }));
    return { chunks: bounded, sourceVersion, sourceHash };
  }

  private async ingestEligibleInvoice(invoice: EligibleInvoice): Promise<RagIngestResult> {
    const { chunks, sourceVersion, sourceHash } = this.buildSourceChunks(invoice);
    const model = embeddingModel();

    const existing = await (this.prisma as any).invoiceRagDocument.findUnique({
      where: { organizationId_invoiceId: { organizationId: invoice.organizationId, invoiceId: invoice.id } },
      select: { id: true, sourceHash: true, embeddingModel: true, status: true },
    }).catch(() => null);

    if (existing && existing.sourceHash === sourceHash && existing.embeddingModel === model && existing.status === 'INDEXED') {
      return { invoiceId: invoice.id, status: 'SKIPPED_UNCHANGED', chunkCount: 0, embeddingModel: model };
    }

    if (chunks.length === 0) {
      await this.clearInvoiceIndex(invoice.organizationId, invoice.id);
      return { invoiceId: invoice.id, status: 'SKIPPED_INELIGIBLE', chunkCount: 0, embeddingModel: model };
    }

    // Embed before writing (avoid partial inconsistent indexed state).
    const embedded: Array<ChunkDraft & { embedding: number[]; dims: number; contentHash: string; chunkIndex: number }> = [];
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      const e = await this.embeddings.embed(c.content);
      embedded.push({ ...c, embedding: e.vector, dims: e.dims, contentHash: sha256(c.content), chunkIndex: i });
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx: any) => {
      const doc = await tx.invoiceRagDocument.upsert({
        where: { organizationId_invoiceId: { organizationId: invoice.organizationId, invoiceId: invoice.id } },
        create: {
          organizationId: invoice.organizationId,
          invoiceId: invoice.id,
          sourceHash,
          sourceVersion,
          embeddingModel: model,
          embeddingDims: embedded[0]?.dims ?? 0,
          status: 'INDEXED',
          chunkCount: embedded.length,
          lastIndexedAt: now,
        },
        update: {
          sourceHash,
          sourceVersion,
          embeddingModel: model,
          embeddingDims: embedded[0]?.dims ?? 0,
          status: 'INDEXED',
          chunkCount: embedded.length,
          lastIndexedAt: now,
        },
        select: { id: true },
      });

      await tx.invoiceRagChunk.deleteMany({ where: { organizationId: invoice.organizationId, documentId: doc.id } });
      if (embedded.length > 0) {
        await tx.invoiceRagChunk.createMany({
          data: embedded.map((c) => ({
            organizationId: invoice.organizationId,
            documentId: doc.id,
            invoiceId: invoice.id,
            chunkIndex: c.chunkIndex,
            sourceType: c.sourceType,
            sourceField: c.sourceField,
            pageNumber: c.pageNumber,
            content: c.content,
            contentHash: c.contentHash,
            embeddingModel: model,
            embeddingDims: c.dims,
            embedding: c.embedding as any,
            metadata: c.metadata as any,
          })),
        });
      }
    });

    this.logger.log(`RAG indexed invoice=${invoice.id} chunks=${embedded.length} model=${model}`);
    return { invoiceId: invoice.id, status: 'INDEXED', chunkCount: embedded.length, embeddingModel: model };
  }

  async clearInvoiceIndex(organizationId: string, invoiceId: string): Promise<void> {
    await (this.prisma as any).invoiceRagDocument.deleteMany({ where: { organizationId, invoiceId } });
    // chunks cascade by FK, but be explicit for safety
    await (this.prisma as any).invoiceRagChunk.deleteMany({ where: { organizationId, invoiceId } });
  }
}
