import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchCodexQuotaHistory, fetchUsageIdentities, isCostsBusy } from '@/lib/api';
import type { CodexQuotaHistoryResponse, UsageIdentity } from '@/lib/types';
import { POOL_PROVIDERS, POOL_WINDOW_SECONDS, poolCyclesFromHistory, type PoolCycle, type PoolWindow } from './quotaPool';
import { fetchPoolEstimate, parsePoolEstimate, type PoolEstimate } from './quotaPoolKeys';

export interface PoolAccountHistory { id: string; label: string; provider: string; cycles: PoolCycle[] | null }
export type PoolHistoryState =
  | { status: 'loading'; accounts: PoolAccountHistory[] }
  | { status: 'ready'; accounts: PoolAccountHistory[] }
  | { status: 'error' | 'busy'; accounts: PoolAccountHistory[] };

export const QUOTA_POOL_REFRESH_MS = 5 * 60_000;
const CONCURRENCY = 4;

// Pool membership is every enabled, nondeleted credential of a supported
// provider, independent of the Credentials page, filter and sort.
export function poolMembers(identities: UsageIdentity[]) {
  return identities.flatMap((identity) => {
    const provider = identity.type?.trim().toLowerCase() ?? '';
    const authIndex = identity.identity?.trim() ?? '';
    if (identity.auth_type !== 1 || identity.is_deleted || identity.disabled || !authIndex || !(POOL_PROVIDERS as readonly string[]).includes(provider)) return [];
    return [{ id: authIndex, provider, label: identity.alias?.trim() || identity.displayName?.trim() || identity.name || authIndex }];
  });
}

// Reads one window through upstream's history endpoint. The role is a guess
// (weekly windows are usually secondary); if this account reports the wanted
// duration under another role, that role is read instead.
export async function fetchPoolAccountCycles(authIndex: string, window: PoolWindow, signal: AbortSignal): Promise<PoolCycle[]> {
  const seconds = POOL_WINDOW_SECONDS[window];
  let response: CodexQuotaHistoryResponse = await fetchCodexQuotaHistory(authIndex, { windowRole: window === 'short' ? 'primary' : 'secondary' }, signal);
  if (response.selected_window?.window_seconds !== seconds) {
    const match = response.windows.find((candidate) => candidate.window_seconds === seconds && candidate.window_role !== response.selected_window?.window_role);
    if (match) response = await fetchCodexQuotaHistory(authIndex, { windowRole: match.window_role }, signal);
  }
  return poolCyclesFromHistory(response, seconds);
}

class PoolAbort extends Error {}

// Reads start only once `enabled` (the section has scrolled into view).
export function useQuotaPoolHistory(window: PoolWindow, enabled: boolean, onAuthRequired?: () => void) {
  const [state, setState] = useState<PoolHistoryState>({ status: 'loading', accounts: [] });
  const controllerRef = useRef<AbortController | null>(null);
  const authRef = useRef(onAuthRequired);
  useEffect(() => { authRef.current = onAuthRequired; }, [onAuthRequired]);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState((previous) => ({ status: 'loading', accounts: previous.accounts }));
    const isAuthError = (error: unknown) => error instanceof ApiError && error.status === 401;
    try {
      const members = poolMembers((await fetchUsageIdentities(controller.signal)).identities ?? []);
      const accounts: PoolAccountHistory[] = members.map((member) => ({ ...member, cycles: null }));
      let next = 0;
      const worker = async () => {
        while (next < accounts.length) {
          const account = accounts[next++];
          try {
            account.cycles = await fetchPoolAccountCycles(account.id, window, controller.signal);
          } catch (error) {
            if (controller.signal.aborted) throw new PoolAbort();
            // Session and cost-recalculation failures apply to the whole pool;
            // any other failure leaves only this account unknown.
            if (isAuthError(error) || isCostsBusy(error)) throw error;
            account.cycles = null;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, accounts.length) }, worker));
      if (controllerRef.current === controller) setState({ status: 'ready', accounts });
    } catch (error) {
      if (error instanceof PoolAbort || controllerRef.current !== controller) return;
      if (controller.signal.aborted && !isAuthError(error) && !isCostsBusy(error)) return;
      controller.abort();
      if (isAuthError(error) && authRef.current) {
        authRef.current();
        return;
      }
      // Read failures clear previous data rather than presenting it as current.
      setState({ status: isCostsBusy(error) ? 'busy' : 'error', accounts: [] });
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [window]);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const poll = globalThis.setInterval(() => { if (!document.hidden) void load(); }, QUOTA_POOL_REFRESH_MS);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      globalThis.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [enabled, load]);

  return { state, reload: load };
}

export type PoolEstimateState = { status: 'idle' | 'loading' | 'error' | 'busy'; estimate: null } | { status: 'ready'; estimate: PoolEstimate };

// Per-key estimates are read only while the toggle is on, and again whenever
// the pool history reloads (`accounts` changes identity on every load). A
// reload for the same accounts keeps showing the previous result meanwhile.
export function useQuotaPoolEstimate(accounts: PoolAccountHistory[], enabled: boolean): PoolEstimateState {
  const [result, setResult] = useState<{ key: string; state: PoolEstimateState } | null>(null);
  const key = accounts.map((account) => account.id).join('\n');
  useEffect(() => {
    if (!enabled || key === '') return;
    const controller = new AbortController();
    fetchPoolEstimate(key.split('\n'), controller.signal)
      .then((response) => { if (!controller.signal.aborted) setResult({ key, state: { status: 'ready', estimate: parsePoolEstimate(response) } }); })
      .catch((error: unknown) => { if (!controller.signal.aborted) setResult({ key, state: { status: isCostsBusy(error) ? 'busy' : 'error', estimate: null } }); });
    return () => controller.abort();
  }, [enabled, key, accounts]);
  if (!enabled || key === '') return { status: 'idle', estimate: null };
  return result?.key === key ? result.state : { status: 'loading', estimate: null };
}
