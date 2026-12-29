export type RagSourceType = 'reviewed_field' | 'invoice_line' | 'extraction_text';

export type RagCitation = {
  invoiceId: string;
  invoiceNumber: string | null;
  supplierName: string | null;
  sourceType: RagSourceType;
  pageNumber: number | null;
  fieldName: string | null;
  snippet: string;
  score: number;
};

export type RagChunkCandidate = {
  id: string;
  invoiceId: string;
  sourceType: RagSourceType;
  sourceField: string | null;
  pageNumber: number | null;
  content: string;
  embedding: number[];
  metadata: Record<string, unknown>;
};

export type RagSearchResult = {
  chunks: Array<RagChunkCandidate & { score: number; citation: RagCitation }>;
  citations: RagCitation[];
  evidenceText: string;
};

export type RagIngestResult = {
  invoiceId: string;
  status: 'INDEXED' | 'SKIPPED_UNCHANGED' | 'SKIPPED_INELIGIBLE' | 'CLEARED';
  chunkCount: number;
  embeddingModel: string;
};
