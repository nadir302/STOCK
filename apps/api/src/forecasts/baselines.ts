import {
  addDays,
  parseDateOnly,
} from './coverage.js';
import {
  divideScaled6,
  formatDecimal6,
  parseDecimal6,
} from './decimal.js';

export const BASELINE_METHOD_VERSION = 'DETERMINISTIC_BASELINE_V1';

export interface BaselinePoint {
  /** YYYY-MM-DD date-only bucket. */
  date: string;
  quantity: string | number;
}

export interface BaselineInput {
  points: readonly BaselinePoint[];
  /**
   * First forecast date and exclusive training cutoff. Only points with
   * date < originDate may influence the forecast; points on/after originDate
   * are ignored so future data cannot leak into predictions.
   */
  originDate: string;
  horizonDays?: number;
}

export interface BaselineForecastPoint {
  date: string;
  horizonDay: number;
  quantity: string;
}

export interface BaselineResult {
  method: 'MA7' | 'SEASONAL_NAIVE_7';
  methodVersion: string;
  status: 'OK' | 'NEEDS_DATA';
  reason: 'MISSING_HISTORY_DAY' | 'MISSING_LAG_7' | null;
  values: BaselineForecastPoint[];
  historyStartDate: string | null;
  historyEndDate: string | null;
  missingDates: string[];
  clippedCount: number;
  formula: string;
}

const DEFAULT_HORIZON = 7;

function validateHorizon(horizonDays: number | undefined): number {
  const horizon = horizonDays ?? DEFAULT_HORIZON;
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 31) {
    throw new Error('horizonDays must be an integer between 1 and 31');
  }
  return horizon;
}

function trainingMap(points: readonly BaselinePoint[], originDate: string): Map<string, bigint> {
  const originMs = parseDateOnly(originDate, 'originDate');
  const map = new Map<string, bigint>();
  for (const point of points) {
    const ms = parseDateOnly(point.date, 'point.date');
    if (ms >= originMs) continue; // strict no-leakage cutoff
    const quantity = parseDecimal6(point.quantity, 'point.quantity');
    if (map.has(point.date)) throw new Error(`Duplicate baseline point date: ${point.date}`);
    map.set(point.date, quantity);
  }
  return map;
}

function forecastDates(originDate: string, horizonDays: number): string[] {
  return Array.from({ length: horizonDays }, (_, i) => addDays(originDate, i));
}

export function movingAverage7(input: BaselineInput): BaselineResult {
  const horizon = validateHorizon(input.horizonDays);
  const points = trainingMap(input.points, input.originDate);
  const historyStartDate = addDays(input.originDate, -7);
  const historyEndDate = addDays(input.originDate, -1);
  const missingDates: string[] = [];
  const history: bigint[] = [];

  for (let i = 7; i >= 1; i -= 1) {
    const date = addDays(input.originDate, -i);
    const value = points.get(date);
    if (value === undefined) {
      missingDates.push(date);
    } else {
      history.push(value);
    }
  }

  if (missingDates.length > 0) {
    return {
      method: 'MA7',
      methodVersion: BASELINE_METHOD_VERSION,
      status: 'NEEDS_DATA',
      reason: 'MISSING_HISTORY_DAY',
      values: [],
      historyStartDate,
      historyEndDate,
      missingDates,
      clippedCount: 0,
      formula: 'mean(y[d-6..d]) over 7 complete history days; requires all 7 calendar days',
    };
  }

  const sum = history.reduce((total, value) => total + value, 0n);
  const rawMean = divideScaled6(sum, 7n);
  const clipped = rawMean < 0n ? 0n : rawMean;
  const clippedCount = rawMean < 0n ? horizon : 0;
  const quantity = formatDecimal6(clipped);
  const values = forecastDates(input.originDate, horizon).map((date, index) => ({
    date,
    horizonDay: index + 1,
    quantity,
  }));

  return {
    method: 'MA7',
    methodVersion: BASELINE_METHOD_VERSION,
    status: 'OK',
    reason: null,
    values,
    historyStartDate,
    historyEndDate,
    missingDates: [],
    clippedCount,
    formula: 'round6(sum(last 7 complete days) / 7), clipped at 0; constant across horizon',
  };
}

export function seasonalNaive7(input: BaselineInput): BaselineResult {
  const horizon = validateHorizon(input.horizonDays);
  const points = trainingMap(input.points, input.originDate);
  const dates = forecastDates(input.originDate, horizon);
  const missingDates: string[] = [];
  const raw: bigint[] = [];

  for (const date of dates) {
    const lagDate = addDays(date, -7);
    const value = points.get(lagDate);
    if (value === undefined) {
      missingDates.push(lagDate);
    } else {
      raw.push(value);
    }
  }

  if (missingDates.length > 0) {
    return {
      method: 'SEASONAL_NAIVE_7',
      methodVersion: BASELINE_METHOD_VERSION,
      status: 'NEEDS_DATA',
      reason: 'MISSING_LAG_7',
      values: [],
      historyStartDate: addDays(input.originDate, -7),
      historyEndDate: addDays(input.originDate, -1),
      missingDates: [...new Set(missingDates)].sort(),
      clippedCount: 0,
      formula: 'y[d+7-7] = same weekday previous week; requires known lag-7 value for every horizon day',
    };
  }

  let clippedCount = 0;
  const values = dates.map((date, index) => {
    const rawValue = raw[index]!;
    const clipped = rawValue < 0n ? 0n : rawValue;
    if (rawValue < 0n) clippedCount += 1;
    return {
      date,
      horizonDay: index + 1,
      quantity: formatDecimal6(clipped),
    };
  });

  return {
    method: 'SEASONAL_NAIVE_7',
    methodVersion: BASELINE_METHOD_VERSION,
    status: 'OK',
    reason: null,
    values,
    historyStartDate: addDays(input.originDate, -7),
    historyEndDate: addDays(input.originDate, -1),
    missingDates: [],
    clippedCount,
    formula: 'y[d+7-7] = same weekday previous week, clipped at 0',
  };
}
