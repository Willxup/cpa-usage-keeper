import { describe, expect, it } from 'vitest';
import {
  POOL_OUTSIDE, POOL_PENDING, mergePoolAllocations, parsePoolKeyUsage, poolAllocationDrain, poolAllocationTotals, poolAttribute,
} from '@/components/usage/quotas/quotaPoolKeys';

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
