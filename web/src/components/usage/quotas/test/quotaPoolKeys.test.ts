import { describe, expect, it } from 'vitest';
import {
  POOL_NOT_ESTIMATED, POOL_PENDING, POOL_UNEXPLAINED, parsePoolEstimate, poolEstimateBands, poolEstimateTotals, poolWindowTotals,
  type PoolEstimateCycle, type PoolEstimateStep, type PoolStepStatus,
} from '@/components/usage/quotas/quotaPoolKeys';

const hour = 3_600_000;
const t0 = Date.parse('2026-12-13T03:00:00Z');
let cursor = 0;
function step(drop: number, points: Record<string, number>, options: { status?: PoolStepStatus; hours?: number } = {}): PoolEstimateStep {
  const start = t0 + cursor * hour;
  cursor += options.hours ?? 1;
  return { start, end: t0 + cursor * hour, drop, status: options.status ?? 'estimated', points: new Map(Object.entries(points)) };
}
const fresh = () => { cursor = 0; };
const sum = (map: Map<string, number>) => [...map.values()].reduce((total, value) => total + value, 0);

describe('measured drops vs independent proxy estimates', () => {
  it('reproduces the Dec 13 replay: 15 measured points vs $2.842546171564 / $0.50 estimated', () => {
    fresh();
    // Two keys, priced; Alice alone over the 8-point span.
    const steps = [step(2, { alice: 0.4 }), step(3, { bob: 0.3 }), step(8, { alice: 1.899329251536 / 0.5 }), step(2, { bob: 0.743216920028 / 0.5 - 0.3 })];
    const totals = poolEstimateTotals(steps);
    expect(totals.measured).toBe(15);
    expect(sum(totals.keys)).toBeCloseTo(2.842546171564 / 0.5, 9);
    expect(totals.unexplained).toBeCloseTo(15 - 5.685092343128, 9);
    expect(totals.over).toBe(0);
    const alone = poolEstimateTotals([steps[2]]);
    expect(sum(alone.keys)).toBeCloseTo(3.798658503072, 9);
    expect(alone.unexplained).toBeCloseTo(8 - 3.798658503072, 9);
  });

  it('keeps concurrent outside use as unexplained, never assigned to a key', () => {
    fresh();
    const totals = poolEstimateTotals([step(10, { alice: 2 }), step(6, { alice: 1, bob: 1 })]);
    expect(Object.fromEntries(totals.keys)).toEqual({ alice: 3, bob: 1 });
    expect(totals.unexplained).toBe(12);
  });

  it('preserves overestimation instead of scaling the estimate down', () => {
    fresh();
    const totals = poolEstimateTotals([step(2, { alice: 3.4 })]);
    expect(totals.keys.get('alice')).toBe(3.4);
    expect(totals.over).toBeCloseTo(1.4, 9);
    expect(totals.unexplained).toBe(0);
  });

  it('compares cumulatively rather than adding clipped per-step residuals', () => {
    fresh();
    // Per-step clipping would report 0.8 unexplained; cumulatively 2 vs 2.
    const totals = poolEstimateTotals([step(1, { alice: 0.2 }), step(1, { alice: 1.8 })]);
    expect(totals.unexplained).toBeCloseTo(0, 9);
    expect(totals.over).toBeCloseTo(0, 9);
  });

  it('keeps unsupported, pending and corrected steps measured but not estimated', () => {
    fresh();
    const totals = poolEstimateTotals([
      step(3, {}, { status: 'plan' }), step(2, {}, { status: 'pre_cutover' }), step(1, {}, { status: 'unpriced' }),
      step(4, { alice: 1 }, { status: 'pending' }), step(-1, {}, { status: 'estimated' }),
    ]);
    expect(Object.fromEntries(totals.notEstimated)).toEqual({ plan: 3, pre_cutover: 2, unpriced: 1 });
    expect(totals.pending).toBe(4);
    // A correction that raises the reading lowers the measured total.
    expect(totals.measured).toBe(9);
    expect(sum(totals.keys)).toBe(0);
  });
});

describe('windows and bands', () => {
  fresh();
  const first: PoolEstimateCycle = { start: t0, end: t0 + 10 * hour, steps: [step(30, { alice: 4 }, { hours: 3 })] };
  cursor = 10;
  const second: PoolEstimateCycle = { start: t0 + 10 * hour, end: t0 + 178 * hour, steps: [step(10, {}, { status: 'plan', hours: 2 }), step(20, { alice: 25 }, { hours: 3 })] };
  const cycles = [first, second];

  it('restarts totals at each reset', () => {
    expect(poolWindowTotals(cycles, t0 + 5 * hour)?.keys.get('alice')).toBe(4);
    const later = poolWindowTotals(cycles, t0 + 20 * hour)!;
    expect(later.since).toBe(t0 + 10 * hour);
    expect(later.notEstimated.get('plan')).toBe(10);
    expect(later.over).toBe(5);
    expect(poolWindowTotals(cycles, t0 + 500 * hour)).toBeNull();
  });

  it('fits overestimated bands inside the measured used area without changing the estimate', () => {
    const lineSteps = [{ t: t0, v: 100 }, { t: t0 + 3 * hour, v: 70 }, { t: t0 + 10 * hour, v: 100, windowStart: true }, { t: t0 + 12 * hour, v: 90 }, { t: t0 + 15 * hour, v: 70 }];
    const bands = poolEstimateBands([{ cycles, steps: lineSteps }], ['alice'], t0, t0 + 20 * hour);
    const last = bands.at(-1)!;
    expect(last.used).toBe(30);
    expect(last.actual!.keys.get('alice')).toBe(25);
    // 30 used = 10 not estimated + alice drawn at 20 (actual 25, over 5).
    expect(last.drawn.get('alice')).toBeCloseTo(20, 9);
    expect(last.drawn.get(POOL_NOT_ESTIMATED)).toBe(10);
    expect(last.drawn.get(POOL_UNEXPLAINED)).toBeCloseTo(0, 9);
    expect(sum(last.drawn)).toBeCloseTo(30, 9);
  });

  it('marks windows without estimate data as not estimated, not unexplained', () => {
    const bands = poolEstimateBands([{ cycles: [], steps: [{ t: t0, v: 60 }] }], [], t0, t0 + hour);
    expect(bands[0].drawn.get(POOL_NOT_ESTIMATED)).toBe(40);
    expect(bands[0].drawn.get(POOL_UNEXPLAINED)).toBe(0);
    expect(bands[0].drawn.get(POOL_PENDING)).toBe(0);
  });
});

describe('estimate response parsing', () => {
  it('keeps points only where the server converted them and keeps drops signed', () => {
    const parsed = parsePoolEstimate({
      keys: [{ id: 'key-7', label: 'Alice' }],
      credentials: [{ auth_index: 'a', plan: 'pro-20x', cycles: [{ window_started_at: '2026-12-10T11:58:49Z', effective_end: '2026-12-17T11:58:49Z', steps: [
        { from_percent: 100, to_percent: 99, start: '2026-12-10T11:58:49Z', end: '2026-12-10T14:33:45Z', status: 'estimated', keys: [{ key_id: 'key-7', requests: 4, points: 0.8 }] },
        { from_percent: 90, to_percent: 91, start: '2026-12-10T14:33:45Z', end: '2026-12-10T15:00:00Z', status: 'plan', keys: [{ key_id: 'key-7', requests: 1 }] },
      ] }] }],
    });
    const steps = parsed.byAccount.get('a')!.cycles[0].steps;
    expect(steps[0].points.get('key-7')).toBe(0.8);
    expect(steps[1].points.size).toBe(0);
    expect(steps[1].drop).toBe(-1);
    expect(parsed.labels.get('key-7')).toBe('Alice');
  });
});
