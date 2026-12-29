import {
  addDays,
  buildCoverageMetrics,
  calendarDaysInclusive,
  evaluateForecastEligibility,
  formatDateOnly,
  parseDateOnly,
  type CoverageThresholds,
} from './coverage.js';
import { getUnapprovedDemandPolicyBoundary } from './demand-policy.js';

function observations(count: number, start = '2027-01-01', skip: string[] = []) {
  return Array.from({ length: count }, (_, i) => ({ date: addDays(start, i), quantity: '1' }))
    .filter((point) => !skip.includes(point.date));
}

const THRESHOLDS: CoverageThresholds = {
  minimumNumericCoverageDays: 28,
  mlEligibilityDays: 90,
  requiredMlWindows: 4,
};

describe('date-only utilities', () => {
  it('parses valid dates and rejects invalid calendar dates', () => {
    expect(formatDateOnly(parseDateOnly('2027-02-28'))).toBe('2027-02-28');
    expect(() => parseDateOnly('2027-02-29')).toThrow(/not a calendar date/);
    expect(() => parseDateOnly('2027-2-1')).toThrow(/YYYY-MM-DD/);
  });

  it('adds days across month/year boundaries and computes inclusive spans', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(calendarDaysInclusive('2027-01-01', '2027-01-28')).toBe(28);
    expect(() => calendarDaysInclusive('2027-02-01', '2027-01-01')).toThrow(/endDate/);
  });
});

describe('buildCoverageMetrics', () => {
  it('computes inclusive span, observed days, zero-demand days and exact decimal total', () => {
    const metrics = buildCoverageMetrics({
      startDate: '2027-01-01',
      endDate: '2027-01-30',
      observations: [
        { date: '2027-01-01', quantity: '1.500000' },
        { date: '2027-01-03', quantity: '2.25' },
        { date: '2027-01-30', quantity: '0' },
      ],
      sourceCoverageComplete: false,
    });
    expect(metrics.requestedDays).toBe(30);
    expect(metrics.observedDays).toBe(3);
    expect(metrics.nonzeroDays).toBe(2);
    expect(metrics.missingObservationDays).toBe(27);
    expect(metrics.daysWithoutObservedDemand).toBe(28);
    expect(metrics.firstDemandDate).toBe('2027-01-01');
    expect(metrics.lastDemandDate).toBe('2027-01-03');
    expect(metrics.totalQuantity).toBe('3.75');
    expect(metrics.sourceCoverageComplete).toBe(false);
  });

  it('rejects out-of-window, duplicate and negative observations', () => {
    expect(() =>
      buildCoverageMetrics({
        startDate: '2027-01-01',
        endDate: '2027-01-02',
        observations: [{ date: '2027-01-03', quantity: '1' }],
        sourceCoverageComplete: true,
      }),
    ).toThrow(/outside/);
    expect(() =>
      buildCoverageMetrics({
        startDate: '2027-01-01',
        endDate: '2027-01-02',
        observations: [
          { date: '2027-01-01', quantity: '1' },
          { date: '2027-01-01', quantity: '2' },
        ],
        sourceCoverageComplete: true,
      }),
    ).toThrow(/Duplicate/);
    expect(() =>
      buildCoverageMetrics({
        startDate: '2027-01-01',
        endDate: '2027-01-02',
        observations: [{ date: '2027-01-01', quantity: '-1' }],
        sourceCoverageComplete: true,
      }),
    ).toThrow(/non-negative/);
  });
});

describe('evaluateForecastEligibility', () => {
  const baseCoverage = (days: number, total = '7', complete = true) =>
    buildCoverageMetrics({
      startDate: '2027-01-01',
      endDate: addDays('2027-01-01', days - 1),
      observations: observations(1).map((point) => ({ ...point, quantity: total })),
      sourceCoverageComplete: complete,
    });

  const evaluate = (overrides: Partial<Parameters<typeof evaluateForecastEligibility>[0]> = {}) =>
    evaluateForecastEligibility({
      policyApproved: true,
      productActive: true,
      hasBaseUnit: true,
      hasWarehouse: true,
      coverage: baseCoverage(28),
      thresholds: THRESHOLDS,
      completeBacktestWindows: 4,
      ...overrides,
    });

  it('always returns NEEDS_DATA when no owner-approved demand policy exists', () => {
    const result = evaluate({ policyApproved: false, coverage: baseCoverage(120) });
    expect(result.status).toBe('NEEDS_DATA');
    expect(result.reason).toBe('DEMAND_POLICY_NOT_APPROVED');
    expect(result.baselineEligible).toBe(false);
    expect(result.mlEligible).toBe(false);
  });

  it('exposes an unapproved policy boundary with no numeric forecast', () => {
    const boundary = getUnapprovedDemandPolicyBoundary();
    expect(boundary.approved).toBe(false);
    expect(boundary.numericForecastAvailable).toBe(false);
    expect(boundary.reason).toBe('DEMAND_POLICY_NOT_APPROVED');
    expect(boundary.openDecisions.map((d) => d.id)).toEqual(
      expect.arrayContaining(['D-01', 'D-02', 'D-03', 'D-05']),
    );
  });

  it.each([
    [27, 'NEEDS_DATA'],
    [28, 'OK'],
    [29, 'OK'],
  ] as const)('applies minimum numeric coverage boundary at %i days -> %s', (days, status) => {
    const result = evaluate({ coverage: baseCoverage(days) });
    expect(result.status).toBe(status);
    expect(result.baselineEligible).toBe(status === 'OK');
    expect(result.mlEligible).toBe(false);
  });

  it.each([
    [90, 'OK'],
    [91, 'OK'],
  ] as const)('applies ML eligibility boundary at %i days -> %s', (days, status) => {
    const result = evaluate({ coverage: baseCoverage(days) });
    expect(result.status).toBe(status);
    expect(result.mlEligible).toBe(days >= 90);
  });

  it('requires four complete backtest windows for ML eligibility', () => {
    const result = evaluate({ coverage: baseCoverage(120), completeBacktestWindows: 3 });
    expect(result.mlEligible).toBe(false);
    expect(evaluate({ coverage: baseCoverage(120), completeBacktestWindows: 4 }).mlEligible).toBe(true);
  });

  it('returns NO_OBSERVED_DEMAND only with complete coverage >= threshold and zero demand', () => {
    const zero = evaluate({ coverage: baseCoverage(28, '0') });
    expect(zero.status).toBe('NO_OBSERVED_DEMAND');
    expect(zero.reason).toBeNull();
    expect(zero.mlEligible).toBe(false);

    const shortZero = evaluate({ coverage: baseCoverage(27, '0') });
    expect(shortZero.status).toBe('NEEDS_DATA');
    expect(shortZero.reason).toBe('INSUFFICIENT_COVERAGE');

    const incompleteZero = evaluate({ coverage: baseCoverage(28, '0', false) });
    expect(incompleteZero.status).toBe('NEEDS_DATA');
    expect(incompleteZero.reason).toBe('INCOMPLETE_SOURCE_COVERAGE');
  });

  it('returns explicit NEEDS_DATA reasons for inactive/missing metadata', () => {
    expect(evaluate({ productActive: false }).reason).toBe('PRODUCT_INACTIVE');
    expect(evaluate({ hasBaseUnit: false }).reason).toBe('MISSING_BASE_UNIT');
    expect(evaluate({ hasWarehouse: false }).reason).toBe('MISSING_WAREHOUSE');
    expect(evaluate({ coverage: baseCoverage(28, '7', false) }).reason).toBe(
      'INCOMPLETE_SOURCE_COVERAGE',
    );
  });

  it('rejects invalid threshold configuration', () => {
    expect(() =>
      evaluate({ thresholds: { ...THRESHOLDS, minimumNumericCoverageDays: 0 } }),
    ).toThrow(/positive integers/);
    expect(() =>
      evaluate({ thresholds: { ...THRESHOLDS, mlEligibilityDays: 14 } }),
    ).toThrow(/mlEligibilityDays/);
  });
});
