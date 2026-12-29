import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '../common/errors.js';

export const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_INVOICE_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
] as const;
export type AllowedInvoiceMime = (typeof ALLOWED_INVOICE_MIME_TYPES)[number];

const MIME_EXT: Record<AllowedInvoiceMime, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

/**
 * Resolve the local, non-public invoice storage root. Overridable for tests
 * via INVOICE_STORAGE_DIR. Never placed under any static/public directory.
 */
export function invoiceStorageRoot(): string {
  const configured = process.env.INVOICE_STORAGE_DIR?.trim();
  if (configured) return path.resolve(configured);
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/invoices or dist/invoices -> apps/api
  return path.resolve(here, '..', '..', 'storage', 'invoices');
}

export function detectInvoiceFileMime(buffer: Buffer): AllowedInvoiceMime | null {
  if (!buffer || buffer.length < 4) return null;
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

export function validateInvoiceFile(params: {
  buffer: Buffer | undefined;
  declaredMime: string | undefined;
  originalName: string | undefined;
}): { buffer: Buffer; mimeType: AllowedInvoiceMime; originalFilename: string; extension: string } {
  const { buffer, declaredMime, originalName } = params;
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'A non-empty invoice file is required in the "file" field',
      details: { field: 'file' },
    });
  }
  if (buffer.length > MAX_INVOICE_FILE_BYTES) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'Invoice file exceeds the 10 MB limit',
      details: { field: 'file', maxBytes: MAX_INVOICE_FILE_BYTES },
    });
  }
  const detected = detectInvoiceFileMime(buffer);
  if (!detected) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'Unsupported or invalid invoice file type. Only PDF, PNG and JPEG files are accepted.',
      details: { field: 'file' },
    });
  }
  const declared = (declaredMime ?? '').split(';')[0]!.trim().toLowerCase();
  const acceptableDeclared = new Set(['', 'application/octet-stream', detected]);
  if (declared === 'image/jpg') acceptableDeclared.add('image/jpeg');
  if (!acceptableDeclared.has(declared)) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'File content does not match the declared content type',
      details: { field: 'file' },
    });
  }
  return {
    buffer,
    mimeType: detected,
    originalFilename: sanitizeFilename(originalName, MIME_EXT[detected]),
    extension: MIME_EXT[detected],
  };
}

export function sanitizeFilename(raw: string | undefined, fallbackExt: string): string {
  const base = path.basename((raw ?? '').replace(/\\/g, '/'));
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .slice(0, 180);
  const safe = cleaned.replace(/^\.+/, '');
  if (!safe) return `invoice.${fallbackExt}`;
  const ext = path.extname(safe).toLowerCase();
  if (['.pdf', '.png', '.jpg', '.jpeg'].includes(ext)) return safe;
  return `${safe}.${fallbackExt}`;
}

export function saveInvoiceFile(organizationId: string, extension: string, buffer: Buffer): string {
  const root = invoiceStorageRoot();
  const key = `${organizationId}/${randomUUID()}.${extension}`;
  const destination = path.join(root, organizationId, `${path.basename(key, `.${extension}`)}.${extension}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, buffer, { mode: 0o600 });
  return key;
}

export function resolveInvoiceFilePath(storageKey: string): string {
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(pdf|png|jpg)$/i.test(storageKey)) {
    throw new AppError('RESOURCE_NOT_FOUND');
  }
  const root = path.resolve(invoiceStorageRoot());
  const resolved = path.resolve(root, storageKey);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new AppError('RESOURCE_NOT_FOUND');
  }
  return resolved;
}

export function readInvoiceFile(storageKey: string): Buffer {
  const filePath = resolveInvoiceFilePath(storageKey);
  try {
    return fs.readFileSync(filePath);
  } catch {
    throw new AppError('RESOURCE_NOT_FOUND');
  }
}
