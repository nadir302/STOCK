import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_INVOICE_FILE_BYTES,
  detectInvoiceFileMime,
  readInvoiceFile,
  resolveInvoiceFilePath,
  sanitizeFilename,
  saveInvoiceFile,
  validateInvoiceFile,
} from './invoice-storage.js';
import { AppError } from '../common/errors.js';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'ascii');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

function expectAppError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
}

describe('invoice upload storage validation', () => {
  const originalDir = process.env.INVOICE_STORAGE_DIR;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockflow-invoice-storage-test-'));
    process.env.INVOICE_STORAGE_DIR = tmpDir;
  });

  afterEach(() => {
    if (originalDir === undefined) delete process.env.INVOICE_STORAGE_DIR;
    else process.env.INVOICE_STORAGE_DIR = originalDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('detects allowed types from magic bytes and rejects mismatched declarations', () => {
    expect(detectInvoiceFileMime(PDF)).toBe('application/pdf');
    expect(detectInvoiceFileMime(PNG)).toBe('image/png');
    expect(detectInvoiceFileMime(JPEG)).toBe('image/jpeg');
    expect(detectInvoiceFileMime(Buffer.from('<script>alert(1)</script>'))).toBeNull();
    expect(detectInvoiceFileMime(Buffer.alloc(0))).toBeNull();

    const ok = validateInvoiceFile({ buffer: PNG, declaredMime: 'image/png', originalName: 'facture.png' });
    expect(ok).toMatchObject({ mimeType: 'image/png', extension: 'png', originalFilename: 'facture.png' });

    expectAppError(() => validateInvoiceFile({ buffer: PNG, declaredMime: 'application/pdf', originalName: 'fake.pdf' }), 'VALIDATION_FAILED');
    try {
      validateInvoiceFile({ buffer: PNG, declaredMime: 'application/pdf', originalName: 'fake.pdf' });
    } catch (err) {
      expect((err as AppError).status).toBe(400);
    }
    expectAppError(() => validateInvoiceFile({ buffer: Buffer.from('not a pdf'), declaredMime: 'application/pdf', originalName: 'x.pdf' }), 'VALIDATION_FAILED');
    expectAppError(() => validateInvoiceFile({ buffer: undefined, declaredMime: 'application/pdf', originalName: 'x.pdf' }), 'VALIDATION_FAILED');
  });

  it('enforces the 10 MB limit', () => {
    expect(MAX_INVOICE_FILE_BYTES).toBe(10 * 1024 * 1024);
    const big = Buffer.concat([PDF, Buffer.alloc(MAX_INVOICE_FILE_BYTES)]);
    expectAppError(() => validateInvoiceFile({ buffer: big, declaredMime: 'application/pdf', originalName: 'big.pdf' }), 'VALIDATION_FAILED');
  });

  it('sanitizes filenames and blocks traversal in storage keys', () => {
    expect(sanitizeFilename('../../etc/passwd', 'pdf')).toBe('passwd.pdf');
    expect(sanitizeFilename('C:\\Windows\\evil.exe', 'png')).toBe('evil.exe.png');
    expect(sanitizeFilename('..\\..\\facture.pdf', 'pdf')).toBe('facture.pdf');
    expect(sanitizeFilename('', 'pdf')).toBe('invoice.pdf');

    const orgId = '11111111-1111-4111-8111-111111111111';
    const key = saveInvoiceFile(orgId, 'pdf', PDF);
    expect(key).toMatch(new RegExp(`^${orgId}/[0-9a-f-]{36}\\.pdf$`));
    const storedPath = resolveInvoiceFilePath(key);
    expect(storedPath.startsWith(path.resolve(tmpDir))).toBe(true);
    expect(readInvoiceFile(key).equals(PDF)).toBe(true);

    for (const bad of [
      '../secret.pdf',
      `${orgId}/../../secret.pdf`,
      `${orgId}/not-a-uuid.pdf`,
      '/etc/passwd',
      `${orgId}\\x.pdf`,
    ]) {
      expectAppError(() => resolveInvoiceFilePath(bad), 'RESOURCE_NOT_FOUND');
    }
    // Missing file maps to uniform not-found.
    const missing = `${orgId}/22222222-2222-4222-8222-222222222222.pdf`;
    expect(() => readInvoiceFile(missing)).toThrow(AppError);
  });
});
