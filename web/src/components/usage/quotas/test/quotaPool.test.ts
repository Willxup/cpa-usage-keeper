import { describe, expect, it } from 'vitest';
import type { CodexQuotaHistoryCycle } from '@/lib/types';
import {
  formatPoolDuration, poolAccountBurn, poolAccountSteps, poolClipSteps, poolCyclesFromHistory, poolRange, poolRecordedDrain,
  poolRecordedSeries, poolRefills, poolValueAt, poolWindowAnchor, projectPool, type PoolCycle,
} from '@/components/usage/quotas/quotaPool';

const hour = 3_600_000;
const week = 168 * hour;
const now = Date.parse('2026-10-14T12:00:00Z');
const iso = (value: number) => new Date(value).toISOString();
const usage = { requests: 0, successful_requests: 0, failed_requests: 0, input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 0, total_cost_usd: 0, cost_available: true };

function historyCycle(start: number, windowMs: number, first: number | null, firstAt: number, drops: [number, number, number][]): CodexQuotaHistoryCycle {
  return {
    id: start, status: 'current', window_seconds: windowMs / 1000, window_started_at: iso(start), reset_at: iso(start + windowMs),
    effective_started_at: iso(start), effective_ended_at: iso(start + windowMs), first_observed_at: iso(firstAt), last_observed_at: iso(firstAt),
    first_remaining_percent: first, last_remaining_percent: first, observation_count: 1, usage,
    transitions: drops.map(([from, to, at], index) => ({
      from_remaining_percent: from, to_remaining_percent: to, percentage_points: from - to, is_direct: from - to === 1,
      interval_started_at: iso(index === 0 ? firstAt : drops[index - 1][2]), interval_ended_at: iso(at), usage,
      tokens_per_point: 0, cost_per_point: 0, cost_per_point_available: false,
    })),
  };
}

const cycle = (start: number, windowMs: number, points: [number, number][]): PoolCycle => ({ start, end: start + windowMs, reset: start + windowMs, windowMs, points: points.map(([t, v]) => ({ t, v })) });

describe('quota pool history parsing', () => {
  it('builds observed steps from the first segment and each recorded drop, for the selected duration only', () => {
    const weekly = historyCycle(now - 2 * 24 * hour, week, 100, now - 47 * hour, [[100, 90, now - 24 * hour], [90, 70, now - 2 * hour]]);
    const short = historyCycle(now - hour, 5 * hour, 80, now - hour, []);
    const cycles = poolCyclesFromHistory({ cycles: [short, weekly] }, 604_800);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].points).toEqual([{ t: now - 47 * hour, v: 100 }, { t: now - 24 * hour, v: 90 }, { t: now - 2 * hour, v: 70 }]);
    expect(cycles[0].reset).toBe(now - 2 * 24 * hour + week);
  });

  it('keeps an explicit zero and drops a missing first percentage instead of inventing one', () => {
    const exhausted = historyCycle(now - hour, 5 * hour, 0, now - hour, []);
    expect(poolCyclesFromHistory({ cycles: [exhausted] }, 18_000)[0].points).toEqual([{ t: now - hour, v: 0 }]);
    const missing = historyCycle(now - hour, 5 * hour, null, now - hour, []);
    expect(poolCyclesFromHistory({ cycles: [missing] }, 18_000)[0].points).toEqual([]);
  });
});

describe('quota pool account steps', () => {
  it('treats time before a lower first observation as unknown, but a first 100% as full since the window started', () => {
    const start = now - 10 * hour;
    expect(poolValueAt(poolAccountSteps([cycle(start, week, [[start + 4 * hour, 80]])]), start + hour)).toBeNull();
    expect(poolValueAt(poolAccountSteps([cycle(start, week, [[start + 4 * hour, 100], [start + 6 * hour, 60]])]), start + hour)).toBe(100);
    expect(poolValueAt(poolAccountSteps([cycle(start, week, [[start + 4 * hour, 100], [start + 6 * hour, 60]])]), start + 7 * hour)).toBe(60);
  });

  it('keeps a reading reported seconds before the nominal window start', () => {
    const start = now - 10 * hour;
    const steps = poolAccountSteps([cycle(start, week, [[start - 15_000, 100], [start + 4 * hour, 99]])]);
    expect(poolValueAt(steps, start + hour)).toBe(100);
    expect(poolValueAt(steps, start + 5 * hour)).toBe(99);
  });

  it('assumes a refill for one window after a reset without a newer cycle, then returns to unknown', () => {
    const start = now - 7 * hour;
    const steps = poolAccountSteps([cycle(start, 5 * hour, [[start, 100], [start + hour, 20]])]);
    expect(poolValueAt(steps, start + 4 * hour)).toBe(20);
    expect(poolValueAt(steps, start + 5 * hour)).toBe(100);
    expect(steps.find((step) => step.t === start + 5 * hour)?.assumed).toBe(true);
    expect(poolValueAt(steps, start + 10 * hour)).toBeNull();
  });

  it('uses the following cycle rather than an assumption when cycles are contiguous', () => {
    const start = now - 10 * hour;
    const steps = poolAccountSteps([cycle(start, 5 * hour, [[start, 100], [start + hour, 40]]), cycle(start + 5 * hour, 5 * hour, [[start + 6 * hour, 70]])]);
    expect(steps.some((step) => step.assumed && step.t < start + 10 * hour)).toBe(false);
    expect(poolValueAt(steps, start + 5.5 * hour)).toBeNull();
    expect(poolValueAt(steps, start + 7 * hour)).toBe(70);
  });

  it('clips to the step in force at the start of a range', () => {
    const steps = [{ t: 0, v: 100 }, { t: 10, v: 90 }, { t: 20, v: 80 }, { t: 30, v: 70 }];
    expect(poolClipSteps(steps, 15, 25)).toEqual([{ t: 10, v: 90 }, { t: 20, v: 80 }]);
  });
});

describe('quota pool series', () => {
  const a = [{ t: 0, v: 100 }, { t: 10, v: 80 }, { t: 30, v: 60 }];
  const b = [{ t: 0, v: null }, { t: 5, v: 50 }, { t: 20, v: 40 }, { t: 25, v: 100, assumed: true }];

  it('sums misaligned account steps and leaves a gap while any account is unknown', () => {
    expect(poolRecordedSeries([a, b], 0, 40)).toEqual([
      { x: 0, y: null, assumed: false }, { x: 5, y: 150, assumed: false }, { x: 10, y: 130, assumed: false }, { x: 20, y: 120, assumed: false },
      { x: 25, y: 180, assumed: true }, { x: 30, y: 160, assumed: true }, { x: 40, y: 160, assumed: true },
    ]);
  });

  it('holds the last known value up to a gap', () => {
    expect(poolRecordedSeries([[{ t: 0, v: 20 }, { t: 10, v: null }, { t: 20, v: 90 }]], 0, 30).map(({ x, y }) => [x, y]))
      .toEqual([[0, 20], [10, 20], [10, null], [20, 90], [30, 90]]);
  });

  it('labels refills only where both sides are known', () => {
    expect(poolRefills(poolRecordedSeries([a, b], 0, 40))).toEqual([{ x: 25, delta: 60 }]);
  });

  it('measures burn from drops only, ignoring refills, and is unknown when the account is unknown now', () => {
    const steps = [{ t: 0, v: 100 }, { t: hour, v: 70 }, { t: 2 * hour, v: 100 }, { t: 3 * hour, v: 90 }];
    expect(poolAccountBurn(steps, 3 * hour, 3 * hour)).toBeCloseTo(40 / 3);
    expect(poolAccountBurn(steps, 3 * hour, 1.5 * hour)).toBeCloseTo(10 / 1.5);
    expect(poolAccountBurn([{ t: 0, v: null }], hour, hour)).toBeNull();
    expect(poolAccountBurn([{ t: 0, v: 50 }], hour, hour)).toBe(0);
  });

  it('samples a rolling recorded drain rate', () => {
    const steps = [{ t: 0, v: 100 }, { t: hour, v: 90 }];
    const drain = poolRecordedDrain([steps], 0, 2 * hour, hour, 2);
    expect(drain.map((point) => point.x)).toEqual([0, hour, 2 * hour]);
    expect(drain.map((point) => point.y)).toEqual([0, 10, 0]);
  });
});

describe('quota pool projection', () => {
  it('drains at the recent rate, stops at zero and refills at a known reset', () => {
    const projection = projectPool([{ id: 'a', value: 50, rate: 10, reset: now + 10 * hour, windowMs: week }], now, now + 20 * hour, 1);
    expect(projection.poolEmpty).toBeCloseTo(now + 5 * hour, -4);
    expect(projection.firstEmpty?.id).toBe('a');
    expect(projection.nextReset).toEqual({ at: now + 10 * hour, delta: 100 });
    expect(projection.refills).toEqual([{ x: now + 10 * hour, delta: 100 }]);
    expect(projection.remaining.every((point) => point.y! >= 0 && point.y! <= 100)).toBe(true);
  });

  it('empties just before a reset instead of rounding past it', () => {
    const horizon = now + 14 * 24 * hour;
    const single = projectPool([{ id: 'a', value: 1, rate: 1, reset: now + 1.1 * hour, windowMs: week }], now, horizon, 1);
    expect(single.poolEmpty).toBe(now + hour);
    // Demand moves to b as soon as a empties: 100 points plus b's 1-point refill at 1.375/h.
    const pair = projectPool([{ id: 'a', value: 1, rate: 1.375, reset: now + 73.5 * hour, windowMs: week }, { id: 'b', value: 99, rate: 0, reset: now + 0.5 * hour, windowMs: week }], now, horizon, 1);
    expect(pair.poolEmpty).toBeCloseTo(now + 101 / 1.375 * hour, 0);
    expect(pair.remaining.find((point) => point.x === pair.poolEmpty)?.y).toBe(0);
  });

  it('shifts demand to accounts with quota left when one empties', () => {
    const projection = projectPool([
      { id: 'busy', value: 10, rate: 10, reset: null, windowMs: week },
      { id: 'idle', value: 100, rate: 0, reset: null, windowMs: week },
    ], now, now + 24 * hour, 1);
    expect(projection.firstEmpty?.id).toBe('busy');
    expect(projection.firstEmpty!.at).toBeCloseTo(now + hour, -4);
    expect(Math.abs(projection.poolEmpty! - (now + 11 * hour))).toBeLessThan(5 * 60_000);
  });

  it('scales demand by the future-usage multiplier and reports no empty time without demand', () => {
    const doubled = projectPool([{ id: 'a', value: 60, rate: 10, reset: null, windowMs: week }], now, now + 24 * hour, 2);
    expect(doubled.poolEmpty).toBeCloseTo(now + 3 * hour, -4);
    const idle = projectPool([{ id: 'a', value: 60, rate: 0, reset: now + 2 * hour, windowMs: week }], now, now + 24 * hour, 1);
    expect(idle.poolEmpty).toBeNull();
    expect(idle.firstEmpty).toBeNull();
    expect(idle.nextReset).toEqual({ at: now + 2 * hour, delta: 40 });
  });

  it('starts a new window when an account without a pending reset is first drained', () => {
    const projection = projectPool([{ id: 'a', value: 100, rate: 25, reset: null, windowMs: 5 * hour }], now, now + 6 * hour, 1);
    expect(projection.poolEmpty).toBeCloseTo(now + 4 * hour, -4);
    expect(projection.nextReset?.at).toBe(now + 5 * hour);
  });

  it('reports an account that is already empty as empty now', () => {
    const projection = projectPool([{ id: 'a', value: 0, rate: 0, reset: now + hour, windowMs: week }], now, now + 2 * hour, 1);
    expect(projection.firstEmpty).toEqual({ id: 'a', at: now });
    expect(projection.poolEmpty).toBe(now);
  });
});

describe('quota pool range and formatting', () => {
  it('keeps Now near the left: three past local days of fourteen, or six hours of twenty-four', () => {
    const weekly = poolRange(now, 'weekly', 0);
    expect(weekly.ticks).toHaveLength(15);
    const date = new Date(now);
    expect(weekly.start).toBe(new Date(date.getFullYear(), date.getMonth(), date.getDate() - 3).getTime());
    expect(weekly.ticks.every((tick) => new Date(tick).getHours() === 0)).toBe(true);
    expect(poolRange(now, 'weekly', 1).start).toBe(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 11).getTime());
    const short = poolRange(now, 'short', 0);
    expect(short.end - short.start).toBe(24 * hour);
    expect(short.ticks).toHaveLength(9);
    expect(short.start).toBe(now - 6 * hour);
  });

  it('formats remaining durations compactly', () => {
    expect(formatPoolDuration(15 * hour + 49 * 60_000)).toBe('15h 49m');
    expect(formatPoolDuration((2 * 24 + 18) * hour)).toBe('2d 18h');
    expect(formatPoolDuration(30_000)).toBe('1m');
  });
});

describe('ranges reach back to the current window start', () => {
  const day = 24 * hour;
  const midnight = (at: number) => { const date = new Date(at); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };

  it('starts the weekly view at the earliest current window when it began before the default', () => {
    const anchor = now - 6 * day + 5 * hour;
    expect(poolRange(now, 'weekly', 0, anchor).start).toBe(midnight(anchor));
    expect(poolRange(now, 'weekly', 0, anchor).end - poolRange(now, 'weekly', 0, anchor).start).toBeGreaterThanOrEqual(14 * day - hour);
    // A later window start keeps the default three days of history.
    expect(poolRange(now, 'weekly', 0, now - day).start).toBe(poolRange(now, 'weekly', 0).start);
    // Navigation steps fourteen days from the anchored start.
    expect(poolRange(now, 'weekly', -1, anchor).start).toBe(new Date(new Date(anchor).getFullYear(), new Date(anchor).getMonth(), new Date(anchor).getDate() - 14).getTime());
  });

  it('anchors the five-hour view on the hour of an earlier window start', () => {
    expect(poolRange(now, 'short', 0, now - 8.5 * hour).start).toBe(Math.floor((now - 8.5 * hour) / hour) * hour);
    expect(poolRange(now, 'short', 0, now - 2 * hour).start).toBe(now - 6 * hour);
  });

  it('anchors on the earliest current window only', () => {
    const current = (start: number): PoolCycle => cycle(start, 7 * day, []);
    expect(poolWindowAnchor([[current(now - 5 * day)], [current(now - 2 * day)], null], now)).toBe(now - 5 * day);
    // Ended and future windows, and accounts without history, never anchor.
    expect(poolWindowAnchor([[current(now - 9 * day)], [current(now + hour)], undefined], now)).toBeNull();
  });
});
