import { ApiError, apiFetch, apiPath } from '@/lib/api';
import { poolValueAt, type PoolCycle, type PoolStep } from './quotaPool';

// Admin-only attribution of recorded quota drops to API keys. Request usage per
// key is exact (hourly rollup); the split of each quota drop is an estimate:
// a drop observed at t1 after the previous value was first seen at t0 is shared
// by the keys' cost (or tokens, when any price is missing) in (t0, t1].

export const POOL_OUTSIDE = 'outside';
export const POOL_PENDING = 'pending';
const hour = 3_600_000;

export interface PoolKeyUsageResponse {
  generated_at: string;
  range_start: string;
  usage_through?: string;
  keys: { id: string; label: string; deleted?: boolean }[];
  hours: { hour: string; auth_index: string; key_id: string; requests: number; tokens: number; cost_usd?: number }[];
}

export interface PoolKeyHour { hour: number; keyId: string; cost: number | null; tokens: number }
export interface PoolKeyUsage { labels: Map<string, string>; byAccount: Map<string, PoolKeyHour[]>; usageThrough: number | null }
/** Quota percentage points allocated per hour start, per key (or outside/pending). */
export type PoolAllocation = Map<number, Map<string, number>>;
/** One recorded drop at the time it was first seen, split by key. */
export interface PoolDrop { at: number; shares: Map<string, number> }
export const POOL_UNATTRIBUTED = 'unattributed';

export async function fetchPoolKeyUsage(authIndexes: string[], signal?: AbortSignal): Promise<PoolKeyUsageResponse> {
  const params = new URLSearchParams();
  for (const authIndex of authIndexes) params.append('auth_index', authIndex);
  params.set('days', '30');
  const response = await apiFetch(`${apiPath('/quota/pool/key-usage')}?${params.toString()}`, { signal });
  if (!response.ok) {
    let message = `Failed to load quota usage by API key: ${response.status}`;
    let code: string | undefined;
    try {
      const payload = await response.json() as { error?: string; message?: string; code?: string };
      message = payload.error ?? payload.message ?? message;
      code = payload.code;
    } catch {
      // Keep the fallback message for non-JSON errors.
    }
    throw new ApiError(message, response.status, code);
  }
  return response.json();
}

export function parsePoolKeyUsage(response: PoolKeyUsageResponse): PoolKeyUsage {
  const byAccount = new Map<string, PoolKeyHour[]>();
  for (const row of response.hours) {
    const at = Date.parse(row.hour);
    if (!Number.isFinite(at)) continue;
    const cost = typeof row.cost_usd === 'number' && Number.isFinite(row.cost_usd) && row.cost_usd >= 0 ? row.cost_usd : null;
    const list = byAccount.get(row.auth_index) ?? [];
    list.push({ hour: at, keyId: row.key_id, cost, tokens: Math.max(0, row.tokens || 0) });
    byAccount.set(row.auth_index, list);
  }
  const through = Date.parse(response.usage_through ?? '');
  return { labels: new Map(response.keys.map((key) => [key.id, key.label])), byAccount, usageThrough: Number.isFinite(through) ? through : null };
}

export function poolAttribute(steps: PoolStep[], usage: PoolKeyHour[], usageThrough: number | null): { allocation: PoolAllocation; drops: PoolDrop[]; tokenWeighted: number } {
  const byHour = new Map<number, PoolKeyHour[]>();
  for (const row of usage) byHour.set(row.hour, [...(byHour.get(row.hour) ?? []), row]);
  const allocation: PoolAllocation = new Map();
  const drops: PoolDrop[] = [];
  let shares = new Map<string, number>();
  const add = (at: number, key: string, value: number) => {
    if (!(value > 0)) return;
    const bucket = allocation.get(at) ?? new Map<string, number>();
    bucket.set(key, (bucket.get(key) ?? 0) + value);
    allocation.set(at, bucket);
    shares.set(key, (shares.get(key) ?? 0) + value);
  };
  let tokenWeighted = 0;
  let previous: PoolStep | null = null;
  for (const step of steps) {
    // A window's start is 100% by definition, so quota used before Keeper's
    // first reading in that window is attributed like any other drop.
    const value = step.v ?? (step.windowStart ? 100 : null);
    if (value == null) { previous = null; continue; }
    if (step.v == null) { previous = { ...step, v: value }; continue; }
    if (previous?.v != null && step.v < previous.v && step.t > previous.t) {
      const drop = previous.v - step.v;
      const from = previous.t;
      const to = step.t;
      shares = new Map<string, number>();
      drops.push({ at: to, shares });
      if (usageThrough != null && to > usageThrough) {
        // Usage for this drop is not in the rollup yet.
        add(Math.floor(to / hour) * hour, POOL_PENDING, drop);
      } else {
        const hours: { at: number; share: number }[] = [];
        for (let at = Math.floor(from / hour) * hour; at < to; at += hour) {
          const overlap = Math.min(to, at + hour) - Math.max(from, at);
          if (overlap > 0) hours.push({ at, share: overlap / hour });
        }
        const entries = hours.flatMap(({ at, share }) => (byHour.get(at) ?? []).filter((row) => row.tokens > 0 || (row.cost ?? 0) > 0).map((row) => ({ at, share, row })));
        const useCost = entries.length > 0 && entries.every((entry) => entry.row.cost != null);
        if (entries.length > 0 && !useCost) tokenWeighted += drop;
        const weight = (entry: (typeof entries)[number]) => (useCost ? entry.row.cost! : entry.row.tokens) * entry.share;
        const total = entries.reduce((sum, entry) => sum + weight(entry), 0);
        if (total > 0) {
          for (const entry of entries) add(entry.at, entry.row.keyId, drop * weight(entry) / total);
        } else {
          // No proxy traffic while this quota was used.
          const span = hours.reduce((sum, item) => sum + item.share, 0);
          for (const item of hours) add(item.at, POOL_OUTSIDE, drop * item.share / span);
        }
      }
    }
    previous = step;
  }
  return { allocation, drops, tokenWeighted };
}

/** Points used per key in the account's window containing `at`, up to `at`. */
export function poolWindowUsed(cycles: PoolCycle[], drops: PoolDrop[], at: number): { since: number | null; used: Map<string, number> } {
  const used = new Map<string, number>();
  const cycle = cycles.find((candidate) => candidate.start <= at && at < candidate.end);
  if (!cycle) return { since: null, used };
  for (const drop of drops) {
    if (drop.at <= cycle.start || drop.at > at) continue;
    for (const [key, value] of drop.shares) used.set(key, (used.get(key) ?? 0) + value);
  }
  return { since: cycle.start, used };
}

export interface PoolBandAccount { cycles: PoolCycle[]; steps: PoolStep[]; drops: PoolDrop[] }

/**
 * Quota used in each account's current window, per key, summed over accounts.
 * Unattributed is the rest of the used quota (drops before Keeper's first
 * reading in a window), so the bands always meet the remaining line. Samples
 * are null where any account is unknown.
 */
export function poolKeyBands(accounts: PoolBandAccount[], keys: string[], from: number, to: number) {
  const times = new Set<number>([from, to]);
  for (const account of accounts) {
    for (const drop of account.drops) if (drop.at > from && drop.at < to) times.add(drop.at);
    for (const step of account.steps) if (step.t > from && step.t < to) times.add(step.t);
    for (const cycle of account.cycles) for (const edge of [cycle.start, cycle.end]) if (edge > from && edge < to) times.add(edge);
  }
  const xs = [...times].sort((left, right) => left - right).filter((x) => x <= to);
  const bands = new Map<string, (number | null)[]>([...keys, POOL_UNATTRIBUTED].map((key) => [key, []]));
  const remaining: (number | null)[] = [];
  for (const x of xs) {
    let total: number | null = 0;
    const used = new Map<string, number>();
    let residual = 0;
    for (const account of accounts) {
      const value = poolValueAt(account.steps, x);
      if (value == null || total == null) { total = null; continue; }
      total += value;
      const window = poolWindowUsed(account.cycles, account.drops, x).used;
      let attributed = 0;
      for (const [key, points] of window) { used.set(key, (used.get(key) ?? 0) + points); attributed += points; }
      residual += Math.max(0, 100 - value - attributed);
    }
    remaining.push(total);
    for (const key of keys) bands.get(key)!.push(total == null ? null : used.get(key) ?? 0);
    bands.get(POOL_UNATTRIBUTED)!.push(total == null ? null : residual);
  }
  return { xs, bands, remaining };
}

export function mergePoolAllocations(allocations: PoolAllocation[]): PoolAllocation {
  const merged: PoolAllocation = new Map();
  for (const allocation of allocations) {
    for (const [at, keys] of allocation) {
      const bucket = merged.get(at) ?? new Map<string, number>();
      for (const [key, value] of keys) bucket.set(key, (bucket.get(key) ?? 0) + value);
      merged.set(at, bucket);
    }
  }
  return merged;
}

/** Points per key for hours starting in [from, to). */
export function poolAllocationTotals(allocation: PoolAllocation, from: number, to: number): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [at, keys] of allocation) {
    if (at < Math.floor(from / hour) * hour || at >= to) continue;
    for (const [key, value] of keys) totals.set(key, (totals.get(key) ?? 0) + value);
  }
  return totals;
}

/** Rolling consumption rate (points per hour) per key, sampled at hour boundaries. */
export function poolAllocationDrain(allocation: PoolAllocation, keys: string[], from: number, to: number, windowMs: number) {
  const xs: number[] = [];
  for (let x = Math.ceil(from / hour) * hour; x < to; x += hour) xs.push(x);
  if (to > from) xs.push(to);
  const windowHours = windowMs / hour;
  const series = new Map(keys.map((key) => [key, xs.map((x) => {
    let sum = 0;
    for (let at = Math.floor((x - windowMs) / hour) * hour; at < x; at += hour) {
      const value = allocation.get(at)?.get(key);
      if (value == null) continue;
      // Partial overlap of the first hour is prorated.
      const share = (Math.min(x, at + hour) - Math.max(x - windowMs, at)) / hour;
      sum += value * Math.max(0, Math.min(1, share));
    }
    return sum / windowHours;
  })]));
  return { xs, series };
}
