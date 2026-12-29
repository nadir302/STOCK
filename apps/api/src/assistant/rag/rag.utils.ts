import { createHash } from 'node:crypto';

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function normalizeText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\f\v]+/g, ' ')
    .replace(/\u0000/g, '')
    .replace(/ +/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
}

export type ChunkDraft = {
  sourceType: 'reviewed_field' | 'invoice_line' | 'extraction_text';
  sourceField: string | null;
  pageNumber: number | null;
  content: string;
  metadata: Record<string, unknown>;
};

export function chunkText(text: string, opts: { maxChars: number; overlap: number }): string[] {
  const clean = normalizeText(text);
  if (!clean) return [];
  if (clean.length <= opts.maxChars) return [clean];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    const end = Math.min(clean.length, start + opts.maxChars);
    let slice = clean.slice(start, end);
    if (end < clean.length) {
      const lastBreak = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '), slice.lastIndexOf(' '));
      if (lastBreak > Math.floor(opts.maxChars * 0.6)) slice = slice.slice(0, lastBreak + 1);
    }
    const normalized = normalizeText(slice);
    if (normalized) chunks.push(normalized);
    if (end >= clean.length) break;
    start = Math.max(0, start + Math.max(1, slice.length - opts.overlap));
  }
  return chunks;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return -1;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return -1;
  const score = dot / (Math.sqrt(na) * Math.sqrt(nb));
  return Number.isFinite(score) ? score : -1;
}

export function safeSnippet(text: string, max = 240): string {
  return clip(normalizeText(text).replace(/\s+/g, ' '), max);
}
