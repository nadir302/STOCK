import {
  formatDecimal6,
  parseDecimal6,
} from './decimal.js';
import { addDays } from './coverage.js';
import { movingAverage7, seasonalNaive7 } from './baselines.js';
import { computeForecastMetrics, rollingOriginWindows } from './backtest.js';

function points(start: string, quantities: number[]) {
  return quantities.map((quantity, i) => ({ date: addDays(start, i), quantity: String(quantity) }));
}

describe('fixed-point decimals', () => {
  it('round-trips canonical decimal strings and rejects over-scale input', () => {
    expect(formatDecimal6(parseDecimal6('0012.340000'))).toBe('12.34');
    expect(formatDecimal6(parseDecimal6('-0.5'))).toBe('-0.5');
    expect(() => parseDecimal6('1.1234567')).toThrow(/decimal places/);
    expect(() => parseDecimal6('abc')).toThrow(/Invalid decimal/);
  });
});

describe('movingAverage7', () => {
  it('forecasts constant 7-day mean across 7 horizon days using exact fixed-point rounding', () => {
    const result = movingAverage7({
      points: points('2027-01-01', [1, 2, 3, 4, 5, 6, 7]),
      originDate: '2027-01-08',
    });
    expect(result.status).toBe('OK');
    expect(result.method).toBe('MA7');
    expect(result.values).toHaveLength(7);
    // 28 / 7 = 4
    expect(result.values.map((v) => v.date)).toEqual([
      '2027-01-08', '2027-01-09', '2027-01-10', '2027-01-11',
      '2027-01-12', '2027-01-13', '2027-01-14',
    ]);
    expect(result.values.every((v) => v.quantity === '4')).toBe(true);

    const rounded = movingAverage7({
      points: points('2027-01-01', [1, 1, 1, 1, 1, 1, 1]),
      originDate: '2027-01-08',
      horizonDays: 1,
    });
    expect(rounded.values[0]?.quantity).toBe('1');
  });

  it('returns NEEDS_DATA with missing dates when any of the last 7 days is missing', () => {
    const sparse = points('2027-01-01', [1, 2, 3, 4, 5, 6, 7]).filter(
      (p) => p.date !== '2027-01-04',
    );
    const result = movingAverage7({ points: sparse, originDate: '2027-01-08' });
    expect(result.status).toBe('NEEDS_DATA');
    expect(result.reason).toBe('MISSING_HISTORY_DAY');
    expect(result.values).toEqual([]);
    expect(result.missingDates).toEqual(['2027-01-04']);
  });

  it('uses only data strictly before origin (no future leakage)', () => {
    const history = points('2027-01-01', [1, 2, 3, 4, 5, 6, 7]);
    const baseline = movingAverage7({ points: history, originDate: '2027-01-08' });
    const withFuture = movingAverage7({
      points: [
        ...history,
        { date: '2027-01-08', quantity: '999' },
        { date: '2027-01-09', quantity: '999' },
      ],
      originDate: '2027-01-08',
    });
    expect(withFuture).toEqual(baseline);
  });
});

describe('seasonalNaive7', () => {
  it('repeats the same weekday from one week earlier for each horizon day', () => {
    const result = seasonalNaive7({
      points: points('2027-01-01', [1, 2, 3, 4, 5, 6, 7]),
      originDate: '2027-01-08',
    });
    expect(result.status).toBe('OK');
    expect(result.method).toBe('SEASONAL_NAIVE_7');
    expect(result.values.map((v) => v.quantity)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(result.values.map((v) => v.date)).toEqual([
      '2027-01-08', '2027-01-09', '2027-01-10', '2027-01-11',
      '2027-01-12', '2027-01-13', '2027-01-14',
    ]);
  });

  it('returns NEEDS_DATA when any lag-7 day is missing instead of inventing zero', () => {
    const missing = points('2027-01-01', [1, 2, 3, 4, 5, 6, 7]).filter(
      (p) => p.date !== '2027-01-03',
    );
    const result = seasonalNaive7({ points: missing, originDate: '2027-01-08' });
    expect(result.status).toBe('NEEDS_DATA');
    expect(result.reason).toBe('MISSING_LAG_7');
    expect(result.missingDates).toEqual(['2027-01-03']);
    expect(result.values).toEqual([]);
  });

  it('ignores points on/after origin', () => {
    const history = points('2027-01-01', [1, 2, 3, 4, 5, 6, 7]);
    const baseline = seasonalNaive7({ points: history, originDate: '2027-01-08' });
    const withFuture = seasonalNaive7({
      points: [...history, { date: '2027-01-08', quantity: '999' }],
      originDate: '2027-01-08',
    });
    expect(withFuture).toEqual(baseline);
  });
});

describe('rollingOriginWindows and forecast metrics', () => {
  it('builds four non-overlapping 7-day windows ending before forecast origin', () => {
    const windows = rollingOriginWindows('2027-01-31');
    expect(windows.map((w) => [w.windowStartDate, w.windowEndDate])).toEqual([
      ['2027-01-03', '2027-01-09'],
      ['2027-01-10', '2027-01-16'],
      ['2027-01-17', '2027-01-23'],
      ['2027-01-24', '2027-01-30'],
    ]);
    for (let i = 1; i < windows.length; i += 1) {
      expect(windows[i]!.originDate > windows[i - 1]!.windowEndDate).toBe(true);
    }
  });

  it('computes MAE, WAPE and bias with explicit nulls for zero actuals', () => {
    const metrics = computeForecastMetrics([
      { date: '2027-01-01', actualQuantity: '10', forecastQuantity: '12' },
      { date: '2027-01-02', actualQuantity: '20', forecastQuantity: '18' },
    ]);
    expect(metrics.sampleDays).toBe(2);
    expect(metrics.actualSum).toBe('30');
    expect(metrics.forecastSum).toBe('30');
    expect(metrics.signedErrorSum).toBe('0');
    expect(metrics.mae).toBe('2');
    expect(metrics.wape).toBe('0.133333');
    expect(metrics.bias).toBe('0');
    expect(metrics.zeroActual).toBe(false);

    const zero = computeForecastMetrics([
      { date: '2027-01-01', actualQuantity: '0', forecastQuantity: '3' },
      { date: '2027-01-02', actualQuantity: '0', forecastQuantity: '0' },
    ]);
    expect(zero.zeroActual).toBe(true);
    expect(zero.wape).toBeNull();
    expect(zero.bias).toBeNull();
    expect(zero.mae).toBe('1.5');
    expect(zero.undefinedReason).toBe('ZERO_ACTUAL_SUM');

    const empty = computeForecastMetrics([]);
    expect(empty.mae).toBeNull();
    expect(empty.undefinedReason).toBe('NO_SAMPLES');
  });

  it('rejects duplicate dates and negative quantities', () => {
    expect(() =>
      computeForecastMetrics([
        { date: '2027-01-01', actualQuantity: '1', forecastQuantity: '1' },
        { date: '2027-01-01', actualQuantity: '1', forecastQuantity: '1' },
      ]),
    ).toThrow(/Duplicate/);
    expect(() =>
      computeForecastMetrics([
        { date: '2027-01-01', actualQuantity: '-1', forecastQuantity: '1' },
      ]),
    ).toThrow(/non-negative/);
  });
});
