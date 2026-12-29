/**
 * Fixed-point quantity helpers for deterministic forecasting.
 * All quantities are represented at the existing NUMERIC(18,6) scale (6 dp)
 * using BigInt strings so repeated calculations never introduce float drift.
 */
export const QUANTITY_SCALE = 6;
const SCALE_FACTOR = 10n ** BigInt(QUANTITY_SCALE);
const DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/;

export function parseDecimal6(value: string | number, field = 'quantity'): bigint {
  const raw = typeof value === 'number' ? String(value) : value.trim();
  const match = DECIMAL_RE.exec(raw);
  if (!match) {
    throw new Error(`Invalid decimal ${field}: ${raw}`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2];
  const fraction = match[3] ?? '';
  if (fraction.length > QUANTITY_SCALE) {
    throw new Error(`Decimal ${field} has more than ${QUANTITY_SCALE} decimal places`);
  }
  const scaled = BigInt(whole) * SCALE_FACTOR + BigInt(fraction.padEnd(QUANTITY_SCALE, '0'));
  return sign * scaled;
}

export function formatDecimal6(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / SCALE_FACTOR;
  const fraction = (abs % SCALE_FACTOR).toString().padStart(QUANTITY_SCALE, '0').replace(/0+$/, '');
  const base = fraction.length ? `${whole}.${fraction}` : `${whole}`;
  return negative && abs !== 0n ? `-${base}` : base;
}

/** Divide two scaled integers and round half away from zero at the 6dp scale. */
export function divideScaled6(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('Division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

/** Convert a scaled ratio (numerator/denominator) into a 6dp decimal. */
export function ratioScaled6(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('Division by zero');
  return divideScaled6(numerator * SCALE_FACTOR, denominator);
}

export function minDecimal6(values: readonly bigint[]): bigint {
  if (values.length === 0) return 0n;
  return values.reduce((min, value) => (value < min ? value : min), values[0]!);
}

export function maxDecimal6(values: readonly bigint[]): bigint {
  if (values.length === 0) return 0n;
  return values.reduce((max, value) => (value > max ? value : max), values[0]!);
}
