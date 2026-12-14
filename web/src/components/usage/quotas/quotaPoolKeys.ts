import { ApiError, apiFetch, apiPath } from '@/lib/api';
import { poolValueAt, type PoolStep } from './quotaPool';

// Admin-only per-key estimates for weekly windows. The provider's readings are
// the measurement. The server converts every request's stored cost in each
// accounting interval into weekly points under one explicit convention;
// nothing here rescales an estimate to match the meter. Per credential window,
// settled measured drops are compared with the estimate cumulatively: the
// positive difference is Unexplained, a negative one is overestimation.

export const POOL_UNEXPLAINED = 'unexplained';
export const POOL_NOT_ESTIMATED = 'not_estimated';
export const POOL_PENDING = 'pending';

export type PoolStepStatus = 'estimated' | 'pending' | 'plan' | 'pre_cutover' | 'unpriced';
/** Not-estimated reasons, including windows the estimate response does not cover. */
export type PoolNotEstimatedReason = Exclude<PoolStepStatus, 'estimated' | 'pending'> | 'missing';

export interface PoolEstimateResponse {
  keys: { id: string; label: string }[];
  credentials: {
    auth_index: string;
    plan?: string;
    cycles: {
      window_started_at: string;
      effective_end: string;
      steps: {
        from_percent: number; to_percent: number; start: string; end: string; status: PoolStepStatus;
        keys: { key_id: string; requests: number; points?: number }[];
      }[];
    }[];
  }[];
}

export interface PoolEstimateStep { start: number; end: number; drop: number; status: PoolStepStatus; points: Map<string, number> }
export interface PoolEstimateCycle { start: number; end: number; steps: PoolEstimateStep[] }
export interface PoolEstimate {
  labels: Map<string, string>;
  byAccount: Map<string, { plan: string | null; cycles: PoolEstimateCycle[] }>;
}

export async function fetchPoolEstimate(authIndexes: string[], signal?: AbortSignal): Promise<PoolEstimateResponse> {
  const params = new URLSearchParams();
  for (const authIndex of authIndexes) params.append('auth_index', authIndex);
  params.set('days', '30');
  const response = await apiFetch(`${apiPath('/quota/pool/estimate')}?${params.toString()}`, { signal });
  if (!response.ok) {
    let message = `Failed to load quota estimates: ${response.status}`;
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

const time = (value: string) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function parsePoolEstimate(response: PoolEstimateResponse): PoolEstimate {
  const byAccount: PoolEstimate['byAccount'] = new Map();
  for (const credential of response.credentials) {
    const cycles = credential.cycles.flatMap((cycle) => {
      const start = time(cycle.window_started_at);
      const end = time(cycle.effective_end);
      if (start == null || end == null) return [];
      const steps = cycle.steps.flatMap((step) => {
        const stepStart = time(step.start);
        const stepEnd = time(step.end);
        if (stepStart == null || stepEnd == null) return [];
        const points = new Map<string, number>();
        for (const key of step.keys) {
          if (typeof key.points === 'number' && Number.isFinite(key.points) && key.points >= 0) points.set(key.key_id, key.points);
        }
        // Signed: a correction that raises the reading lowers the measured total.
        return [{ start: stepStart, end: stepEnd, drop: step.from_percent - step.to_percent, status: step.status, points }];
      });
      return [{ start, end, steps }];
    });
    byAccount.set(credential.auth_index, { plan: credential.plan ?? null, cycles });
  }
  return { labels: new Map(response.keys.map((key) => [key.id, key.label])), byAccount };
}

export interface PoolEstimateTotals {
  /** Measured points across the steps (provider readings). */
  measured: number;
  /** Estimated proxy points per key; never scaled to the meter. */
  keys: Map<string, number>;
  /** Settled measured drops not covered by the estimate, and estimate above them. */
  unexplained: number;
  over: number;
  /** Measured drops that cannot be estimated, by reason. */
  notEstimated: Map<PoolNotEstimatedReason, number>;
  /** Measured drops newer than ingested usage. */
  pending: number;
}

/** Totals over steps; the comparison is cumulative, never a sum of clipped per-step residuals. */
export function poolEstimateTotals(steps: PoolEstimateStep[]): PoolEstimateTotals {
  const totals: PoolEstimateTotals = { measured: 0, keys: new Map(), unexplained: 0, over: 0, notEstimated: new Map(), pending: 0 };
  let comparedDrop = 0;
  let estimated = 0;
  for (const step of steps) {
    totals.measured += step.drop;
    // Status decides the category; every estimated request counts, however small.
    if (step.status === 'pending') {
      totals.pending += step.drop;
    } else if (step.status !== 'estimated') {
      totals.notEstimated.set(step.status, (totals.notEstimated.get(step.status) ?? 0) + step.drop);
    } else {
      comparedDrop += step.drop;
      for (const [key, points] of step.points) {
        totals.keys.set(key, (totals.keys.get(key) ?? 0) + points);
        estimated += points;
      }
    }
  }
  totals.unexplained = Math.max(0, comparedDrop - estimated);
  totals.over = Math.max(0, estimated - comparedDrop);
  return totals;
}

/** Totals for the window containing `at`, from its reset up to `at`. */
export function poolWindowTotals(cycles: PoolEstimateCycle[], at: number): (PoolEstimateTotals & { since: number }) | null {
  const cycle = cycles.find((candidate) => candidate.start <= at && at < candidate.end);
  if (!cycle) return null;
  return { ...poolEstimateTotals(cycle.steps.filter((step) => step.end <= at)), since: cycle.start };
}

export function mergePoolTotals(list: PoolEstimateTotals[]): PoolEstimateTotals {
  const merged: PoolEstimateTotals = { measured: 0, keys: new Map(), unexplained: 0, over: 0, notEstimated: new Map(), pending: 0 };
  for (const totals of list) {
    merged.measured += totals.measured;
    merged.unexplained += totals.unexplained;
    merged.over += totals.over;
    merged.pending += totals.pending;
    for (const [key, value] of totals.keys) merged.keys.set(key, (merged.keys.get(key) ?? 0) + value);
    for (const [key, value] of totals.notEstimated) merged.notEstimated.set(key, (merged.notEstimated.get(key) ?? 0) + value);
  }
  return merged;
}

export interface PoolBandAccount { cycles: PoolEstimateCycle[]; steps: PoolStep[] }
export interface PoolBandSample { x: number; used: number | null; actual: PoolEstimateTotals | null; drawn: Map<string, number> }

const sumValues = (map: Map<unknown, number>) => [...map.values()].reduce((total, value) => total + value, 0);

/** A window without estimate data is measured but Not estimated, never Unexplained. */
export const missingTotals = (used: number): PoolEstimateTotals =>
  ({ measured: used, keys: new Map(), unexplained: 0, over: 0, notEstimated: new Map(used > 0 ? [['missing', used]] : []), pending: 0 });

/**
 * Drawing bounds for one credential window: pending and not-estimated parts
 * first, then key estimates capped at the window's own remaining measured
 * use; the rest of that window's measured use is its unexplained part.
 */
function fitWindow(used: number, totals: PoolEstimateTotals, keys: string[]): Map<string, number> {
  const fixed = totals.pending + sumValues(totals.notEstimated);
  const keyTotal = sumValues(totals.keys);
  const room = Math.max(0, used - fixed);
  const scale = keyTotal > room && keyTotal > 0 ? room / keyTotal : 1;
  const drawn = new Map<string, number>(keys.map((key) => [key, (totals.keys.get(key) ?? 0) * scale]));
  drawn.set(POOL_NOT_ESTIMATED, Math.max(0, sumValues(totals.notEstimated)));
  drawn.set(POOL_PENDING, Math.max(0, totals.pending));
  drawn.set(POOL_UNEXPLAINED, Math.max(0, used - fixed - keyTotal * scale));
  return drawn;
}

/**
 * Bands for the used area of each window. `actual` pools the estimates as
 * computed; `drawn` fits each credential window inside its own measured use
 * before pooling, so one account's overestimate never hides another's
 * unexplained use and bands never cross the recorded line.
 */
export function poolEstimateBands(accounts: PoolBandAccount[], keys: string[], from: number, to: number): PoolBandSample[] {
  const times = new Set<number>([from, to]);
  for (const account of accounts) {
    for (const step of account.steps) if (step.t > from && step.t < to) times.add(step.t);
    for (const cycle of account.cycles) {
      for (const edge of [cycle.start, cycle.end]) if (edge > from && edge < to) times.add(edge);
      for (const step of cycle.steps) if (step.end > from && step.end < to) times.add(step.end);
    }
  }
  return [...times].sort((left, right) => left - right).map((x) => {
    let used: number | null = 0;
    const parts: PoolEstimateTotals[] = [];
    const drawn = new Map<string, number>();
    for (const account of accounts) {
      const value = poolValueAt(account.steps, x);
      if (value == null || used == null) { used = null; continue; }
      used += 100 - value;
      const totals = poolWindowTotals(account.cycles, x) ?? missingTotals(100 - value);
      parts.push(totals);
      for (const [key, part] of fitWindow(100 - value, totals, keys)) drawn.set(key, (drawn.get(key) ?? 0) + part);
    }
    if (used == null) return { x, used: null, actual: null, drawn: new Map() };
    return { x, used, actual: mergePoolTotals(parts), drawn };
  });
}
