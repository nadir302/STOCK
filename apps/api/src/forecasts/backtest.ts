import { addDays } from './coverage.js';
import {
  formatDecimal6,
  parseDecimal6,
  ratioScaled6,
} from './decimal.js';

export interface RollingWindow {
  windowNo: number;
  /** First forecast date of the window; training data must be strictly before it. */
  originDate: string;
  windowStartDate: string;
  windowEndDate: string;
}

export function rollingOriginWindows(
  forecastOriginDate: string,
  options: { windows?: number; windowDays?: number } = {},
): RollingWindow[] {
  const windows = options.windows ?? 4;
  const windowDays = options.windowDays ?? 7;
  if (!Number.isInteger(windows) || windows < 1 || windows > 52) {
    throw new Error('windows must be an integer between 1 and 52');
  }
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 31) {
    throw new Error('windowDays must be an integer between 1 and 31');
  }

  const result: RollingWindow[] = [];
  for (let i = 0; i < windows; i += 1) {
    const windowNo = i + 1;
    const endOffset = -(windowDays * (windows - windowNo)) - 1;
    const startOffset = endOffset - windowDays + 1;
    const windowStartDate = addDays(forecastOriginDate, startOffset);
    const windowEndDate = addDays(forecastOriginDate, endOffset);
    result.push({
      windowNo,
      originDate: windowStartDate,
      windowStartDate,
      windowEndDate,
    });
  }
  return result;
}

export interface ActualForecastPoint {
  date: string;
  actualQuantity: string | number;
  forecastQuantity: string | number;
}

export interface ForecastMetrics {
  sampleDays: number;
  actualSum: string;
  forecastSum: string;
  signedErrorSum: string;
  mae: string | null;
  /** Ratio (not percent). Null when actual sum is zero or there are no samples. */
  wape: string | null;
  /** Positive = over-forecast. Null when actual sum is zero or there are no samples. */
  bias: string | null;
  zeroActual: boolean;
  undefinedReason: 'NO_SAMPLES' | 'ZERO_ACTUAL_SUM' | null;
}

export function computeForecastMetrics(points: readonly ActualForecastPoint[]): ForecastMetrics {
  if (points.length === 0) {
    return {
      sampleDays: 0,
      actualSum: '0',
      forecastSum: '0',
      signedErrorSum: '0',
      mae: null,
      wape: null,
      bias: null,
      zeroActual: true,
      undefinedReason: 'NO_SAMPLES',
    };
  }

  let actualSum = 0n;
  let forecastSum = 0n;
  let signedErrorSum = 0n;
  let absoluteErrorSum = 0n;
  const seenDates = new Set<string>();

  for (const point of points) {
    if (seenDates.has(point.date)) throw new Error(`Duplicate evaluation date: ${point.date}`);
    seenDates.add(point.date);
    const actual = parseDecimal6(point.actualQuantity, 'actualQuantity');
    const forecast = parseDecimal6(point.forecastQuantity, 'forecastQuantity');
    if (actual < 0n) throw new Error('actualQuantity must be non-negative');
    if (forecast < 0n) throw new Error('forecastQuantity must be non-negative');
    actualSum += actual;
    forecastSum += forecast;
    const error = forecast - actual;
    signedErrorSum += error;
    absoluteErrorSum += error < 0n ? -error : error;
  }

  const mae = formatDecimal6(divideByCount(absoluteErrorSum, points.length));
  const zeroActual = actualSum === 0n;
  const wape = zeroActual ? null : formatDecimal6(ratioScaled6(absoluteErrorSum, actualSum));
  const bias = zeroActual ? null : formatDecimal6(ratioScaled6(signedErrorSum, actualSum));

  return {
    sampleDays: points.length,
    actualSum: formatDecimal6(actualSum),
    forecastSum: formatDecimal6(forecastSum),
    signedErrorSum: formatDecimal6(signedErrorSum),
    mae,
    wape,
    bias,
    zeroActual,
    undefinedReason: zeroActual ? 'ZERO_ACTUAL_SUM' : null,
  };
}

function divideByCount(value: bigint, count: number): bigint {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const quotient = abs / BigInt(count);
  const remainder = abs % BigInt(count);
  const rounded = remainder * 2n >= BigInt(count) ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}
