import { AppError } from './errors.js';

function invalid(field: string): never {
  throw new AppError('VALIDATION_FAILED', { message: `Invalid ${field}`, details: { field } });
}

export function asString(value: unknown, field: string, opts?: { min?: number; max?: number; required?: boolean }): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (opts?.required) invalid(field);
    return undefined;
  }
  if (typeof value !== 'string') invalid(field);
  const v = value.trim();
  if (opts?.required && !v) invalid(field);
  if (opts?.min !== undefined && v.length < opts.min) invalid(field);
  if (opts?.max !== undefined && v.length > opts.max) invalid(field);
  return v;
}

export function requiredString(value: unknown, field: string, max = 255): string {
  return asString(value, field, { required: true, min: 1, max })!;
}

export function optionalString(value: unknown, field: string, max = 255): string | undefined {
  return asString(value, field, { required: false, max });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function requiredUuid(value: unknown, field: string): string {
  const v = requiredString(value, field, 64);
  if (!UUID_RE.test(v)) invalid(field);
  return v;
}
export function optionalUuid(value: unknown, field: string): string | undefined {
  const v = optionalString(value, field, 64);
  if (v && !UUID_RE.test(v)) invalid(field);
  return v;
}

export function requiredDecimalString(value: unknown, field: string): string {
  if (value === null || value === undefined || value === '') invalid(field);
  const s = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^-?\d+(\.\d+)?$/.test(s)) invalid(field);
  return s;
}

export function optionalInt(value: unknown, field: string, def: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') return def;
  const n = typeof value === 'number' ? value : Number(String(value));
  if (!Number.isInteger(n) || n < min || n > max) invalid(field);
  return n;
}

export function asBoolean(value: unknown, def = false): boolean {
  if (value === undefined || value === null) return def;
  if (typeof value === 'boolean') return value;
  throw new AppError('VALIDATION_FAILED', { message: 'Invalid boolean', details: { field: 'boolean' } });
}
