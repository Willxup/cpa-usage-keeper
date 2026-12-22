import type { CodexQuotaHistoryResponse } from '@/lib/types';

// Pure admin pool math over upstream's read-only quota history. Each account
// counts as 100%; plans are not weighted and unknown values are never summed.

export type PoolWindow = 'weekly' | 'short';
export const POOL_WINDOW_SECONDS: Record<PoolWindow, number> = { weekly: 604_800, short: 18_000 };
export const POOL_PROVIDERS = ['claude', 'codex'] as const;
export const POOL_BURN_HOURS = [1, 3, 6, 24, 72] as const;
export const POOL_USAGE_MULTIPLIERS = [0.5, 1, 1.5, 2] as const;
const minute = 60_000;
const hour = 3_600_000;

export interface PoolPoint { t: number; v: number }
export interface PoolCycle { start: number; end: number; reset: number; windowMs: number; points: PoolPoint[] }
// windowStart marks a window's first step: its value may be unknown for the
// line, but every window starts at 100% at its reset.
export interface PoolStep { t: number; v: number | null; assumed?: boolean; windowStart?: boolean }
export interface PoolSample { x: number; y: number | null; assumed?: boolean }
export interface PoolRefill { x: number; delta: number }

const parseTime = (value?: string | null) => {
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
};
const validPercent = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

// Recorded steps come from persisted integer segments: the first segment, then
// each observed drop at the time the lower value was first seen.
export function poolCyclesFromHistory(response: Pick<CodexQuotaHistoryResponse, 'cycles'>, windowSeconds: number): PoolCycle[] {
  return response.cycles.filter((cycle) => cycle.window_seconds === windowSeconds).flatMap((cycle) => {
    const start = parseTime(cycle.effective_started_at) ?? parseTime(cycle.window_started_at);
    const reset = parseTime(cycle.reset_at);
    const end = parseTime(cycle.effective_ended_at) ?? reset;
    if (start == null || reset == null || end == null || end <= start) return [];
    const transitions = [...cycle.transitions].sort((left, right) => (parseTime(left.interval_ended_at) ?? 0) - (parseTime(right.interval_ended_at) ?? 0));
    const points: PoolPoint[] = [];
    const firstAt = parseTime(transitions[0]?.interval_started_at) ?? parseTime(cycle.first_observed_at);
    if (firstAt != null && validPercent(cycle.first_remaining_percent)) points.push({ t: firstAt, v: cycle.first_remaining_percent });
    for (const transition of transitions) {
      const at = parseTime(transition.interval_ended_at);
      if (at != null && validPercent(transition.to_remaining_percent)) points.push({ t: at, v: transition.to_remaining_percent });
    }
    points.sort((left, right) => left.t - right.t);
    return [{ start, end, reset, windowMs: windowSeconds * 1000, points }];
  }).sort((left, right) => left.start - right.start);
}

// A step holds its value until the next step. Before a cycle's first
// observation the value is unknown unless that observation was still 100%
// (remaining never rises within a cycle). Providers can report a new window
// seconds before its nominal start; a 100% reading then holds from the start. After a reset with no newer cycle the
// account is assumed full for one window, then becomes unknown again.
export function poolAccountSteps(cycles: PoolCycle[]): PoolStep[] {
  const steps: PoolStep[] = [];
  const push = (step: PoolStep) => {
    while (steps.length > 0 && steps[steps.length - 1].t >= step.t) steps.pop();
    steps.push(step);
  };
  cycles.forEach((cycle, index) => {
    const inside = cycle.points.filter((point) => point.t >= cycle.start && point.t < cycle.end);
    const first = cycle.points.filter((point) => point.t < cycle.start).at(-1) ?? inside[0];
    push({ t: cycle.start, v: first?.v === 100 ? 100 : null, windowStart: true });
    for (const point of inside) push({ t: point.t, v: point.v });
    const next = cycles[index + 1];
    if (!next || next.start > cycle.end) {
      push({ t: cycle.end, v: 100, assumed: true });
      push({ t: cycle.end + cycle.windowMs, v: null });
    }
  });
  return steps;
}

export function poolStepAt(steps: PoolStep[], at: number): PoolStep | null {
  let found: PoolStep | null = null;
  for (const step of steps) {
    if (step.t > at) break;
    found = step;
  }
  return found;
}

export const poolValueAt = (steps: PoolStep[], at: number) => poolStepAt(steps, at)?.v ?? null;

// Keeps the step in force at `from` plus later steps through `to`.
export function poolClipSteps(steps: PoolStep[], from: number, to: number): PoolStep[] {
  const clipped: PoolStep[] = [];
  for (const step of steps) {
    if (step.t <= from) clipped[0] = step;
    else if (step.t <= to) clipped.push(step);
    else break;
  }
  return clipped;
}

// Pool samples are null wherever any member is unknown.
export function poolRecordedSeries(accounts: PoolStep[][], from: number, to: number): PoolSample[] {
  if (accounts.length === 0 || to <= from) return [];
  const times = new Set<number>([from]);
  for (const steps of accounts) for (const step of steps) if (step.t > from && step.t < to) times.add(step.t);
  // One forward sweep: each account cursor only advances.
  const cursors = accounts.map(() => -1);
  const samples: PoolSample[] = [];
  for (const x of [...times].sort((left, right) => left - right)) {
    let y: number | null = 0;
    let assumed = false;
    accounts.forEach((steps, index) => {
      while (cursors[index] + 1 < steps.length && steps[cursors[index] + 1].t <= x) cursors[index]++;
      const step = steps[cursors[index]];
      if (y == null || step?.v == null) { y = null; return; }
      y += step.v;
      assumed ||= step.assumed === true;
    });
    // Hold the last known value up to a gap; the stepped line ends at its last point.
    const previous = samples.at(-1);
    if (y == null && previous?.y != null) samples.push({ x, y: previous.y, assumed: false });
    samples.push({ x, y, assumed });
  }
  const last = samples[samples.length - 1];
  samples.push({ x: to, y: last.y, assumed: last.assumed });
  return samples;
}

export function poolRefills(samples: PoolSample[]): PoolRefill[] {
  const refills: PoolRefill[] = [];
  for (let index = 1; index < samples.length; index++) {
    const before = samples[index - 1].y;
    const after = samples[index].y;
    if (before != null && after != null && after > before) refills.push({ x: samples[index].x, delta: after - before });
  }
  return refills;
}

// Percentage points consumed per hour over [at - window, at]. Increases are
// refills and never offset consumption. Unknown when the account is unknown now.
export function poolAccountBurn(steps: PoolStep[], at: number, windowMs: number): number | null {
  if (poolValueAt(steps, at) == null || windowMs <= 0) return null;
  const from = at - windowMs;
  let previous = poolValueAt(steps, from);
  let drop = 0;
  for (const step of steps) {
    if (step.t <= from) continue;
    if (step.t > at) break;
    if (step.v != null && previous != null && step.v < previous) drop += previous - step.v;
    previous = step.v;
  }
  return drop / (windowMs / hour);
}

export function poolRecordedDrain(accounts: PoolStep[][], from: number, to: number, windowMs: number, samples = 240): PoolSample[] {
  if (accounts.length === 0 || to <= from) return [];
  const step = Math.max(minute, (to - from) / samples);
  const result: PoolSample[] = [];
  for (let x = from; x <= to; x += step) result.push({ x, y: sumKnown(accounts.map((steps) => poolAccountBurn(steps, x, windowMs))) });
  if (result[result.length - 1]?.x !== to) result.push({ x: to, y: sumKnown(accounts.map((steps) => poolAccountBurn(steps, to, windowMs))) });
  return result;
}

function sumKnown(values: (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value == null) return null;
    total += value;
  }
  return total;
}

export interface PoolProjectionAccount { id: string; value: number; rate: number; reset: number | null; windowMs: number }
export interface PoolProjection {
  remaining: PoolSample[];
  drain: PoolSample[];
  refills: PoolRefill[];
  poolEmpty: number | null;
  firstEmpty: { id: string; at: number } | null;
  nextReset: { at: number; delta: number } | null;
}

// Projects the pooled demand (sum of recent per-account burn times the
// multiplier). Demand is split by recent burn among accounts with quota left,
// so traffic shifts to the others when one empties. A known reset refills the
// account to 100% and repeats every window; an account without a pending reset
// starts a new window when it is first drained.
export function projectPool(accounts: PoolProjectionAccount[], now: number, horizon: number, multiplier: number, maxSteps = 720): PoolProjection {
  const projection: PoolProjection = { remaining: [], drain: [], refills: [], poolEmpty: null, firstEmpty: null, nextReset: null };
  if (accounts.length === 0 || !(horizon > now) || !Number.isFinite(multiplier) || multiplier < 0) return projection;
  const state = accounts.map((account) => ({ ...account, value: Math.max(0, Math.min(100, account.value)), reset: account.reset != null && account.reset > now ? account.reset : null }));
  const demand = state.reduce((total, account) => total + Math.max(0, account.rate), 0) * multiplier;
  const total = () => state.reduce((sum, account) => sum + account.value, 0);
  const emptyAt = new Map<string, number>();
  for (const account of state) if (account.value <= 0) emptyAt.set(account.id, now);
  if (total() <= 0) projection.poolEmpty = now;
  // Until the first reset the pool drains as one, so its empty time is exact;
  // the stepped simulation below would round it up, possibly past the reset.
  const firstReset = Math.min(...state.map((account) => account.reset ?? now + account.windowMs));
  const drainedAt = now + total() / demand * hour;
  if (drainedAt < Math.min(firstReset, horizon)) projection.poolEmpty ??= drainedAt;
  projection.remaining.push({ x: now, y: total() });
  const grid = Math.max(minute, (horizon - now) / maxSteps);
  let at = now;
  let nextGrid = now + grid;
  for (let guard = 0; at < horizon && guard < maxSteps * 4; guard++) {
    const nextReset = state.reduce((earliest, account) => account.reset != null && account.reset > at ? Math.min(earliest, account.reset) : earliest, Infinity);
    const until = Math.min(nextGrid, nextReset, horizon);
    if (until >= nextGrid) nextGrid += grid;
    const hours = (until - at) / hour;
    const before = total();
    const active = state.filter((account) => account.value > 0);
    const weightTotal = active.reduce((sum, account) => sum + Math.max(0, account.rate), 0);
    let consumed = 0;
    for (const account of active) {
      const share = demand * hours * (weightTotal > 0 ? Math.max(0, account.rate) / weightTotal : 1 / active.length);
      if (share <= 0) continue;
      if (account.reset == null) account.reset = at + account.windowMs;
      const take = Math.min(account.value, share);
      if (take >= account.value && !emptyAt.has(account.id)) emptyAt.set(account.id, at + (until - at) * account.value / share);
      account.value -= take;
      consumed += take;
    }
    projection.drain.push({ x: at, y: hours > 0 ? consumed / hours : 0 }, { x: until, y: hours > 0 ? consumed / hours : 0 });
    if (projection.poolEmpty == null && before > 0 && consumed >= before - 1e-9) projection.poolEmpty = at + (until - at) * before / consumed;
    at = until;
    const emptied = total();
    let delta = 0;
    for (const account of state) {
      if (account.reset == null || account.reset > at) continue;
      delta += 100 - account.value;
      account.value = 100;
      account.reset += account.windowMs;
      emptyAt.delete(account.id);
    }
    projection.remaining.push({ x: at, y: emptied });
    if (at < horizon && state.some((account) => account.reset != null && account.reset - account.windowMs === at)) {
      projection.nextReset ??= { at, delta };
      if (delta > 0) {
        projection.refills.push({ x: at, delta });
        projection.remaining.push({ x: at, y: total() });
      }
    }
    if (projection.firstEmpty == null && emptyAt.size > 0) {
      const [id, when] = [...emptyAt.entries()].sort((left, right) => left[1] - right[1])[0];
      projection.firstEmpty = { id, at: when };
    }
  }
  return projection;
}

/** Earliest start among the accounts' current windows (start <= now < end); null when none is known. */
export function poolWindowAnchor(cycleSets: (PoolCycle[] | null | undefined)[], now: number): number | null {
  let anchor: number | null = null;
  for (const cycles of cycleSets) {
    const current = cycles?.find((cycle) => cycle.start <= now && now < cycle.end);
    if (current && (anchor == null || current.start < anchor)) anchor = current.start;
  }
  return anchor;
}

// Rolling ranges keep Now near the left so most of the view is projection:
// weekly shows 3 past and 11 future local days; five-hour shows 6 + 18 hours.
// The default view always reaches back to `anchor`, the earliest current
// window start, so each window is visible since its reset.
export function poolRange(now: number, window: PoolWindow, offset: number, anchor: number | null = null) {
  if (window === 'weekly') {
    const today = new Date(now);
    const fallback = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3);
    const base = anchor != null && anchor < fallback.getTime() ? new Date(anchor) : fallback;
    // Construct each midnight independently so DST days keep local midnights.
    const ticks = Array.from({ length: 15 }, (_, index) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset * 14 + index).getTime());
    return { start: ticks[0], end: ticks[14], ticks };
  }
  const fallback = Math.floor(now / hour) * hour - 6 * hour;
  const start = (anchor != null && anchor < fallback ? Math.floor(anchor / hour) * hour : fallback) + offset * 24 * hour;
  return { start, end: start + 24 * hour, ticks: Array.from({ length: 9 }, (_, index) => start + index * 3 * hour) };
}

// Offsets keep the view inside the 30-day recorded range and a bounded projection.
export const POOL_OFFSET_LIMITS: Record<PoolWindow, { min: number; max: number }> = { weekly: { min: -2, max: 2 }, short: { min: -29, max: 13 } };
// Weekly use comes in bursts, so a three-day average forecasts it best;
// five-hour windows follow the last hour.
export const POOL_DEFAULT_BURN_HOURS: Record<PoolWindow, number> = { weekly: 72, short: 1 };

export function poolHorizon(now: number, window: PoolWindow, rangeEnd: number) {
  return Math.min(now + 45 * 24 * hour, Math.max(rangeEnd, now + (window === 'weekly' ? 14 * 24 : 48) * hour));
}

export function formatPoolDuration(ms: number) {
  const minutes = Math.max(0, Math.round(ms / minute));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}
