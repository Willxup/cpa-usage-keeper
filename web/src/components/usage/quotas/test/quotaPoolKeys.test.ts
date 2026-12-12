import { describe, expect, it } from 'vitest';
import {
  POOL_OUTSIDE, POOL_PENDING, POOL_UNATTRIBUTED, mergePoolAllocations, parsePoolKeyUsage, poolAllocationDrain, poolAllocationTotals, poolAttribute,
  poolKeyBands, poolWindowUsed,
} from '@/components/usage/quotas/quotaPoolKeys';
import type { PoolCycle } from '@/components/usage/quotas/quotaPool';

const hour = 3_600_000;
const t0 = Date.parse('2026-10-14T00:00:00Z');
const steps = (points: [number, number | null][]) => points.map(([t, v]) => ({ t: t0 + t * hour, v }));
const usage = (at: number, keyId: string, cost: number | null, tokens = 100) => ({ hour: t0 + at * hour, keyId, cost, tokens });
const totals = (allocation: ReturnType<typeof poolAttribute>['allocation']) => Object.fromEntries(poolAllocationTotals(allocation, t0 - 100 * hour, t0 + 100 * hour));

describe('quota attribution to API keys', () => {
  it('splits each drop by cost within the interval since the previous value', () => {
    const { allocation, tokenWeighted } = poolAttribute(steps([[0, 100], [3, 80]]), [usage(0, 'alice', 3), usage(2, 'bob', 1), usage(5, 'carol', 9)], null);
    expect(totals(allocation)).toEqual({ alice: 15, bob: 5 });
    expect(tokenWeighted).toBe(0);
  });

  it('falls back to tokens when any price in the interval is missing', () => {
    const { allocation, tokenWeighted } = poolAttribute(steps([[0, 100], [2, 90]]), [usage(0, 'alice', 5, 100), usage(1, 'bob', null, 300)], null);
    expect(totals(allocation)).toEqual({ alice: 2.5, bob: 7.5 });
    expect(tokenWeighted).toBe(10);
  });

  it('prorates partial hours at the interval edges', () => {
    // Interval (0:30, 2:00]: half of hour 0 overlaps.
    const { allocation } = poolAttribute(steps([[0.5, 100], [2, 90]]), [usage(0, 'alice', 2), usage(1, 'bob', 1)], null);
    expect(totals(allocation)).toEqual({ alice: 5, bob: 5 });
  });

  it('marks drops without proxy traffic as outside, and newer drops as pending', () => {
    const { allocation } = poolAttribute(steps([[0, 100], [2, 90], [5, 80]]), [usage(3, 'alice', 1)], t0 + 4 * hour);
    expect(totals(allocation)).toEqual({ [POOL_OUTSIDE]: 10, [POOL_PENDING]: 10 });
  });

  it('ignores refills, unknown spans and zero-usage rows', () => {
    const { allocation } = poolAttribute(steps([[0, 40], [1, 100], [2, null], [3, 90], [4, 80]]), [usage(3, 'alice', 0, 0), usage(3, 'bob', 1)], null);
    expect(totals(allocation)).toEqual({ bob: 10 });
  });

  it('merges accounts, totals a window and samples a rolling rate', () => {
    const left = poolAttribute(steps([[0, 100], [1, 90]]), [usage(0, 'alice', 1)], null).allocation;
    const right = poolAttribute(steps([[0, 100], [1, 70]]), [usage(0, 'alice', 1), usage(0, 'bob', 2)], null).allocation;
    const merged = mergePoolAllocations([left, right]);
    expect(Object.fromEntries(poolAllocationTotals(merged, t0, t0 + hour))).toEqual({ alice: 20, bob: 20 });
    const drain = poolAllocationDrain(merged, ['alice', 'bob'], t0, t0 + 3 * hour, 2 * hour);
    expect(drain.xs).toEqual([t0, t0 + hour, t0 + 2 * hour, t0 + 3 * hour]);
    expect(drain.series.get('alice')).toEqual([0, 10, 10, 0]);
  });

  it('parses the response without trusting invalid values', () => {
    const parsed = parsePoolKeyUsage({ generated_at: '', range_start: '', usage_through: 'bad', keys: [{ id: 'key-7', label: 'Alice' }], hours: [
      { hour: '2026-10-14T00:00:00Z', auth_index: 'a', key_id: 'key-7', requests: 1, tokens: 10, cost_usd: 0.5 },
      { hour: '2026-10-14T01:00:00Z', auth_index: 'a', key_id: 'key-7', requests: 1, tokens: -5 },
      { hour: 'bad', auth_index: 'a', key_id: 'key-7', requests: 1, tokens: 10 },
    ] });
    expect(parsed.usageThrough).toBeNull();
    expect(parsed.labels.get('key-7')).toBe('Alice');
    expect(parsed.byAccount.get('a')).toEqual([{ hour: t0, keyId: 'key-7', cost: 0.5, tokens: 10 }, { hour: t0 + hour, keyId: 'key-7', cost: null, tokens: 0 }]);
  });
});

describe('current-window attribution', () => {
  const week = 168 * hour;
  // Window A: Tue 0h..; drops 100->70 (alice) then reset; window B from 10h: first reading 90 (10 unattributed), then 90->60 (bob).
  const cycles: PoolCycle[] = [
    { start: t0, end: t0 + 10 * hour, reset: t0 + 10 * hour, windowMs: week, points: [] },
    { start: t0 + 10 * hour, end: t0 + week, reset: t0 + week, windowMs: week, points: [] },
  ];
  const accountSteps = steps([[0, 100], [3, 70], [10, null], [12, 90], [15, 60]]);
  const attributed = poolAttribute(accountSteps, [usage(1, 'alice', 2), usage(13, 'bob', 1)], null);

  it('records each drop with its shares', () => {
    expect(attributed.drops.map((drop) => [drop.at - t0, Object.fromEntries(drop.shares)])).toEqual([[3 * hour, { alice: 30 }], [15 * hour, { bob: 30 }]]);
  });

  it('restarts totals at each reset so a window never exceeds its capacity', () => {
    expect(Object.fromEntries(poolWindowUsed(cycles, attributed.drops, t0 + 5 * hour).used)).toEqual({ alice: 30 });
    const later = poolWindowUsed(cycles, attributed.drops, t0 + 20 * hour);
    expect(later.since).toBe(t0 + 10 * hour);
    expect(Object.fromEntries(later.used)).toEqual({ bob: 30 });
    expect(poolWindowUsed(cycles, attributed.drops, t0 + 2 * week).since).toBeNull();
  });

  it('builds bands that meet the remaining line, with quota before the first reading unattributed', () => {
    const bands = poolKeyBands([{ cycles, steps: accountSteps, drops: attributed.drops }], ['alice', 'bob'], t0, t0 + 20 * hour);
    // Step series: a value holds from its sample until the next one.
    const at = (time: number) => bands.xs.filter((x) => x <= t0 + time * hour).length - 1;
    expect(bands.remaining[at(5)]).toBe(70);
    expect(bands.bands.get('alice')![at(5)]).toBe(30);
    expect(bands.bands.get(POOL_UNATTRIBUTED)![at(5)]).toBe(0);
    // Unknown between the reset and the first reading of the new window.
    expect(bands.remaining[at(10)]).toBeNull();
    expect(bands.bands.get('alice')![at(10)]).toBeNull();
    expect(bands.remaining[at(20)]).toBe(60);
    expect(bands.bands.get('alice')![at(20)]).toBe(0);
    expect(bands.bands.get('bob')![at(20)]).toBe(30);
    expect(bands.bands.get(POOL_UNATTRIBUTED)![at(20)]).toBe(10);
  });
});

describe('quota used before the first reading of a window', () => {
  // Reset at 0h; Keeper first reads 99% at 2.5h, then 90% at 4h.
  const windowSteps = [{ t: t0, v: null, windowStart: true }, { t: t0 + 2.5 * hour, v: 99 }, { t: t0 + 4 * hour, v: 90 }];

  it('starts every window at 100% and attributes the gap to the keys active in it', () => {
    const { allocation, drops } = poolAttribute(windowSteps, [usage(2, 'sebastian', 60), usage(0, 'benja', 0.16)], null);
    // Gap (0h, 2.5h]: Benja's full hour 0 vs half of Sebastian's hour 2 (cost 30) -> nearly all Sebastian.
    expect(drops[0].at).toBe(t0 + 2.5 * hour);
    expect(drops[0].shares.get('sebastian')).toBeCloseTo(30 / 30.16);
    expect(totals(allocation)).toEqual({ sebastian: expect.closeTo(9 + 30 / 30.16, 6), benja: expect.closeTo(0.16 / 30.16, 6) });
  });

  it('marks the gap outside the proxy when nobody used the account then', () => {
    const { allocation } = poolAttribute(windowSteps, [usage(3, 'sebastian', 1)], null);
    expect(totals(allocation)).toEqual({ [POOL_OUTSIDE]: 1, sebastian: 9 });
  });

  it('leaves the bands with nothing unattributed once the window start is known', () => {
    const cycles: PoolCycle[] = [{ start: t0, end: t0 + 168 * hour, reset: t0 + 168 * hour, windowMs: 168 * hour, points: [] }];
    const { drops } = poolAttribute(windowSteps, [usage(2, 'sebastian', 60)], null);
    const bands = poolKeyBands([{ cycles, steps: windowSteps, drops }], ['sebastian'], t0, t0 + 5 * hour);
    expect(bands.remaining.at(-1)).toBe(90);
    expect(bands.bands.get('sebastian')!.at(-1)).toBeCloseTo(10);
    expect(bands.bands.get(POOL_UNATTRIBUTED)!.at(-1)).toBeCloseTo(0);
    // The line itself stays unknown until the first reading.
    expect(bands.remaining[0]).toBeNull();
  });
});
