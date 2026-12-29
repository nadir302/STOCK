/**
 * Deterministic, local invoice parser and decimal helpers.
 * Never calls a network service and never mutates/auto-corrects values.
 */

export type ExtractionSource = 'PDF_TEXT' | 'OCR_TESSERACT' | 'PDF_TEXT+OCR_TESSERACT' | 'RULE';
export type FieldStatus = 'EXTRACTED' | 'UNCERTAIN' | 'NOT_FOUND' | 'CONFLICT';
export type ConfidenceBand = 'HIGH' | 'MEDIUM' | 'LOW';

export interface ExtractedField {
  value: string | null;
  raw: string | null;
  normalized: string | null;
  confidence: number;
  confidenceBand: ConfidenceBand;
  status: FieldStatus;
  source: ExtractionSource;
  extractor: string;
  evidence: string | null;
}

export interface ExtractedLine {
  lineNo: number;
  extractedProductReference: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  confidence: number;
  confidenceBand: ConfidenceBand;
  status: FieldStatus;
  source: ExtractionSource;
  extractor: string;
  evidence: string;
  arithmeticConsistent: boolean;
}

export interface DeterministicCheck {
  code: string;
  severity: 'INFO' | 'WARNING' | 'BLOCKER';
  message: string;
  field: string | null;
  expectedValue: string | null;
  observedValue: string | null;
  tolerance: string | null;
}

export interface ParsedInvoice {
  schemaVersion: 'invoice-extraction-v1';
  fields: {
    supplierName: ExtractedField;
    invoiceNumber: ExtractedField;
    invoiceDate: ExtractedField;
    dueDate: ExtractedField;
    currencyCode: ExtractedField;
    poReference: ExtractedField;
    subtotal: ExtractedField;
    taxTotal: ExtractedField;
    total: ExtractedField;
  };
  lines: ExtractedLine[];
  checks: DeterministicCheck[];
  arithmetic: {
    tolerance: string;
    subtotalPlusTax: string | null;
    matchesTotal: boolean | null;
    lineCount: number;
  };
}

export interface ParseOptions {
  source: ExtractionSource;
  ocrConfidence?: number;
}

const MICROS = 1_000_000n;
const MONEY_TOLERANCE_MICROS = 10_000n; // 0.01

export function toMicros(decimal: string | null | undefined): bigint | null {
  if (decimal === null || decimal === undefined) return null;
  const s = String(decimal).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  const [whole, frac = ''] = unsigned.split('.');
  if (whole.length > 14) return null;
  if (frac.length > 6) return null;
  const padded = (frac + '000000').slice(0, 6);
  const value = BigInt(whole || '0') * MICROS + BigInt(padded || '0');
  return neg ? -value : value;
}

export function formatMicros(micros: bigint, minDecimals = 2): string {
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const whole = abs / MICROS;
  const frac = (abs % MICROS).toString().padStart(6, '0');
  const trimmed = frac.replace(/0+$/, '').padEnd(Math.min(minDecimals, 6), '0');
  const result = trimmed ? `${whole}.${trimmed}` : `${whole}`;
  return neg ? `-${result}` : result;
}

export function normalizeMoneyString(raw: string): string | null {
  const micros = toMicros(raw);
  if (micros === null) return null;
  return formatMicros(micros, 2);
}

export function normalizeQuantityString(raw: string): string | null {
  const micros = toMicros(raw);
  if (micros === null) return null;
  return formatMicros(micros, 0);
}

/** Strip bidi/control formatting characters and normalize whitespace. */
export function cleanExtractedText(input: string): string {
  return input
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\u00a0|\u202f/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, '\n')
    .trim();
}

function normalizeDigits(input: string): string {
  return input
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',');
}

/**
 * Parse a localized number token (French/Arabic/English) into a normalized
 * decimal string. Returns null when the token is not a pure number.
 */
export function parseLocalizedNumber(input: string): string | null {
  let s = normalizeDigits(String(input ?? '')).trim();
  if (!s) return null;
  s = s.replace(/[€$£]/g, '').replace(/\b(?:EUR|USD|GBP|MAD|SAR|AED|TND|DZD)\b/gi, '').trim();
  if (!/^[-+]?[\d\s\u00A0\u202F'.,]+$/.test(s)) return null;
  if (!/\d/.test(s)) return null;
  const neg = s.startsWith('-');
  s = s.replace(/^[+-]/, '');
  // Remove grouping spaces/apostrophes.
  s = s.replace(/[\s\u00A0\u202F']/g, '');
  const dotCount = (s.match(/\./g) ?? []).length;
  const commaCount = (s.match(/,/g) ?? []).length;
  let decimalSep: '.' | ',' | null = null;
  if (dotCount > 0 && commaCount > 0) {
    decimalSep = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
  } else if (dotCount === 1 && commaCount === 0) {
    const after = s.split('.')[1] ?? '';
    decimalSep = after.length === 3 && s.split('.')[0]!.length <= 3 ? null : '.';
  } else if (commaCount === 1 && dotCount === 0) {
    const after = s.split(',')[1] ?? '';
    decimalSep = after.length === 3 && s.split(',')[0]!.length <= 3 ? null : ',';
  } else if (dotCount > 1 || commaCount > 1) {
    // Multiple separators of same kind are grouping separators.
    decimalSep = null;
  }
  let normalized = s;
  if (decimalSep) {
    const sep = decimalSep;
    const idx = s.lastIndexOf(sep);
    const integerPart = s.slice(0, idx).replace(/[.,]/g, '');
    const fractionalPart = s.slice(idx + 1).replace(/[.,]/g, '');
    if (!/^\d+$/.test(integerPart) || !/^\d+$/.test(fractionalPart)) return null;
    if (fractionalPart.length > 6) return null;
    normalized = `${integerPart}.${fractionalPart}`;
  } else {
    normalized = s.replace(/[.,]/g, '');
    if (!/^\d+$/.test(normalized)) return null;
  }
  normalized = normalized.replace(/^0+(?=\d)/, '');
  return neg ? `-${normalized}` : normalized;
}

const CURRENCY_CODES = [
  'EUR', 'USD', 'GBP', 'MAD', 'SAR', 'AED', 'TND', 'DZD', 'EGP', 'CHF', 'CAD',
  'QAR', 'KWD', 'BHD', 'OMR', 'JOD', 'TRY', 'JPY', 'CNY',
];
const CURRENCY_SYMBOLS: Array<{ pattern: RegExp; code: string }> = [
  { pattern: /€/, code: 'EUR' },
  { pattern: /£/, code: 'GBP' },
  { pattern: /درهم|د\.م\.?/, code: 'MAD' },
];

function stripDiacritics(s: string): string {
  // Strip Latin combining marks (accents) while preserving Arabic hamza forms
  // (which NFD would otherwise decompose into alef/ya + combining hamza).
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
}

function normalizeForLabel(s: string): string {
  return stripDiacritics(cleanExtractedText(s)).toLowerCase();
}

function confidenceBand(c: number): ConfidenceBand {
  if (c >= 0.85) return 'HIGH';
  if (c >= 0.6) return 'MEDIUM';
  return 'LOW';
}

function baseConfidence(source: ExtractionSource, ocrConfidence?: number): number {
  if (source === 'PDF_TEXT') return 0.97;
  if (source === 'PDF_TEXT+OCR_TESSERACT') return 0.94;
  const ocr = typeof ocrConfidence === 'number' && Number.isFinite(ocrConfidence)
    ? Math.max(0, Math.min(1, ocrConfidence))
    : 0.75;
  return Math.round(Math.max(0.45, Math.min(0.95, ocr)) * 100) / 100;
}

function fieldFrom(
  rawLine: string | null,
  value: string | null,
  normalized: string | null,
  source: ExtractionSource,
  confidence: number,
  opts: { conflict?: boolean; evidence?: string | null } = {},
): ExtractedField {
  const status: FieldStatus = opts.conflict
    ? 'CONFLICT'
    : value === null
      ? 'NOT_FOUND'
      : confidence < 0.6
        ? 'UNCERTAIN'
        : 'EXTRACTED';
  const c = value === null ? 0 : Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100;
  return {
    value,
    raw: rawLine,
    normalized,
    confidence: c,
    confidenceBand: confidenceBand(c),
    status,
    source,
    extractor: source === 'PDF_TEXT' ? 'PDF_TEXT_RULES' : source === 'RULE' ? 'RULE' : 'OCR_TESSERACT_RULES',
    evidence: opts.evidence !== undefined ? opts.evidence : rawLine,
  };
}

function uniqueDistinct(values: Array<string | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (v === null) continue;
    const key = stripDiacritics(v).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

interface LineWithNorm {
  raw: string;
  norm: string;
}

const MONEY_TOKEN_RE =
  /(?<![\p{L}\p{N}])[-+]?(?:\d{1,3}(?:[ \u00A0\u202F']\d{3})+(?:[.,]\d{1,6})?|\d+(?:[.,]\d{1,6})?)/gu;

function findMoneyCandidates(line: string): Array<{ raw: string; normalized: string; index: number }> {
  const out: Array<{ raw: string; normalized: string; index: number }> = [];
  for (const m of line.matchAll(MONEY_TOKEN_RE)) {
    const index = m.index ?? 0;
    const after = line.slice(index + m[0].length);
    if (/^\s*%/.test(after)) continue;
    const norm = parseLocalizedNumber(m[0]);
    if (norm === null) continue;
    out.push({ raw: m[0], normalized: norm, index });
  }
  return out;
}

function extractFieldValueFromLine(line: string): { raw: string; normalized: string } | null {
  const candidates = findMoneyCandidates(line);
  if (candidates.length === 0) return null;
  // Prefer the last token with a decimal separator, else the last numeric token.
  const withDecimal = candidates.filter((c) => /[.,]\d/.test(c.raw));
  const chosen = (withDecimal.length > 0 ? withDecimal[withDecimal.length - 1] : candidates[candidates.length - 1])!;
  return { raw: chosen.raw, normalized: chosen.normalized };
}

function parseDateValue(line: string): { raw: string; iso: string } | null {
  const cleaned = normalizeDigits(line);
  const patterns = [
    /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/,
    /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/,
  ];
  for (let p = 0; p < patterns.length; p++) {
    const m = cleaned.match(patterns[p]!);
    if (!m) continue;
    let y: number, mo: number, d: number;
    if (p === 0) {
      y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]);
    } else {
      d = Number(m[1]); mo = Number(m[2]); y = Number(m[3]);
    }
    if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) continue;
    const iso = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return { raw: m[0], iso };
  }
  return null;
}

function extractInvoiceNumber(line: string): string | null {
  const cleaned = cleanExtractedText(line);
  const patterns = [
    /\b[A-Z]{2,}[A-Z0-9._/-]*\d[A-Z0-9._/-]*\b/,
    /\b[A-Z0-9._/-]*\d[A-Z0-9._/-]*\b/,
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m && /\d/.test(m[0])) return m[0].replace(/[.,;:]+$/, '');
  }
  return null;
}

function extractPoReference(line: string): string | null {
  const cleaned = cleanExtractedText(line);
  const patterns = [
    /\b(?:PO|BC|CMD|PUR|BON)[-_ ]?[A-Z0-9][A-Z0-9/_-]*\b/,
    /\b[A-Z]{1,6}[-_][A-Z0-9][A-Z0-9/_-]*\b/,
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m && /\d/.test(m[0])) return m[0].trim();
  }
  // Fallback: last alphanumeric token with a digit after a colon.
  const colonIdx = cleaned.search(/[:：]/);
  if (colonIdx >= 0) {
    const tail = cleaned.slice(colonIdx + 1).trim().split(/\s+/);
    for (const tok of tail) {
      if (/\d/.test(tok) && /^[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(tok)) return tok;
    }
  }
  return null;
}

function extractCurrency(line: string | null, allText: string): { code: string; raw: string; confidence: number } | null {
  if (line) {
    const upper = line.toUpperCase();
    for (const code of CURRENCY_CODES) {
      const m = line.match(new RegExp(`(?:^|[^A-Z])(${code})(?:[^A-Z]|$)`));
      if (m) return { code, raw: m[1]!, confidence: 1 };
    }
    for (const sym of CURRENCY_SYMBOLS) {
      const m = line.match(sym.pattern);
      if (m) return { code: sym.code, raw: m[0], confidence: 0.82 };
    }
  }
  const upperAll = allText.toUpperCase();
  const counts = new Map<string, number>();
  for (const code of CURRENCY_CODES) {
    const matches = upperAll.match(new RegExp(`(?:^|[^A-Z])${code}(?:[^A-Z]|$)`, 'g'));
    if (matches && matches.length > 0) counts.set(code, matches.length);
  }
  if (counts.size > 0) {
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const code = sorted[0]![0];
    return { code, raw: code, confidence: counts.size === 1 ? 0.9 : 0.7 };
  }
  for (const sym of CURRENCY_SYMBOLS) {
    const m = allText.match(sym.pattern);
    if (m) return { code: sym.code, raw: m[0], confidence: 0.75 };
  }
  return null;
}

function extractSupplierName(line: string, labelMatch: RegExpMatchArray): string | null {
  const cleaned = cleanExtractedText(line);
  const colonIdx = Math.max(cleaned.indexOf(':'), cleaned.indexOf('：'));
  let value = '';
  if (colonIdx >= 0) {
    const before = cleaned.slice(0, colonIdx).trim();
    const after = cleaned.slice(colonIdx + 1).trim();
    // Arabic bidi OCR may place the value before the label or after it.
    if (after && !/^[\u0600-\u06FF\s]+$/.test(after)) value = after;
    else if (after && /[\u0600-\u06FF]/.test(after) && after.length > 1) value = after;
    else if (before) value = before;
    if (!value) value = after;
  } else {
    const idx = cleaned.toLowerCase().indexOf(labelMatch[0].toLowerCase());
    value = idx >= 0 ? cleaned.slice(idx + labelMatch[0].length) : cleaned;
  }
  value = value.replace(/^[\s:：\-–—]+|[\s:：\-–—]+$/g, '').trim();
  if (!value || value.length < 2) return null;
  return value.slice(0, 300);
}

function splitLines(rawText: string): LineWithNorm[] {
  return cleanExtractedText(rawText)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((raw) => ({ raw, norm: normalizeForLabel(raw) }));
}

function parseLineItem(raw: string, lineNo: number, source: ExtractionSource, baseConf: number): ExtractedLine | null {
  const cleaned = cleanExtractedText(raw);
  // Pipe/table format support.
  if (cleaned.includes('|')) {
    const parts = cleaned.split('|').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 5) {
      const ref = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,30}$/.test(parts[0]!) ? parts[0]! : null;
      const qty = parseLocalizedNumber(parts[2]!);
      const unit = parseLocalizedNumber(parts[3]!);
      const total = parseLocalizedNumber(parts[4]!);
      if (qty && unit && total) {
        const consistent = lineArithmeticConsistent(qty, unit, total);
        return buildLine(lineNo, ref, parts[1]!, qty, unit, total, source, baseConf, cleaned, consistent);
      }
    }
  }
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length < 4) return null;
  // Reference token may appear first (LTR) or last (RTL bidi-reordered lines).
  const refIdx = tokens.findIndex((t) => REF_TOKEN_RE.test(t));
  const ref = refIdx >= 0 ? tokens[refIdx]! : null;
  const numeric: Array<{ idx: number; value: string; raw: string }> = [];
  for (let i = 0; i < tokens.length; i++) {
    if (i === refIdx) continue;
    const tok = tokens[i]!;
    if (/^[-+]?[\d.,' \u00A0\u202F]+$/.test(tok) && /\d/.test(tok)) {
      const parsed = parseLocalizedNumber(tok);
      if (parsed !== null) numeric.push({ idx: i, value: parsed, raw: tok });
    }
  }
  if (numeric.length < 3) return null;
  const hasArabic = /[\u0600-\u06FF]/.test(cleaned);
  const ltrNums = numeric.slice(-3);
  const rtlNums = numeric.slice(0, 3);
  const ltr = interpret(ltrNums, false);
  const rtl = interpret(rtlNums, true);
  let chosen = ltr;
  let usingRtl = false;
  const firstContentIdx = refIdx === 0 ? 1 : 0;
  if (hasArabic) {
    if (rtl.consistent && !ltr.consistent) { chosen = rtl; usingRtl = true; }
    else if (rtl.consistent && ltr.consistent) { chosen = rtl; usingRtl = true; }
    else if (!ltr.consistent && !rtl.consistent && rtlNums[0]!.idx === firstContentIdx) { chosen = rtl; usingRtl = true; }
  } else if (!ltr.consistent && rtl.consistent && rtlNums[0]!.idx === firstContentIdx) {
    chosen = rtl;
    usingRtl = true;
  }
  const [qtyNum, unitNum, totalNum] = chosen.values;
  if (!qtyNum || !unitNum || !totalNum) return null;
  const numericIndices = new Set(numeric.map((n) => n.idx));
  const descTokens = tokens.filter((_, i) => i !== refIdx && !numericIndices.has(i));
  // If there are extra non-numeric columns (e.g. a tax percentage), strip stray numeric symbols.
  const description = descTokens.join(' ').replace(/^[\d.,%\s]+/, '').trim().slice(0, 500);
  return buildLine(
    lineNo,
    ref,
    description,
    qtyNum,
    unitNum,
    totalNum,
    source,
    baseConf,
    cleaned,
    chosen.consistent,
  );
}

function interpret(nums: Array<{ idx: number; value: string; raw: string }>, rtl: boolean) {
  if (nums.length < 3) return { consistent: false, values: [null, null, null] as Array<string | null> };
  const values = rtl
    ? [nums[2]!.value, nums[1]!.value, nums[0]!.value] // qty, unit, total
    : [nums[0]!.value, nums[1]!.value, nums[2]!.value];
  const consistent = lineArithmeticConsistent(values[0]!, values[1]!, values[2]!);
  return { consistent, values };
}

function lineArithmeticConsistent(qty: string, unit: string, total: string): boolean {
  const q = toMicros(qty);
  const u = toMicros(unit);
  const t = toMicros(total);
  if (q === null || u === null || t === null) return false;
  if (q <= 0n) return false;
  // qty * unit may have up to 6 fractional digits. Scale to keep integer math.
  const productMicros = (q * u) / MICROS; // q,u are micros; product/micros = micros
  const diff = productMicros > t ? productMicros - t : t - productMicros;
  return diff <= MONEY_TOLERANCE_MICROS;
}

function buildLine(
  lineNo: number,
  ref: string | null,
  description: string,
  qtyRaw: string,
  unitRaw: string,
  totalRaw: string,
  source: ExtractionSource,
  baseConf: number,
  evidence: string,
  consistent: boolean,
): ExtractedLine {
  const qty = normalizeQuantityString(qtyRaw);
  const unit = normalizeMoneyString(unitRaw);
  const total = normalizeMoneyString(totalRaw);
  const q = toMicros(qty);
  const u = toMicros(unit);
  const t = toMicros(total);
  const invalid = q === null || u === null || t === null || q <= 0n || u < 0n || t < 0n;
  const confidence = invalid ? 0.3 : consistent ? Math.round(baseConf * 100) / 100 : Math.round(Math.min(0.55, baseConf) * 100) / 100;
  return {
    lineNo,
    extractedProductReference: ref,
    description: description || '',
    quantity: qty ?? '0',
    unitPrice: unit ?? '0',
    lineTotal: total ?? '0',
    confidence,
    confidenceBand: confidenceBand(confidence),
    status: invalid ? 'UNCERTAIN' : consistent ? 'EXTRACTED' : 'UNCERTAIN',
    source,
    extractor: source === 'PDF_TEXT' ? 'PDF_TEXT_TABLE_RULES' : 'OCR_TESSERACT_TABLE_RULES',
    evidence,
    arithmeticConsistent: consistent,
  };
}

const REF_TOKEN_RE = /^(?=.*[A-Za-z])[A-Z0-9][A-Z0-9._/-]*\d[A-Z0-9._/-]*$/i;

function looksLikeLineItem(raw: string, _norm: string): boolean {
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length < 4) return false;
  if (!tokens.some((t) => REF_TOKEN_RE.test(t))) return false;
  let numericCount = 0;
  for (const t of tokens) {
    if (/^[-+]?[\d.,' \u00A0\u202F]+$/.test(t) && parseLocalizedNumber(t) !== null) numericCount += 1;
  }
  return numericCount >= 3;
}

export function parseInvoiceText(rawText: string, options: ParseOptions): ParsedInvoice {
  const source = options.source;
  const baseConf = baseConfidence(source, options.ocrConfidence);
  const normalizedRawText = normalizeDigits(rawText);
  const lines = splitLines(normalizedRawText);
  const cleanedText = cleanExtractedText(normalizedRawText);

  const findLines = (re: RegExp): LineWithNorm[] => lines.filter((l) => re.test(l.norm));

  const supplierLabelRe = /\b(?:fournisseur|vendeur|emetteur|supplier|vendor|from)\b|(?:المورد|البائع|المزود)/;
  const supplierLines = findLines(supplierLabelRe);
  const supplierCandidates = supplierLines
    .map((l) => ({ line: l, value: extractSupplierName(l.raw, l.raw.match(supplierLabelRe) ?? [l.raw] as any) }))
    .filter((c) => c.value);
  const supplierDistinct = uniqueDistinct(supplierCandidates.map((c) => c.value));
  const supplierConflict = supplierDistinct.length > 1;
  const supplierValue = supplierConflict ? null : supplierDistinct[0] ?? null;
  const supplierField = fieldFrom(
    supplierCandidates[0]?.line.raw ?? null,
    supplierValue,
    supplierValue,
    source,
    supplierValue ? baseConf : 0,
    { conflict: supplierConflict },
  );

  const numberLabelRe =
    /(?:n\s*[°ºo]\s*de\s*facture|numero\s*(?:de\s*)?facture|n[°ºo]\s*facture|facture\s*(?:n\s*[°ºo]|no|#)?|invoice\s*(?:no|number|#)?|رقم\s*الفاتورة|فاتورة\s*رقم|الفاتورة\s*رقم|رقم\s*فاتورة)/;
  const numberCandidates = findLines(numberLabelRe)
    .filter((l) => !/(?:date\s*(?:de\s*)?facture|invoice\s*date|تاريخ\s*الفاتورة)/.test(l.norm))
    .map((l) => ({ line: l, value: extractInvoiceNumber(l.raw) }))
    .filter((c) => c.value);
  const numberDistinct = uniqueDistinct(numberCandidates.map((c) => c.value!.toUpperCase()));
  const numberConflict = numberDistinct.length > 1;
  const numberValue = numberConflict
    ? null
    : numberCandidates[0]?.value?.toUpperCase() ?? null;
  const numberField = fieldFrom(
    numberCandidates[0]?.line.raw ?? null,
    numberValue,
    numberValue,
    source,
    numberValue ? baseConf : 0,
    { conflict: numberConflict },
  );

  const dueLabelRe = /(?:date\s*(?:d\s*)?echeance|echeance|due\s*date|تاريخ\s*الاستحقاق|الاستحقاق)/;
  const dateLabelRe = /(?:date\s*(?:de\s*)?facture|date\s*facture|invoice\s*date|(?:^|\s)date(?:\s|:|$)|تاريخ\s*الفاتورة|التاريخ)/;
  const dueLines = findLines(dueLabelRe);
  const dueCandidates = dueLines.map((l) => ({ line: l, date: parseDateValue(l.raw) })).filter((c) => c.date);
  const dueDistinct = uniqueDistinct(dueCandidates.map((c) => c.date!.iso));
  const dueConflict = dueDistinct.length > 1;
  const dueValue = dueConflict ? null : dueDistinct[0] ?? null;
  const dueField = fieldFrom(
    dueCandidates[0]?.line.raw ?? null,
    dueValue,
    dueValue,
    source,
    dueValue ? baseConf : 0,
    { conflict: dueConflict },
  );

  const dateCandidates = findLines(dateLabelRe)
    .filter((l) => !dueLabelRe.test(l.norm))
    .map((l) => ({ line: l, date: parseDateValue(l.raw) }))
    .filter((c) => c.date);
  const dateDistinct = uniqueDistinct(dateCandidates.map((c) => c.date!.iso));
  const dateConflict = dateDistinct.length > 1;
  const dateValue = dateConflict ? null : dateDistinct[0] ?? null;
  const dateField = fieldFrom(
    dateCandidates[0]?.line.raw ?? null,
    dateValue,
    dateValue,
    source,
    dateValue ? baseConf : 0,
    { conflict: dateConflict },
  );

  const poLabelRe = /(?:bon\s*de\s*commande|b\.?\s*de\s*commande|commande\s*(?:n\s*[°ºo]|no|#)?|purchase\s*order|po\s*(?:number|no|#)?|(?:^|\s)po(?:\s|:|$)|أمر\s*الشراء|رقم\s*أمر\s*الشراء|طلب\s*الشراء|رقم\s*طلب\s*الشراء)/;
  const poCandidates = findLines(poLabelRe)
    .map((l) => ({ line: l, value: extractPoReference(l.raw) }))
    .filter((c) => c.value);
  const poDistinct = uniqueDistinct(poCandidates.map((c) => c.value!.toUpperCase()));
  const poConflict = poDistinct.length > 1;
  const poValue = poConflict ? null : poCandidates[0]?.value ?? null;
  const poField = fieldFrom(
    poCandidates[0]?.line.raw ?? null,
    poValue,
    poValue,
    source,
    poValue ? baseConf : 0,
    { conflict: poConflict },
  );

  const subtotalRe = /(?:total\s*ht|sous[-\s]?total|subtotal|net\s*ht|montant\s*ht|المجموع\s*الفرعي|المبلغ\s*قبل\s*الضريبة|الإجمالي\s*قبل\s*الضريبة)/;
  const taxRe = /(?:\btva\b|montant\s*tva|taxe|\btax\b|\bvat\b|الضريبة|ضريبة\s*القيمة\s*المضافة|ضريبة)/;
  const totalRe = /(?:total\s*ttc|montant\s*ttc|total\s*[aà]\s*payer|net\s*[aà]\s*payer|total\s*facture|grand\s*total|(?:^|\s)total(?:\s|:|$)|الإجمالي(?:\s*العام)?|المجموع(?:\s*العام)?|المبلغ\s*الإجمالي)/;
  const totalExcludeRe = /(?:total\s*ht|sous[-\s]?total|subtotal|net\s*ht|montant\s*ht|\btva\b|montant\s*tva|taxe|\btax\b|\bvat\b|الضريبة|المجموع\s*الفرعي)/;

  const subtotalLines = findLines(subtotalRe);
  const taxLines = findLines(taxRe);
  const totalLines = findLines(totalRe).filter((l) => !totalExcludeRe.test(l.norm));

  const parseAmountField = (matched: LineWithNorm[], requiredNorm?: RegExp) => {
    const candidates = matched
      .map((l) => ({ line: l, amount: extractFieldValueFromLine(l.raw) }))
      .filter((c) => c.amount)
      .filter((c) => !requiredNorm || requiredNorm.test(c.line.norm));
    const distinct = uniqueDistinct(candidates.map((c) => c.amount!.normalized));
    const conflict = distinct.length > 1;
    if (conflict) {
      return { field: fieldFrom(candidates[0]?.line.raw ?? null, null, null, source, 0.3, { conflict: true }), line: candidates[0]?.line.raw ?? null };
    }
    const chosen = candidates[0];
    const normalized = chosen ? normalizeMoneyString(chosen.amount!.normalized) : null;
    const negative = normalized !== null && normalized.startsWith('-');
    const value = normalized !== null && !negative ? normalized : null;
    const field = fieldFrom(
      chosen?.line.raw ?? null,
      value,
      value,
      source,
      value ? baseConf : 0,
      { conflict: conflict || negative, evidence: chosen?.line.raw ?? null },
    );
    return { field, line: chosen?.line.raw ?? null };
  };

  const subtotal = parseAmountField(subtotalLines);
  const tax = parseAmountField(taxLines);
  const total = parseAmountField(totalLines);

  const currencyOnTotal = total.line ? extractCurrency(total.line, cleanedText) : null;
  const currencyOnSubtotal = subtotal.line ? extractCurrency(subtotal.line, cleanedText) : null;
  const currencyGlobal = extractCurrency(null, cleanedText);
  const currencyChosen = currencyOnTotal ?? currencyOnSubtotal ?? currencyGlobal;
  const currencyField = fieldFrom(
    total.line ?? subtotal.line ?? null,
    currencyChosen?.code ?? null,
    currencyChosen?.code ?? null,
    source,
    currencyChosen ? baseConf * currencyChosen.confidence : 0,
    { evidence: currencyChosen?.raw ?? null },
  );

  const parsedLines: ExtractedLine[] = [];
  let lineNo = 0;
  for (const l of lines) {
    if (!looksLikeLineItem(l.raw, l.norm)) continue;
    lineNo += 1;
    const item = parseLineItem(l.raw, lineNo, source, baseConf);
    if (item) parsedLines.push(item);
  }

  const checks: DeterministicCheck[] = [];
  const requiredFields: Array<[string, ExtractedField]> = [
    ['supplierName', supplierField],
    ['invoiceNumber', numberField],
    ['invoiceDate', dateField],
    ['currencyCode', currencyField],
    ['total', total.field],
  ];
  for (const [name, field] of requiredFields) {
    if (field.value === null) {
      checks.push({
        code: field.status === 'CONFLICT' ? 'CONFLICTING_FIELD' : 'MISSING_FIELD',
        severity: 'BLOCKER',
        message: field.status === 'CONFLICT'
          ? `Conflicting values extracted for required field ${name}`
          : `Required field ${name} was not found in the invoice`,
        field: name,
        expectedValue: null,
        observedValue: field.raw,
        tolerance: null,
      });
    } else if (field.confidence < 0.6) {
      checks.push({
        code: 'LOW_CONFIDENCE',
        severity: 'WARNING',
        message: `Field ${name} has low extraction confidence (${field.confidence})`,
        field: name,
        expectedValue: null,
        observedValue: field.value,
        tolerance: null,
      });
    }
  }
  if (parsedLines.length === 0) {
    checks.push({
      code: 'NO_LINES',
      severity: 'WARNING',
      message: 'No invoice line items could be extracted deterministically; review and enter lines manually',
      field: 'lines',
      expectedValue: null,
      observedValue: null,
      tolerance: null,
    });
  }
  for (const line of parsedLines) {
    if (!line.arithmeticConsistent) {
      checks.push({
        code: 'INVALID_TOTALS',
        severity: 'WARNING',
        message: `Line ${line.lineNo} arithmetic mismatch: quantity × unit price does not equal line total`,
        field: `lines[${line.lineNo}]`,
        expectedValue: formatMicros((toMicros(line.quantity)! * toMicros(line.unitPrice)!) / MICROS, 2),
        observedValue: line.lineTotal,
        tolerance: '0.01',
      });
    }
  }

  const subtotalMicros = toMicros(subtotal.field.value);
  const taxMicros = toMicros(tax.field.value);
  const totalMicros = toMicros(total.field.value);
  let subtotalPlusTax: string | null = null;
  let matchesTotal: boolean | null = null;
  if (subtotalMicros !== null && taxMicros !== null && totalMicros !== null) {
    const sum = subtotalMicros + taxMicros;
    subtotalPlusTax = formatMicros(sum, 2);
    const totalDiff = sum > totalMicros ? sum - totalMicros : totalMicros - sum;
    matchesTotal = !(totalDiff > MONEY_TOLERANCE_MICROS);
    if (!matchesTotal) {
      checks.push({
        code: 'INVALID_TOTALS',
        severity: 'BLOCKER',
        message: 'Invoice arithmetic mismatch: subtotal plus tax does not equal total',
        field: 'total',
        expectedValue: subtotalPlusTax,
        observedValue: formatMicros(totalMicros, 2),
        tolerance: '0.01',
      });
    }
  }
  if (parsedLines.length > 0) {
    const linesWithTax = parsedLines.filter((l) => l.arithmeticConsistent);
    const lineTotalsSum = linesWithTax.reduce((acc, l) => acc + (toMicros(l.lineTotal) ?? 0n), 0n);
    const parsedSubtotal = subtotal.field.value;
    if (linesWithTax.length === parsedLines.length && parsedSubtotal !== null) {
      const subtotalMicrosNow = toMicros(parsedSubtotal)!;
      const subtotalDiff = lineTotalsSum > subtotalMicrosNow ? lineTotalsSum - subtotalMicrosNow : subtotalMicrosNow - lineTotalsSum;
      if (lineTotalsSum > 0n && subtotalDiff > MONEY_TOLERANCE_MICROS) {
        checks.push({
          code: 'INVALID_TOTALS',
          severity: 'WARNING',
          message: 'Sum of extracted line totals does not equal invoice subtotal',
          field: 'subtotal',
          expectedValue: formatMicros(lineTotalsSum, 2),
          observedValue: parsedSubtotal,
          tolerance: '0.01',
        });
      }
    }
  }

  return {
    schemaVersion: 'invoice-extraction-v1',
    fields: {
      supplierName: supplierField,
      invoiceNumber: numberField,
      invoiceDate: dateField,
      dueDate: dueField,
      currencyCode: currencyField,
      poReference: poField,
      subtotal: subtotal.field,
      taxTotal: tax.field,
      total: total.field,
    },
    lines: parsedLines,
    checks,
    arithmetic: {
      tolerance: '0.01',
      subtotalPlusTax,
      matchesTotal,
      lineCount: parsedLines.length,
    },
  };
}

/** Normalize a supplier/invoice number key consistently for duplicate detection. */
export function normalizeInvoiceNumberKey(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = stripDiacritics(cleanExtractedText(input))
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return s || null;
}

export function normalizeSupplierNameKey(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = stripDiacritics(cleanExtractedText(input))
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || null;
}
