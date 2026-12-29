import { formatDecimal6, parseDecimal6 } from './decimal.js';

export type ForecastStatus = 'OK' | 'BASELINE_FALLBACK' | 'NEEDS_DATA' | 'NO_OBSERVED_DEMAND';

export type ForecastEligibilityReason =
  | 'DEMAND_POLICY_NOT_APPROVED'
  | 'PRODUCT_INACTIVE'
  | 'INCOMPLETE_SOURCE_COVERAGE'
  | 'INSUFFICIENT_COVERAGE'
  | 'MISSING_BASE_UNIT'
  | 'MISSING_WAREHOUSE';

export interface CoverageObservation {
  date: string;
  quantity: string | number;
}

export interface CoverageInput {
  startDate: string;
  endDate: string;
  observations: readonly CoverageObservation[];
  /**
   * Must be supplied by the caller from verified source-coverage evidence.
   * An inclusive first-to-last span alone never proves complete coverage.
   */
  sourceCoverageComplete: boolean;
}

export interface DataCoverageMetrics {
  requestedDays: number;
  observedDays: number;
  nonzeroDays: number;
  missingObservationDays: number;
  daysWithoutObservedDemand: number;
  firstDemandDate: string | null;
  lastDemandDate: string | null;
  totalQuantity: string;
  sourceCoverageComplete: boolean;
}

export interface CoverageThresholds {
  /** Owner-approved minimum continuous calendar days for a numeric baseline. */
  minimumNumericCoverageDays: number;
  /** Owner-approved minimum continuous days for ML eligibility. */
  mlEligibilityDays: number;
  /** Owner-approved number of complete rolling backtest windows for ML eligibility. */
  requiredMlWindows: number;
}

export interface EligibilityInput {
  /** True only when an owner-approved, versioned demand policy is active. */
  policyApproved: boolean;
  productActive: boolean;
  hasBaseUnit: boolean;
  hasWarehouse: boolean;
  coverage: DataCoverageMetrics;
  thresholds: CoverageThresholds;
  completeBacktestWindows?: number;
}

export interface ForecastEligibility {
  status: ForecastStatus;
  reason: ForecastEligibilityReason | null;
  baselineEligible: boolean;
  mlEligible: boolean;
  details: {
    requestedDays: number;
    observedDays: number;
    nonzeroDays: number;
    totalQuantity: string;
    sourceCoverageComplete: boolean;
    minimumNumericCoverageDays: number;
    mlEligibilityDays: number;
    requiredMlWindows: number;
    completeBacktestWindows: number;
  };
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function parseDateOnly(value: string, field = 'date'): number {
  const match = DATE_RE.exec(value);
  if (!match) throw new Error(`Invalid ${field}: expected YYYY-MM-DD`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid ${field}: not a calendar date`);
  }
  return ms;
}

export function formatDateOnly(ms: number): string {
  const date = new Date(ms);
  const year = date.getUTCFullYear().toString().padStart(4, '0');
  const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const day = date.getUTCDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new Error('days must be an integer');
  return formatDateOnly(parseDateOnly(date) + days * MS_PER_DAY);
}

export function calendarDaysInclusive(startDate: string, endDate: string): number {
  const start = parseDateOnly(startDate, 'startDate');
  const end = parseDateOnly(endDate, 'endDate');
  if (end < start) throw new Error('endDate must not be before startDate');
  return Math.round((end - start) / MS_PER_DAY) + 1;
}

export function buildCoverageMetrics(input: CoverageInput): DataCoverageMetrics {
  const start = parseDateOnly(input.startDate, 'startDate');
  const end = parseDateOnly(input.endDate, 'endDate');
  if (end < start) throw new Error('endDate must not be before startDate');
  const requestedDays = Math.round((end - start) / MS_PER_DAY) + 1;

  const byDate = new Map<string, bigint>();
  for (const observation of input.observations) {
    const ms = parseDateOnly(observation.date, 'observation.date');
    if (ms < start || ms > end) {
      throw new Error(`Observation date ${observation.date} is outside the coverage window`);
    }
    if (byDate.has(observation.date)) {
      throw new Error(`Duplicate observation date: ${observation.date}`);
    }
    const quantity = parseDecimal6(observation.quantity, 'observation.quantity');
    if (quantity < 0n) throw new Error('Observation quantity must be non-negative');
    byDate.set(observation.date, quantity);
  }

  let total = 0n;
  let nonzeroDays = 0;
  let firstDemandDate: string | null = null;
  let lastDemandDate: string | null = null;
  for (const [date, quantity] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    total += quantity;
    if (quantity > 0n) {
      nonzeroDays += 1;
      if (firstDemandDate === null) firstDemandDate = date;
      lastDemandDate = date;
    }
  }

  const observedDays = byDate.size;
  const missingObservationDays = requestedDays - observedDays;
  const daysWithoutObservedDemand = requestedDays - nonzeroDays;

  return {
    requestedDays,
    observedDays,
    nonzeroDays,
    missingObservationDays,
    daysWithoutObservedDemand,
    firstDemandDate,
    lastDemandDate,
    totalQuantity: formatDecimal6(total),
    sourceCoverageComplete: input.sourceCoverageComplete,
  };
}

function validateThresholds(thresholds: CoverageThresholds): void {
  const values = [
    thresholds.minimumNumericCoverageDays,
    thresholds.mlEligibilityDays,
    thresholds.requiredMlWindows,
  ];
  if (values.some((value) => !Number.isInteger(value) || value < 1)) {
    throw new Error('Coverage thresholds must be positive integers');
  }
  if (thresholds.mlEligibilityDays < thresholds.minimumNumericCoverageDays) {
    throw new Error('mlEligibilityDays must be >= minimumNumericCoverageDays');
  }
}

/**
 * Evaluates forecast eligibility from explicit policy/config inputs.
 * Tests call this with injected thresholds and explicit policy approval; the
 * HTTP readiness endpoint always passes policyApproved=false until an owner
 * records an approved demand policy.
 */
export function evaluateForecastEligibility(input: EligibilityInput): ForecastEligibility {
  validateThresholds(input.thresholds);
  const completeBacktestWindows = input.completeBacktestWindows ?? 0;
  if (!Number.isInteger(completeBacktestWindows) || completeBacktestWindows < 0) {
    throw new Error('completeBacktestWindows must be a non-negative integer');
  }

  const details = {
    requestedDays: input.coverage.requestedDays,
    observedDays: input.coverage.observedDays,
    nonzeroDays: input.coverage.nonzeroDays,
    totalQuantity: input.coverage.totalQuantity,
    sourceCoverageComplete: input.coverage.sourceCoverageComplete,
    minimumNumericCoverageDays: input.thresholds.minimumNumericCoverageDays,
    mlEligibilityDays: input.thresholds.mlEligibilityDays,
    requiredMlWindows: input.thresholds.requiredMlWindows,
    completeBacktestWindows,
  };

  const needsData = (reason: ForecastEligibilityReason): ForecastEligibility => ({
    status: 'NEEDS_DATA',
    reason,
    baselineEligible: false,
    mlEligible: false,
    details,
  });

  if (!input.policyApproved) return needsData('DEMAND_POLICY_NOT_APPROVED');
  if (!input.productActive) return needsData('PRODUCT_INACTIVE');
  if (!input.hasBaseUnit) return needsData('MISSING_BASE_UNIT');
  if (!input.hasWarehouse) return needsData('MISSING_WAREHOUSE');
  if (!input.coverage.sourceCoverageComplete) return needsData('INCOMPLETE_SOURCE_COVERAGE');
  if (input.coverage.requestedDays < input.thresholds.minimumNumericCoverageDays) {
    return needsData('INSUFFICIENT_COVERAGE');
  }

  if (parseDecimal6(input.coverage.totalQuantity) === 0n) {
    return {
      status: 'NO_OBSERVED_DEMAND',
      reason: null,
      baselineEligible: false,
      mlEligible: false,
      details,
    };
  }

  const mlEligible =
    input.coverage.requestedDays >= input.thresholds.mlEligibilityDays &&
    completeBacktestWindows >= input.thresholds.requiredMlWindows;

  return {
    status: 'OK',
    reason: null,
    baselineEligible: true,
    mlEligible,
    details,
  };
}
