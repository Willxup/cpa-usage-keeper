import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchUsageSessions, isCostsBusy } from '@/lib/api';
import type { UsageRangeRequest, UsageSession } from '@/lib/types';

type SessionState = {
  scope: string;
  sessions: UsageSession[];
  totalCount: number;
  hasMore: boolean;
  cursor?: string;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  loadMoreError: string;
  lastUpdated: string | null;
};
const emptyState = (scope: string): SessionState => ({ scope, sessions: [], totalCount: 0, hasMore: false, loaded: false, loading: false, loadingMore: false, error: '', loadMoreError: '', lastUpdated: null });

export function useRequestSessions({ enabled, request, apiKeyId, importVersion, onAuthRequired, onRangeBoundsConflict }: {
  enabled: boolean;
  request: UsageRangeRequest;
  apiKeyId?: string;
  importVersion?: number;
  onAuthRequired?: () => void;
  onRangeBoundsConflict?: (error: unknown) => boolean;
}) {
  const scope = JSON.stringify([request.range, request.unit, request.start, request.end, apiKeyId, importVersion]);
  const [state, setState] = useState(() => emptyState(scope));
  const stateRef = useRef(state);
  stateRef.current = state;
  const contextRef = useRef({ scope, enabled, request, apiKeyId, onAuthRequired, onRangeBoundsConflict });
  contextRef.current = { scope, enabled, request, apiKeyId, onAuthRequired, onRangeBoundsConflict };
  const activeRef = useRef<{ controller: AbortController; append: boolean } | null>(null);
  const cancel = useCallback(() => { activeRef.current?.controller.abort(); activeRef.current = null; }, []);

  const load = useCallback(async (append: boolean) => {
    const context = contextRef.current;
    if (!context.enabled) return;
    const current = stateRef.current.scope === context.scope ? stateRef.current : emptyState(context.scope);
    if (append && (!current.hasMore || !current.cursor || activeRef.current)) return;
    if (!append && activeRef.current && !activeRef.current.append) return;
    cancel();
    const controller = new AbortController();
    activeRef.current = { controller, append };
    setState((previous) => ({ ...(previous.scope === context.scope ? previous : emptyState(context.scope)), loading: !append, loadingMore: append, error: append ? previous.error : '', loadMoreError: '' }));
    const isCurrent = () => !controller.signal.aborted && contextRef.current.scope === context.scope && contextRef.current.enabled && activeRef.current?.controller === controller;
    try {
      const page = await fetchUsageSessions(context.request, { apiKeyId: context.apiKeyId, cursor: append ? current.cursor : undefined, signal: controller.signal });
      if (!isCurrent()) return;
      setState((previous) => {
        // 续页只追加首次出现的身份，不排序旧行；失败前不推进游标。
        const sessions = append ? [...previous.sessions] : [];
        const seen = new Set(sessions.map((row) => row.id));
        for (const row of page.sessions) if (!seen.has(row.id)) { sessions.push(row); seen.add(row.id); }
        return { scope: context.scope, sessions, totalCount: append ? previous.totalCount : page.total_count, hasMore: page.has_more, cursor: page.next_cursor, loaded: true,
          loading: false, loadingMore: false, error: '', loadMoreError: '', lastUpdated: append ? previous.lastUpdated : page.data_time };
      });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiError && error.status === 401) contextRef.current.onAuthRequired?.();
      const handled = contextRef.current.onRangeBoundsConflict?.(error);
      const message = handled ? '' : isCostsBusy(error) ? 'COSTS_BUSY' : error instanceof Error ? error.message : String(error);
      setState((previous) => ({ ...previous, loading: false, loadingMore: false, error: append ? previous.error : message, loadMoreError: append ? message : '' }));
    } finally {
      if (activeRef.current?.controller === controller) activeRef.current = null;
    }
  }, [cancel]);

  useEffect(() => {
    cancel();
    let current = stateRef.current;
    if (current.scope !== scope) current = emptyState(scope);
    else current = { ...current, loading: false, loadingMore: false };
    stateRef.current = current;
    setState(current);
    if (enabled && !current.loaded) void load(false);
    return cancel;
  }, [enabled, scope, cancel, load]);

  // 筛选变化的第一次 render 即隐藏旧范围，不等 effect 才清空。
  const visible = state.scope === scope ? state : emptyState(scope);
  const refresh = useCallback(() => load(false), [load]);
  const loadMore = useCallback(() => load(true), [load]);
  return { ...visible, loading: enabled && (!visible.loaded && !visible.error || visible.loading), refresh, loadMore };
}
