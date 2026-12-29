import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import canvasPkg from '@napi-rs/canvas';
import { createWorker } from 'tesseract.js';
import { parseInvoiceText, type ParsedInvoice, type ExtractionSource } from './invoice-parser.js';
import type { AllowedInvoiceMime } from './invoice-storage.js';

const MAX_PDF_PAGES_PROCESSED = 5;
const MAX_PDF_PAGES_TEXT = 10;
const MIN_MEANINGFUL_TEXT_CHARS = 40;
const OCR_TIMEOUT_MS = 60_000;

export interface InvoiceExtractionOutcome {
  ok: boolean;
  rawText: string;
  pageCount: number | null;
  source: ExtractionSource;
  ocrEngine: string | null;
  ocrConfidence: number | null;
  warnings: string[];
  errorCode: string | null;
  parsed: ParsedInvoice | null;
}

function prepareTessdataDir(): string {
  const dir = path.join(os.tmpdir(), 'stockflow-tessdata');
  fs.mkdirSync(dir, { recursive: true });
  const require = createRequire(import.meta.url);
  for (const lang of ['fra', 'ara', 'eng'] as const) {
    const pkgPath = require.resolve(`@tesseract.js-data/${lang}/package.json`);
    const src = path.join(path.dirname(pkgPath), '4.0.0_best_int', `${lang}.traineddata.gz`);
    const dst = path.join(dir, `${lang}.traineddata.gz`);
    if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size) {
      fs.copyFileSync(src, dst);
    }
  }
  return dir;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function textLooksMeaningful(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  const letters = (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return compact.length >= MIN_MEANINGFUL_TEXT_CHARS && letters >= 20;
}

async function ocrImages(images: Array<{ buffer: Buffer; label: string }>): Promise<{
  text: string;
  confidence: number;
  engine: string;
}> {
  const tessDir = prepareTessdataDir();
  const cachePath = path.join(os.tmpdir(), 'stockflow-tesscache');
  fs.mkdirSync(cachePath, { recursive: true });
  const worker = await createWorker(['fra', 'ara', 'eng'], 1, {
    langPath: tessDir,
    cachePath,
    gzip: true,
    logger: () => {},
    errorHandler: () => {},
  });
  try {
    const texts: string[] = [];
    let weightedConfidence = 0;
    let weightSum = 0;
    for (const image of images) {
      const result = await withTimeout(
        worker.recognize(image.buffer),
        OCR_TIMEOUT_MS,
        `OCR (${image.label})`,
      );
      const text = String((result as any)?.data?.text ?? '');
      const conf = Number((result as any)?.data?.confidence ?? 0);
      texts.push(text);
      const weight = Math.max(1, text.length);
      weightedConfidence += conf * weight;
      weightSum += weight;
    }
    return {
      text: texts.join('\n'),
      confidence: weightSum > 0 ? weightedConfidence / weightSum / 100 : 0,
      engine: 'tesseract.js@7 fra+ara+eng',
    };
  } finally {
    try {
      await worker.terminate();
    } catch {
      // ignore cleanup errors
    }
  }
}

async function loadPdfjs(): Promise<any> {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return mod;
}

async function extractFromPdf(buffer: Buffer): Promise<InvoiceExtractionOutcome> {
  const warnings: string[] = [];
  let loadingTask: any = null;
  let pdf: any = null;
  try {
    const pdfjs = await loadPdfjs();
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
      useWorkerFetch: false,
      verbosity: 0,
    });
    pdf = await withTimeout(loadingTask.promise, 30_000, 'PDF parse');
    const pageCount = Number(pdf.numPages ?? 0);
    if (!Number.isFinite(pageCount) || pageCount <= 0) {
      return {
        ok: false, rawText: '', pageCount: null, source: 'PDF_TEXT', ocrEngine: null,
        ocrConfidence: null, warnings: ['PDF contains no pages'], errorCode: 'UNREADABLE_DOCUMENT', parsed: null,
      };
    }
    if (pageCount > MAX_PDF_PAGES_TEXT) {
      warnings.push(`PDF has ${pageCount} pages; text extraction bounded to first ${MAX_PDF_PAGES_TEXT} pages`);
    }
    const pagesToRead = Math.min(pageCount, MAX_PDF_PAGES_TEXT);
    const pageTexts: string[] = [];
    for (let p = 1; p <= pagesToRead; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      let pageText = '';
      for (const item of tc.items as any[]) {
        if (typeof item?.str !== 'string') continue;
        pageText += item.str;
        pageText += item.hasEOL ? '\n' : ' ';
      }
      pageTexts.push(pageText);
    }
    let rawText = pageTexts.join('\n');
    if (textLooksMeaningful(rawText)) {
      const parsed = parseInvoiceText(rawText, { source: 'PDF_TEXT' });
      return {
        ok: true,
        rawText,
        pageCount,
        source: 'PDF_TEXT',
        ocrEngine: null,
        ocrConfidence: null,
        warnings,
        errorCode: null,
        parsed,
      };
    }

    // Scanned or image-only PDF: rasterize bounded pages and OCR locally.
    warnings.push('PDF has no meaningful embedded text; falling back to local OCR');
    const canvas: any = canvasPkg;
    const globals = globalThis as any;
    globals.DOMMatrix = globals.DOMMatrix ?? canvas.DOMMatrix;
    globals.Path2D = globals.Path2D ?? canvas.Path2D;
    globals.ImageData = globals.ImageData ?? canvas.ImageData;
    const images: Array<{ buffer: Buffer; label: string }> = [];
    const pagesToRender = Math.min(pageCount, MAX_PDF_PAGES_PROCESSED);
    if (pageCount > pagesToRender) {
      warnings.push(`PDF OCR bounded to first ${pagesToRender} pages`);
    }
    for (let p = 1; p <= pagesToRender; p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 2 });
      const c = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = c.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;
      images.push({ buffer: c.toBuffer('image/png'), label: `page ${p}` });
    }
    const ocr = await ocrImages(images);
    rawText = ocr.text;
    const parsed = parseInvoiceText(rawText, { source: 'OCR_TESSERACT', ocrConfidence: ocr.confidence });
    return {
      ok: textLooksMeaningful(rawText) || rawText.trim().length > 0,
      rawText,
      pageCount,
      source: 'OCR_TESSERACT',
      ocrEngine: ocr.engine,
      ocrConfidence: Math.round(ocr.confidence * 1000) / 1000,
      warnings,
      errorCode: rawText.trim().length === 0 ? 'UNREADABLE_DOCUMENT' : null,
      parsed,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PDF extraction failed';
    return {
      ok: false,
      rawText: '',
      pageCount: null,
      source: 'PDF_TEXT',
      ocrEngine: null,
      ocrConfidence: null,
      warnings: [`PDF extraction failed: ${message.slice(0, 200)}`],
      errorCode: 'UNREADABLE_DOCUMENT',
      parsed: null,
    };
  } finally {
    try {
      if (loadingTask && typeof loadingTask.destroy === 'function') await loadingTask.destroy();
    } catch {
      // ignore cleanup errors
    }
  }
}

async function extractFromImage(buffer: Buffer, mimeType: AllowedInvoiceMime): Promise<InvoiceExtractionOutcome> {
  const warnings: string[] = [];
  try {
    const ocr = await ocrImages([{ buffer, label: mimeType }]);
    const rawText = ocr.text;
    if (!rawText.trim()) {
      return {
        ok: false, rawText: '', pageCount: 1, source: 'OCR_TESSERACT',
        ocrEngine: ocr.engine, ocrConfidence: ocr.confidence, warnings: ['OCR returned no text'],
        errorCode: 'UNREADABLE_DOCUMENT', parsed: null,
      };
    }
    const parsed = parseInvoiceText(rawText, { source: 'OCR_TESSERACT', ocrConfidence: ocr.confidence });
    return {
      ok: true,
      rawText,
      pageCount: 1,
      source: 'OCR_TESSERACT',
      ocrEngine: ocr.engine,
      ocrConfidence: Math.round(ocr.confidence * 1000) / 1000,
      warnings,
      errorCode: null,
      parsed,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OCR failed';
    return {
      ok: false,
      rawText: '',
      pageCount: 1,
      source: 'OCR_TESSERACT',
      ocrEngine: null,
      ocrConfidence: null,
      warnings: [`OCR failed: ${message.slice(0, 200)}`],
      errorCode: 'EXTRACTION_FAILED',
      parsed: null,
    };
  }
}

export async function extractInvoiceDocument(
  buffer: Buffer,
  mimeType: AllowedInvoiceMime,
): Promise<InvoiceExtractionOutcome> {
  if (mimeType === 'application/pdf') return extractFromPdf(buffer);
  return extractFromImage(buffer, mimeType);
}
