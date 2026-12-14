import { describe, expect, it } from 'vitest';
import {
  POOL_UNEXPLAINED, poolEstimateBands, poolEstimateTotals,
  type PoolEstimateCycle, type PoolEstimateStep, type PoolStepStatus,
} from '@/components/usage/quotas/quotaPoolKeys';

// Anonymized live replay, one row per settled Codex weekly transition:
// [measured point drop, requests, adjusted USD, requests strictly inside the
// last-to-first quiet gap]. Rows 1-14 are Dec 13 00:08 -> 23:03 Santiago; the
// last row is the separate overnight step ending at 01:38:45.
const ROWS: [number, number, number, number][] = [
  [1, 29, 0.012440777776, 0], [2, 19, 0.012355318486, 0], [1, 146, 0.205185780616, 0], [1, 337, 0.461007993318, 0],
  [1, 108, 0.255786194294, 0], [1, 162, 0.199282758132, 1], [1, 161, 0.19868353248, 0], [1, 109, 0.162832458538, 0],
  [1, 383, 0.556003064506, 0], [1, 44, 0.05409114402800001, 0], [1, 10, 0.01164210624, 0], [1, 44, 0.065589115286, 0],
  [1, 29, 0.023364305032, 0], [1, 419, 0.6242816228320001, 0], [5, 131, 0.261704326414, 0],
];
const USD_PER_POINT = 0.5;
const hour = 3_600_000;
const t0 = Date.parse('2026-12-13T03:08:41Z');

// The quiet-gap column is kept as replay evidence only: it must not change
// any total (it is passed through `unknown` and ignored by the step type).
function steps(rows: typeof ROWS, status: PoolStepStatus = 'estimated'): PoolEstimateStep[] {
  return rows.map(([drop, , usd, gap], index) => ({
    start: t0 + index * hour, end: t0 + (index + 1) * hour, drop, gapRequests: gap, status,
    points: new Map(status === 'estimated' ? [['key', usd / USD_PER_POINT]] : []),
  }) as unknown as PoolEstimateStep);
}
const sum = (map: Map<string, number>) => [...map.values()].reduce((total, value) => total + value, 0);

describe('replay: zero requests in the last-to-first gap never removes interval usage', () => {
  it('Dec 13: 2,000 requests, 15 measured, 5.685092343128 estimated, 9.314907656872 unexplained', () => {
    const rows = ROWS.slice(0, 14);
    expect(rows.reduce((total, row) => total + row[1], 0)).toBe(2000);
    const totals = poolEstimateTotals(steps(rows));
    expect(totals.measured).toBe(15);
    expect(sum(totals.keys)).toBeCloseTo(5.685092343128, 9);
    expect(totals.unexplained).toBeCloseTo(9.314907656872, 9);
    expect(totals.over).toBe(0);
  });

  it('rows 4-11: 1,314 requests, 8 measured, 3.798658503072 estimated, 4.201341496928 unexplained', () => {
    const rows = ROWS.slice(3, 11);
    expect(rows.reduce((total, row) => total + row[1], 0)).toBe(1314);
    const totals = poolEstimateTotals(steps(rows));
    expect(totals.measured).toBe(8);
    expect(sum(totals.keys)).toBeCloseTo(3.798658503072, 9);
    expect(totals.unexplained).toBeCloseTo(4.201341496928, 9);
  });

  it('overnight: the idle tail does not hide the 131 earlier requests in the step', () => {
    const totals = poolEstimateTotals(steps(ROWS.slice(14)));
    expect(sum(totals.keys)).toBeCloseTo(0.523408652828, 9);
    expect(totals.unexplained).toBeCloseTo(4.476591347172, 9);
  });

  it('unsupported steps with zero gap requests stay Not estimated with their reason', () => {
    for (const status of ['plan', 'pre_cutover', 'unpriced'] as const) {
      const totals = poolEstimateTotals(steps(ROWS.slice(0, 3), status));
      expect(Object.fromEntries(totals.notEstimated)).toEqual({ [status]: 4 });
      expect(totals.unexplained).toBe(0);
    }
    const pending = poolEstimateTotals(steps(ROWS.slice(0, 3), 'pending'));
    expect(pending.pending).toBe(4);
    expect(pending.notEstimated.size).toBe(0);
  });
});

describe('bands are fitted per credential window before pooling', () => {
  // Two credentials, each 5 measured points: A estimates 1 for key a, B estimates 9 for key b.
  const window = (points: number): PoolEstimateCycle => ({
    start: t0, end: t0 + 168 * hour,
    steps: [{ start: t0, end: t0 + hour, drop: 5, gapRequests: 3, status: 'estimated', points: new Map([[points === 1 ? 'a' : 'b', points]]) } as unknown as PoolEstimateStep],
  });
  const lineSteps = [{ t: t0, v: 100 }, { t: t0 + hour, v: 95 }];

  it('keeps per-window unexplained and caps only the overestimated window for drawing', () => {
    const bands = poolEstimateBands([{ cycles: [window(1)], steps: lineSteps }, { cycles: [window(9)], steps: lineSteps }], ['a', 'b'], t0, t0 + 2 * hour);
    const last = bands.at(-1)!;
    expect(last.used).toBe(10);
    // Actual estimates and the breakdown/hover totals are untouched.
    expect(last.actual!.keys.get('a')).toBe(1);
    expect(last.actual!.keys.get('b')).toBe(9);
    expect(last.actual!.unexplained).toBe(4);
    expect(last.actual!.over).toBe(4);
    // Drawing: A keeps its 4 unexplained; B's 9 is capped at its own 5.
    expect(last.drawn.get('a')).toBeCloseTo(1, 9);
    expect(last.drawn.get('b')).toBeCloseTo(5, 9);
    expect(last.drawn.get(POOL_UNEXPLAINED)).toBeCloseTo(4, 9);
    expect(sum(last.drawn)).toBeCloseTo(10, 9);
  });
});
