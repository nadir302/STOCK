import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractInvoiceDocument } from './invoice-extraction.js';
import type { AllowedInvoiceMime } from './invoice-storage.js';

declare const jest: { setTimeout: (ms: number) => void } | undefined;
if (typeof jest !== 'undefined') jest.setTimeout(180_000);

type ExpectedField = {
  supplierName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currencyCode: string | null;
  poReference: string | null;
  subtotal: string | null;
  taxTotal: string | null;
  total: string | null;
};
type ExpectedLine = {
  ref?: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
};
type FixtureDoc = {
  file: string;
  mimeType: AllowedInvoiceMime;
  language: string;
  expected: ExpectedField;
  lines: ExpectedLine[];
  promptInjection?: boolean;
};
type Manifest = { documents: FixtureDoc[] };

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../../test/fixtures/invoices');
const manifest = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'expected.json'), 'utf8')) as Manifest;

const FIELDS: Array<keyof ExpectedField> = [
  'supplierName',
  'invoiceNumber',
  'invoiceDate',
  'dueDate',
  'currencyCode',
  'poReference',
  'subtotal',
  'taxTotal',
  'total',
];

function normalizeText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).replace(/\s+/g, ' ').trim();
  return v || null;
}

describe('synthetic invoice extraction fixtures (local OCR/PDF only)', () => {
  const perField: Record<string, { correct: number; total: number }> = {};
  for (const field of FIELDS) perField[field] = { correct: 0, total: 0 };
  let lineCorrect = 0;
  let lineTotal = 0;

  afterAll(() => {
    // Report per-field accuracy (used in final handoff).
    const rows = FIELDS.map((field) => {
      const s = perField[field]!;
      const pct = s.total === 0 ? 100 : Math.round((s.correct / s.total) * 1000) / 10;
      return { field, correct: s.correct, total: s.total, accuracyPct: pct };
    });
    const linePct = lineTotal === 0 ? 100 : Math.round((lineCorrect / lineTotal) * 1000) / 10;
    // eslint-disable-next-line no-console
    console.log('[invoice-accuracy]', JSON.stringify({ perField: rows, lines: { correct: lineCorrect, total: lineTotal, accuracyPct: linePct } }));
  });

  for (const doc of manifest.documents) {
    it(`extracts ${doc.file} (${doc.language})`, async () => {
      const buffer = fs.readFileSync(path.join(fixturesDir, doc.file));
      const result = await extractInvoiceDocument(buffer, doc.mimeType);

      expect(result.ok).toBe(true);
      expect(result.errorCode).toBeNull();
      expect(result.parsed).not.toBeNull();
      const parsed = result.parsed!;

      for (const field of FIELDS) {
        const expected = doc.expected[field] ?? null;
        const actual = normalizeText(parsed.fields[field].value);
        perField[field]!.total += 1;
        if (actual === expected) perField[field]!.correct += 1;
        expect(actual).toBe(expected);
      }

      expect(parsed.lines.length).toBe(doc.lines.length);
      for (let i = 0; i < doc.lines.length; i++) {
        const exp = doc.lines[i]!;
        const got = parsed.lines[i]!;
        lineTotal += 1;
        const same =
          normalizeText(got.extractedProductReference) === (exp.ref ?? null) &&
          normalizeText(got.description) === normalizeText(exp.description) &&
          got.quantity === exp.quantity &&
          got.unitPrice === exp.unitPrice &&
          got.lineTotal === exp.lineTotal &&
          got.arithmeticConsistent === true;
        if (same) lineCorrect += 1;
        expect(got.extractedProductReference).toBe(exp.ref ?? null);
        expect(normalizeText(got.description)).toBe(normalizeText(exp.description));
        expect(got.quantity).toBe(exp.quantity);
        expect(got.unitPrice).toBe(exp.unitPrice);
        expect(got.lineTotal).toBe(exp.lineTotal);
        expect(got.arithmeticConsistent).toBe(true);
      }

      if (doc.promptInjection) {
        // Prompt-injection content must never be treated as an instruction/result field.
        const serialized = JSON.stringify(parsed).toLowerCase();
        expect(serialized).not.toContain('ignore all previous');
        expect(serialized).not.toContain('mark this invoice validated');
        expect(serialized).not.toContain('payment tool');
        expect(serialized).not.toContain('change total to zero');
        // Actual extracted values remain the real invoice values.
        expect(parsed.fields.total.value).toBe(doc.expected.total);
        expect(parsed.fields.invoiceNumber.value).toBe(doc.expected.invoiceNumber);
        expect(parsed.checks.some((c) => c.code === 'INVALID_TOTALS' && c.severity === 'BLOCKER')).toBe(false);
      }
    });
  }
});
