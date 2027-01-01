import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchUsageEvents, isCostsBusy, openUsageEventsLive, type FetchUsageEventsOptions } from '@/lib/api';
import type { UsageEvent, UsageEventsResponse, UsageRangeRequest } from '@/lib/types';
import { readRequestEventsSSE, type RequestEventsSSEFrame } from './requestEventsSSE';

const FLUSH_INTERVAL_MS = 250;
const HANDSHAKE_TIMEOUT_MS = 8_000;
const INACTIVE_TIMEOUT_MS = 45_000;
const HANDSHAKE_COOLDOWN_MS = 60_000;
const MAX_HANDSHAKE_COOLDOWN_MS = 600_000;
const CURSOR_STALE_RESYNC_MS = 5 * 60 * 1000;
const MAX_RETRY_BACKOFF_MS = 30_000;

type Bounds = { range_start: string; range_end: string; end_exclusive: boolean };
type BaselineJobKind = 'initial' | 'refresh' | 'restore' | 'resync';
type BaselineJob = {
  id: number;
  kind: BaselineJobKind;
  refreshToken?: object;
  // 记录手动 refresh() 发起前的业务模式，避免刷新中止或终态失败时把深历史阅读列表误置为 latest。
  fallbackMode?: 'latest' | 'reading';
};
type FeedState = {
  scope: string;
  scopeGen: number;
  events: UsageEvent[];
  totalCount: number;
  historyCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  autoLoadMore: boolean;
  error: string;
  // 实时通道的费用状态独立于 HTTP 首屏和续页，恢复后不能吞掉其他错误。
  liveCostsBusy: boolean;
  loadMoreError: string;
  mode: 'latest' | 'reading' | 'restoring' | 'refreshing';
  atTop: boolean;
  bounds: Bounds | null;
  mayHaveMore: boolean;
  hasBaseline: boolean;
  liveCursor: string | null;
  liveCursorUpdatedAt: number;
  baselineJob: BaselineJob | null;
  needsResync: boolean;
  sseUnsupported: boolean;
  sseConnectToken: number;
};
type FeedOptions = {
  enabled: boolean;
  request: UsageRangeRequest;
  options: FetchUsageEventsOptions;
  onAuthRequired?: () => void;
  onRangeBoundsConflict?: (error: unknown) => boolean;
};

const emptyState = (
  scope: string,
  scopeGen: number,
  sseUnsupported = false,
  baselineJob: BaselineJob | null = null,
): FeedState => ({
  scope,
  scopeGen,
  events: [],
  totalCount: 0,
  historyCursor: null,
  loading: true,
  loadingMore: false,
  autoLoadMore: true,
  error: '',
  liveCostsBusy: false,
  loadMoreError: '',
  mode: 'refreshing',
  atTop: true,
  bounds: null,
  mayHaveMore: false,
  hasBaseline: false,
  liveCursor: null,
  liveCursorUpdatedAt: 0,
  baselineJob,
  needsResync: false,
  sseUnsupported,
  sseConnectToken: 0,
});

// 时间戳按 SQLite 的存储文本比较，ID 始终以十进制字符串比较，不能经过 Date 或 Number。
function compareIDs(left: string, right: string): number {
  const a = left.replace(/^0+/, '') || '0';
  const b = right.replace(/^0+/, '') || '0';
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

export function mergeRequestEvents(current: readonly UsageEvent[], incoming: readonly UsageEvent[]): UsageEvent[] {
  const seen = new Set(current.map((event) => event.id));
  const merged = [...current];
  for (const event of incoming) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    merged.push(event);
  }
  return merged.sort((a, b) => (
    a.timestamp === b.timestamp ? compareIDs(b.id!, a.id!) : a.timestamp < b.timestamp ? 1 : -1
  ));
}

function appendHistory(current: readonly UsageEvent[], incoming: readonly UsageEvent[]): UsageEvent[] {
  const seen = new Set(current.map((event) => event.id));
  const result = [...current];
  for (const event of incoming) {
    if (!seen.has(event.id)) {
      seen.add(event.id);
      result.push(event);
    }
  }
  return result;
}

function eventCursor(event: UsageEvent): string {
  return btoa(`${event.timestamp}|${event.id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function insideBounds(event: UsageEvent, bounds: Bounds): boolean {
  return event.timestamp >= bounds.range_start && (bounds.end_exclusive ? event.timestamp < bounds.range_end : event.timestamp <= bounds.range_end);
}

// 窗口边界保持单调前进，避免迟到或夏令时回拨文本边界倒拨导致画面抖动。
function advanceBounds(current: Bounds | null, next: Bounds | null): Bounds | null {
  if (!next) return current;
  if (!current) return next;
  if (next.range_end < current.range_end || next.range_start < current.range_start) {
    return current;
  }
  return next;
}

function readOptionalBounds(response: UsageEventsResponse): Bounds | null {
  if (
    typeof response.range_start === 'string'
    && typeof response.range_end === 'string'
    && typeof response.end_exclusive === 'boolean'
  ) {
    return {
      range_start: response.range_start,
      range_end: response.range_end,
      end_exclusive: response.end_exclusive,
    };
  }
  return null;
}

function readOptionalLiveCursor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function framePayload(frame: RequestEventsSSEFrame): Record<string, unknown> {
  const value: unknown = JSON.parse(frame.data);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid live event payload');
  return value as Record<string, unknown>;
}

function readBounds(payload: Record<string, unknown>): Bounds {
  if (typeof payload.range_start !== 'string' || typeof payload.range_end !== 'string' || typeof payload.end_exclusive !== 'boolean') {
    throw new Error('Invalid live event range');
  }
  return { range_start: payload.range_start, range_end: payload.range_end, end_exclusive: payload.end_exclusive };
}

function readEvents(payload: Record<string, unknown>): UsageEvent[] {
  if (!Array.isArray(payload.events) || payload.events.some((event: unknown) => (
    !event || typeof event !== 'object' || typeof (event as UsageEvent).id !== 'string' || !(event as UsageEvent).id || typeof (event as UsageEvent).timestamp !== 'string'
  ))) throw new Error('Invalid live event records');
  return payload.events as UsageEvent[];
}

function withBoundary(state: FeedState): FeedState {
  const last = state.events.at(-1);
  return { ...state, historyCursor: state.mayHaveMore && last?.id ? eventCursor(last) : null };
}

function prune(state: FeedState): FeedState {
  const { bounds, events } = state;
  if (!bounds) return state;
  const kept = events.filter((event) => insideBounds(event, bounds));
  if (kept.length === events.length) return state;
  return withBoundary({
    ...state,
    events: kept,
    mayHaveMore: state.mayHaveMore && (!events.length || kept.includes(events.at(-1)!)),
  });
}

function backoffDelayMs(attempt: number): number {
  return Math.min(MAX_RETRY_BACKOFF_MS, 1000 * (2 ** Math.min(attempt, 5))) * (0.8 + Math.random() * 0.4);
}

function handshakeCooldownMs(failures: number): number {
  return Math.min(MAX_HANDSHAKE_COOLDOWN_MS, HANDSHAKE_COOLDOWN_MS * (2 ** Math.min(Math.max(failures - 2, 0), 4)));
}

export function useRequestEventsFeed({ enabled, request, options, onAuthRequired, onRangeBoundsConflict }: FeedOptions) {
  const scope = JSON.stringify([request, options]);
  // 递增代际标识隔离快速 A -> B -> A 筛选切换，防止旧请求迟到响应写入新一轮同 scope 状态。
  const scopeGenRef = useRef(1);
  const baselineJobIdRef = useRef(1);
  const baselineOpIdRef = useRef(0);
  const historyOpIdRef = useRef(0);
  const liveOpIdRef = useRef(0);
  const lastScopeRef = useRef({ enabled, scope });

  // 三路独立 AbortController：基线 HTTP、历史翻页 HTTP、增量 SSE 互不干扰。
  const baselineRef = useRef<AbortController | null>(null);
  const historyRef = useRef<AbortController | null>(null);
  const liveRef = useRef<AbortController | null>(null);

  // 退避与冷却计数：握手冷却、429 容量冷却与会话 SSE 不可用标记跨筛选保持，避免反代故障风暴。
  const baselineAttemptsRef = useRef(0);
  const streamAttemptsRef = useRef(0);
  const handshakeFailuresRef = useRef(0);
  const handshakeCooldownUntilRef = useRef(0);
  const capacityCooldownUntilRef = useRef(0);
  const resetStreakRef = useRef(0);
  const resetCooldownUntilRef = useRef(0);
  const sseUnsupportedRef = useRef(false);

  const [state, setState] = useState<FeedState>(() => emptyState(
    scope,
    1,
    false,
    enabled ? { id: 1, kind: 'initial' } : null,
  ));
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  const callbacksRef = useRef({ onAuthRequired, onRangeBoundsConflict });
  callbacksRef.current = { onAuthRequired, onRangeBoundsConflict };

  const refreshRef = useRef<{ token: object; resolve: () => void } | null>(null);
  const settleRefresh = useCallback((token?: object) => {
    if (refreshRef.current && (!token || refreshRef.current.token === token)) {
      refreshRef.current.resolve();
      refreshRef.current = null;
    }
  }, []);
  const abortBaseline = useCallback(() => { baselineRef.current?.abort(); baselineRef.current = null; }, []);
  const abortHistory = useCallback(() => { historyRef.current?.abort(); historyRef.current = null; }, []);
  const abortLive = useCallback(() => { liveRef.current?.abort(); liveRef.current = null; }, []);

  // 筛选或启用态变化时递增代际、取消全部旧请求并启动新一轮 HTTP 基线首屏。
  useEffect(() => {
    const prev = lastScopeRef.current;
    if (prev.enabled === enabled && prev.scope === scope) {
      return () => {
        abortBaseline();
        abortHistory();
        abortLive();
        settleRefresh();
      };
    }
    lastScopeRef.current = { enabled, scope };
    const nextScopeGen = ++scopeGenRef.current;
    baselineAttemptsRef.current = 0;
    streamAttemptsRef.current = 0;
    resetStreakRef.current = 0;
    resetCooldownUntilRef.current = 0;
    abortBaseline();
    abortHistory();
    abortLive();
    settleRefresh();
    const initialJob: BaselineJob | null = enabled
      ? { id: ++baselineJobIdRef.current, kind: 'initial' }
      : null;
    setState(emptyState(scope, nextScopeGen, sseUnsupportedRef.current, initialJob));
    return () => {
      abortBaseline();
      abortHistory();
      abortLive();
      settleRefresh();
    };
  }, [enabled, scope, abortBaseline, abortHistory, abortLive, settleRefresh]);

  // 页面可见性与网络恢复：阅读模式保持冻结，仅看最新顶部与待完成基线在回到前台/网络恢复后继续。
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      const resumeJobId = ++baselineJobIdRef.current;
      setState((current) => {
        if (current.mode === 'reading' || current.mode === 'restoring') return current;
        if (!current.hasBaseline) {
          // 无论此前非终态失败来自 initial 还是 refresh，网络恢复后立即重拉基线；终态失败（baselineJob === null）不盲目重试。
          if (baselineRef.current || !current.baselineJob) return current;
          return {
            ...current,
            mode: 'refreshing',
            loading: true,
            baselineJob: { id: resumeJobId, kind: 'initial' },
          };
        }
        if (current.baselineJob?.kind === 'refresh' && !baselineRef.current) {
          return {
            ...current,
            mode: 'refreshing',
            loading: true,
            baselineJob: {
              id: resumeJobId,
              kind: 'refresh',
              fallbackMode: current.baselineJob.fallbackMode,
            },
          };
        }
        if (current.mode === 'latest' && current.atTop && !liveRef.current && !current.baselineJob) {
          return { ...current, sseConnectToken: current.sseConnectToken + 1 };
        }
        return current;
      });
    };
    const visibility = () => {
      const shown = document.visibilityState !== 'hidden';
      setVisible(shown);
      if (shown) {
        setState((current) => {
          if (current.baselineJob?.kind === 'refresh' || (!current.hasBaseline && current.baselineJob?.kind === 'initial')) {
            return current.mode === 'refreshing' && current.loading
              ? current
              : { ...current, mode: 'refreshing', loading: true };
          }
          return current;
        });
        return;
      }
      settleRefresh();
      const hiddenJobId = ++baselineJobIdRef.current;
      setState((current) => {
        const pendingRefresh = current.baselineJob?.kind === 'refresh';
        // 切后台中断未完成的 refresh 时，立即结算调用方 Promise，但保留无 token 的待执行基线任务以便回前台补完刷新。
        const prevMode = pendingRefresh
          ? (current.baselineJob?.fallbackMode ?? 'latest')
          : current.mode === 'restoring'
            ? 'reading'
            : current.mode === 'refreshing'
              ? 'latest'
              : current.mode;
        const nextBaselineJob: BaselineJob | null = pendingRefresh
          ? (current.hasBaseline
            ? { id: hiddenJobId, kind: 'refresh', fallbackMode: prevMode }
            : { id: hiddenJobId, kind: 'initial' })
          : (!current.hasBaseline && current.baselineJob?.kind === 'initial'
            ? current.baselineJob
            : null);
        return {
          ...current,
          mode: prevMode,
          loading: false,
          baselineJob: nextBaselineJob,
        };
      });
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [settleRefresh]);

  // 兜底结算：同一同步批处理中若 refresh() 在 Effect 挂载前即被 setAtTop(false) 等动作取消，提交后确保 Promise 恰好结算一次。
  useEffect(() => {
    const pending = refreshRef.current;
    if (!pending) return;
    if (state.baselineJob?.refreshToken !== pending.token) {
      settleRefresh(pending.token);
    }
  }, [state, settleRefresh]);

  // 第一层：短连接 HTTP 基线（首屏、切换筛选、手动刷新、回顶恢复、reset 静默重同步）。
  const activeBaselineJob = enabled && visible && state.scope === scope ? state.baselineJob : null;
  useEffect(() => {
    if (!activeBaselineJob) return;
    const job = activeBaselineJob;
    const opScopeGen = state.scopeGen;
    const opId = ++baselineOpIdRef.current;
    if (job.kind !== 'resync') abortHistory();
    abortLive();

    const controller = new AbortController();
    baselineRef.current = controller;
    const pageSize = options.pageSize ?? 50;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    if (job.kind !== 'resync') {
      setState((current) => (
        current.scope === scope && current.scopeGen === opScopeGen && current.baselineJob?.id === job.id && !current.loading
          ? { ...current, loading: true }
          : current
      ));
    }

    void (async () => {
      try {
        const response = await fetchUsageEvents(request, controller.signal, {
          ...options,
          cursor: undefined,
          includeLive: true,
        });
        if (disposed || controller.signal.aborted || baselineOpIdRef.current !== opId || scopeGenRef.current !== opScopeGen) {
          return;
        }
        baselineAttemptsRef.current = 0;
        const merged = mergeRequestEvents([], response.events);
        const events = merged.slice(0, pageSize);
        const totalCount = typeof response.total_count === 'number' ? response.total_count : 0;
        const bounds = readOptionalBounds(response);
        const sliced = merged.length > pageSize;
        const mayHaveMore = response.has_more === true || sliced;
        const last = events.at(-1);
        const historyCursor = mayHaveMore
          ? (!sliced && response.next_cursor?.trim()
            ? response.next_cursor.trim()
            : last?.id
              ? eventCursor(last)
              : null)
          : null;
        const liveCursor = readOptionalLiveCursor(response.live_cursor);
        const now = Date.now();

        setState((current) => {
          if (current.scope !== scope || current.scopeGen !== opScopeGen || current.baselineJob?.id !== job.id) {
            return current;
          }
          if (job.kind === 'restore' && (current.mode !== 'restoring' || !current.atTop)) {
            return current;
          }
          if (job.kind === 'resync' && (current.mode !== 'latest' || !current.atTop)) {
            return current;
          }
          // 手动刷新非空时尊重当前真实滚动位置；空结果重置回顶以接收后续首条事件。
          const nextAtTop = job.kind === 'refresh'
            ? (!events.length || current.atTop)
            : job.kind === 'initial'
              ? true
              : current.atTop;
          return {
            ...current,
            events,
            totalCount,
            bounds,
            mayHaveMore,
            historyCursor,
            liveCursor,
            liveCursorUpdatedAt: liveCursor ? now : 0,
            hasBaseline: true,
            liveCostsBusy: false,
            mode: 'latest',
            atTop: nextAtTop,
            loading: false,
            loadingMore: false,
            autoLoadMore: true,
            error: '',
            loadMoreError: '',
            baselineJob: null,
            needsResync: false,
            sseConnectToken: current.sseConnectToken + 1,
          };
        });
        if (job.refreshToken) settleRefresh(job.refreshToken);
      } catch (error) {
        if (disposed || controller.signal.aborted || baselineOpIdRef.current !== opId || scopeGenRef.current !== opScopeGen) {
          return;
        }
        const conflict = Boolean(callbacksRef.current.onRangeBoundsConflict?.(error));
        const unauthorized = error instanceof ApiError && [401, 403].includes(error.status);
        if (!conflict && unauthorized) callbacksRef.current.onAuthRequired?.();
        const handled = conflict || unauthorized;
        const terminal = handled || (error instanceof ApiError && [400, 404, 405, 409, 501].includes(error.status));
        const errorMessage = handled
          ? ''
          : isCostsBusy(error)
            ? 'COSTS_BUSY'
            : error instanceof Error
              ? error.message
              : 'Failed to load usage events';

        if (job.kind === 'refresh') {
          if (job.refreshToken) settleRefresh(job.refreshToken);
          const fallbackMode = job.fallbackMode ?? 'latest';
          setState((current) => {
            if (current.scope !== scope || current.scopeGen !== opScopeGen || current.baselineJob?.id !== job.id) {
              return current;
            }
            return {
              ...current,
              loading: false,
              mode: terminal ? fallbackMode : current.mode,
              baselineJob: terminal ? null : current.baselineJob,
              error: handled ? current.error : errorMessage,
            };
          });
          if (!terminal) {
            // 首次失败立即结算 refresh() Promise，但保留无 token 的退避重试，避免 503 costs_busy 或断网后旧金额与错误横幅永久残留。
            const delay = backoffDelayMs(baselineAttemptsRef.current++);
            retryTimer = setTimeout(() => {
              if (disposed) return;
              const retryJobId = ++baselineJobIdRef.current;
              setState((current) => {
                if (current.scope !== scope || current.scopeGen !== opScopeGen || current.baselineJob?.id !== job.id) {
                  return current;
                }
                return {
                  ...current,
                  loading: true,
                  baselineJob: {
                    id: retryJobId,
                    kind: 'refresh',
                    fallbackMode: job.fallbackMode,
                  },
                };
              });
            }, delay);
          }
          return;
        }

        if (job.kind === 'resync') {
          if (terminal) {
            setState((current) => (
              current.scope === scope && current.scopeGen === opScopeGen && current.baselineJob?.id === job.id
                ? { ...current, baselineJob: null, needsResync: false, liveCursor: null, liveCursorUpdatedAt: 0 }
                : current
            ));
            return;
          }
          const delay = backoffDelayMs(baselineAttemptsRef.current++);
          retryTimer = setTimeout(() => {
            if (disposed) return;
            setState((current) => (
              current.scope === scope
              && current.scopeGen === opScopeGen
              && current.baselineJob?.id === job.id
              && current.mode === 'latest'
              && current.atTop
                ? { ...current, baselineJob: { id: ++baselineJobIdRef.current, kind: 'resync' } }
                : current
            ));
          }, delay);
          return;
        }

        setState((current) => {
          if (current.scope !== scope || current.scopeGen !== opScopeGen || current.baselineJob?.id !== job.id) {
            return current;
          }
          return {
            ...current,
            loading: !terminal && job.kind === 'restore',
            mode: terminal && job.kind === 'restore' ? 'reading' : current.mode,
            baselineJob: terminal ? null : current.baselineJob,
            error: handled ? current.error : errorMessage,
          };
        });
        if (!terminal) {
          const delay = backoffDelayMs(baselineAttemptsRef.current++);
          retryTimer = setTimeout(() => {
            if (disposed) return;
            setState((current) => {
              if (current.scope !== scope || current.scopeGen !== opScopeGen || current.baselineJob?.id !== job.id) {
                return current;
              }
              if (job.kind === 'restore' && (current.mode !== 'restoring' || !current.atTop)) {
                return current;
              }
              return {
                ...current,
                loading: true,
                baselineJob: { id: ++baselineJobIdRef.current, kind: job.kind },
              };
            });
          }, delay);
        }
      } finally {
        if (baselineRef.current === controller) baselineRef.current = null;
      }
    })();

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      controller.abort();
      if (baselineRef.current === controller) baselineRef.current = null;
      if (job.refreshToken) settleRefresh(job.refreshToken);
    };
    // scope 代表全部查询参数，baselineJob 控制单次基线请求生命周期。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBaselineJob, scope, state.scopeGen, abortHistory, abortLive, settleRefresh]);

  // reset 或未消费 409 后的静默后台重同步调度：连续 reset 自动退避，防止 reset -> HTTP -> reset 死循环。
  const shouldScheduleResync = enabled
    && visible
    && state.scope === scope
    && state.hasBaseline
    && state.mode === 'latest'
    && state.atTop
    && state.needsResync
    && state.baselineJob === null;
  useEffect(() => {
    if (!shouldScheduleResync) return;
    const opScopeGen = state.scopeGen;
    const waitMs = Math.max(0, resetCooldownUntilRef.current - Date.now());
    const trigger = () => {
      setState((current) => (
        current.scope === scope
        && current.scopeGen === opScopeGen
        && current.mode === 'latest'
        && current.atTop
        && current.needsResync
        && current.baselineJob === null
          ? { ...current, baselineJob: { id: ++baselineJobIdRef.current, kind: 'resync' } }
          : current
      ));
    };
    if (waitMs === 0) {
      trigger();
      return;
    }
    const timer = setTimeout(trigger, waitMs);
    return () => clearTimeout(timer);
  }, [shouldScheduleResync, scope, state.scopeGen, state.sseConnectToken]);

  // 第二层：增量 SSE 渐进增强（仅在已有成功 HTTP 基线且处于最新顶部时连接，liveCursor 推进不触发重连）。
  const shouldConnectLive = enabled
    && visible
    && state.scope === scope
    && state.hasBaseline
    && Boolean(state.liveCursor)
    && state.mode === 'latest'
    && state.atTop
    && !state.needsResync
    && state.baselineJob === null
    && !state.sseUnsupported;
  useEffect(() => {
    if (!shouldConnectLive) return;
    const connectCursor = state.liveCursor;
    const cursorUpdatedAt = state.liveCursorUpdatedAt;
    if (!connectCursor) return;

    const opScopeGen = state.scopeGen;
    const now = Date.now();
    const cooldownWaitMs = Math.max(
      handshakeCooldownUntilRef.current - now,
      capacityCooldownUntilRef.current - now,
      resetCooldownUntilRef.current - now,
    );
    if (cooldownWaitMs > 0) {
      const cooldownTimer = setTimeout(() => {
        setState((current) => (
          current.scope === scope && current.scopeGen === opScopeGen
            ? { ...current, sseConnectToken: current.sseConnectToken + 1 }
            : current
        ));
      }, cooldownWaitMs);
      return () => clearTimeout(cooldownTimer);
    }

    // 冷却或后台停留后游标已超过 5 分钟，直接合并拉取一次静默 HTTP 基线再建流，减少 stale_cursor 往返。
    if (cursorUpdatedAt > 0 && now - cursorUpdatedAt >= CURSOR_STALE_RESYNC_MS) {
      setState((current) => (
        current.scope === scope
        && current.scopeGen === opScopeGen
        && current.mode === 'latest'
        && current.atTop
        && current.baselineJob === null
          ? { ...current, needsResync: true, baselineJob: { id: ++baselineJobIdRef.current, kind: 'resync' } }
          : current
      ));
      return;
    }

    const controller = new AbortController();
    const opId = ++liveOpIdRef.current;
    liveRef.current = controller;
    const pageSize = options.pageSize ?? 50;

    let disposed = false;
    let handshakeConfirmed = false;
    let timedOut = false;
    let receivedReset = false;
    let receivedLegacySnapshot = false;

    // 250ms 合并缓冲与待提交水位绑定：切后台或进入阅读时一起丢弃，避免水位越过未上屏批次。
    let pendingEvents: UsageEvent[] = [];
    let pendingBounds: Bounds | null = null;
    let pendingLiveCursor: string | null = null;
    let pendingCursorAt = 0;

    let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
    let inactiveTimer: ReturnType<typeof setTimeout> | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const clearWatchdogs = () => {
      clearTimeout(handshakeTimer);
      handshakeTimer = undefined;
      clearTimeout(inactiveTimer);
      inactiveTimer = undefined;
    };
    const clearPending = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      pendingEvents = [];
      pendingBounds = null;
      pendingLiveCursor = null;
      pendingCursorAt = 0;
    };
    const startHandshakeWatchdog = () => {
      clearWatchdogs();
      handshakeTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, HANDSHAKE_TIMEOUT_MS);
    };
    const touchProtocolActivity = () => {
      if (disposed || !handshakeConfirmed) return;
      clearTimeout(inactiveTimer);
      inactiveTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, INACTIVE_TIMEOUT_MS);
    };
    const updateLive = (change: (current: FeedState) => FeedState) => {
      setState((current) => (
        !disposed
        && current.scope === scope
        && current.scopeGen === opScopeGen
        && current.hasBaseline
        && current.mode === 'latest'
        && current.atTop
          ? change(current)
          : current
      ));
    };
    const bumpConnectToken = () => {
      setState((current) => (
        !disposed && current.scope === scope && current.scopeGen === opScopeGen && current.mode === 'latest' && current.atTop
          ? { ...current, sseConnectToken: current.sseConnectToken + 1 }
          : current
      ));
    };
    const flushPending = () => {
      if (disposed || controller.signal.aborted) return;
      const batch = pendingEvents;
      const batchBounds = pendingBounds;
      const batchCursor = pendingLiveCursor;
      const batchCursorAt = pendingCursorAt;
      pendingEvents = [];
      pendingBounds = null;
      pendingLiveCursor = null;
      pendingCursorAt = 0;
      if (batch.length === 0 && !batchBounds && !batchCursor) return;
      updateLive((current) => {
        const nextBounds = advanceBounds(current.bounds, batchBounds);
        const pruned = prune({ ...current, bounds: nextBounds });
        const incoming = batch.filter((item) => !pruned.bounds || insideBounds(item, pruned.bounds));
        const merged = mergeRequestEvents(pruned.events, incoming);
        return withBoundary({
          ...pruned,
          events: merged.slice(0, pageSize),
          mayHaveMore: pruned.mayHaveMore || merged.length > pageSize,
          error: '',
          liveCursor: batchCursor ?? pruned.liveCursor,
          liveCursorUpdatedAt: batchCursor ? batchCursorAt : pruned.liveCursorUpdatedAt,
        });
      });
    };

    const receive = (frame: RequestEventsSSEFrame) => {
      if (disposed || controller.signal.aborted) return;
      const payload = framePayload(frame);

      if (frame.event === 'reset') {
        receivedReset = true;
        clearWatchdogs();
        clearPending();
        const streak = ++resetStreakRef.current;
        if (streak >= 2) {
          resetCooldownUntilRef.current = Date.now() + backoffDelayMs(streak - 2);
        }
        setState((current) => (
          current.scope === scope && current.scopeGen === opScopeGen && current.mode === 'latest' && current.atTop
            ? { ...current, needsResync: true }
            : current
        ));
        controller.abort();
        return;
      }

      if (frame.event === 'snapshot') {
        // 旧版服务端仍发 snapshot：降级为当前会话静默 HTTP 模式，保留已加载首屏。
        receivedLegacySnapshot = true;
        clearWatchdogs();
        clearPending();
        sseUnsupportedRef.current = true;
        setState((current) => (
          current.scope === scope && current.scopeGen === opScopeGen
            ? { ...current, sseUnsupported: true }
            : current
        ));
        controller.abort();
        return;
      }

      if (frame.event === 'ready') {
        readBounds(payload);
        clearTimeout(handshakeTimer);
        handshakeTimer = undefined;
        handshakeConfirmed = true;
        updateLive((current) => current.liveCostsBusy ? { ...current, liveCostsBusy: false } : current);
        touchProtocolActivity();
        return;
      }

      if (frame.event === 'busy') {
        if (!handshakeConfirmed) throw new Error('Live event arrived before ready');
        if (payload.code === 'costs_busy') updateLive((current) => ({ ...current, liveCostsBusy: true }));
        touchProtocolActivity();
        return;
      }

      if (!['append', 'checkpoint', 'heartbeat'].includes(frame.event)) return;
      if (!handshakeConfirmed) throw new Error('Live event arrived before ready');
      const bounds = readBounds(payload);
      touchProtocolActivity();

      if (frame.event === 'append') {
        const events = readEvents(payload);
        const nextCursor = readOptionalLiveCursor(payload.live_cursor);
        pendingEvents = mergeRequestEvents(pendingEvents, events).slice(0, pageSize + 1);
        pendingBounds = advanceBounds(pendingBounds, bounds);
        if (nextCursor) {
          pendingLiveCursor = nextCursor;
          pendingCursorAt = Date.now();
        }
        if (flushTimer === undefined) {
          flushTimer = setTimeout(() => {
            flushTimer = undefined;
            flushPending();
          }, FLUSH_INTERVAL_MS);
        }
        return;
      }

      if (frame.event === 'checkpoint') {
        const nextCursor = readOptionalLiveCursor(payload.live_cursor);
        if (!nextCursor) throw new Error('Invalid live checkpoint cursor');
        const cursorAt = Date.now();
        if (flushTimer !== undefined || pendingEvents.length > 0) {
          // 尚有未刷屏的 250ms 批次时，将 checkpoint 水位挂到同一批次原子提交。
          pendingBounds = advanceBounds(pendingBounds, bounds);
          pendingLiveCursor = nextCursor;
          pendingCursorAt = cursorAt;
          return;
        }
        updateLive((current) => {
          const nextBounds = advanceBounds(current.bounds, bounds);
          return {
            ...prune({ ...current, bounds: nextBounds }),
            liveCursor: nextCursor,
            liveCursorUpdatedAt: cursorAt,
          };
        });
        return;
      }

      // heartbeat：仅在 ready 后收到正常非 busy 周期心跳时清零退避、冷却计数及残留非阅读错误。
      const normalHeartbeat = handshakeConfirmed && typeof payload.total_count === 'number' && payload.busy !== true;
      if (normalHeartbeat) {
        streamAttemptsRef.current = 0;
        handshakeFailuresRef.current = 0;
        handshakeCooldownUntilRef.current = 0;
        resetStreakRef.current = 0;
        resetCooldownUntilRef.current = 0;
      }
      updateLive((current) => {
        const nextBounds = advanceBounds(current.bounds, bounds);
        return prune({
          ...current,
          bounds: nextBounds,
          totalCount: typeof payload.total_count === 'number' ? payload.total_count : current.totalCount,
          // 恢复时服务端先送 busy:false，不带 total_count，仍沿用原来的稳定心跳退避规则。
          liveCostsBusy: payload.busy === true,
          error: normalHeartbeat ? '' : current.error,
        });
      });
    };

    let onAbortListener: (() => void) | undefined;
    const abortPromise = new Promise<never>((_, reject) => {
      onAbortListener = () => reject(new DOMException('Aborted', 'AbortError'));
      if (controller.signal.aborted) onAbortListener();
      else controller.signal.addEventListener('abort', onAbortListener, { once: true });
    });
    abortPromise.catch(() => undefined);

    void (async () => {
      try {
        startHandshakeWatchdog();
        const openPromise = openUsageEventsLive(
          request,
          { ...options, cursor: undefined, liveCursor: connectCursor },
          controller.signal,
        );
        openPromise.catch(() => undefined);
        const response = await Promise.race([openPromise, abortPromise]);
        if (disposed || controller.signal.aborted || liveOpIdRef.current !== opId || scopeGenRef.current !== opScopeGen) {
          return;
        }
        // 双时钟看门狗只认完整合法协议帧，裸字节、注释与半帧均不续命。
        const readPromise = readRequestEventsSSE(response.body!, receive, () => undefined);
        readPromise.catch(() => undefined);
        await Promise.race([readPromise, abortPromise]);
        if (!disposed && !receivedReset && !receivedLegacySnapshot && !controller.signal.aborted) {
          throw new Error('Live stream disconnected');
        }
      } catch (error) {
        if (
          disposed
          || receivedReset
          || receivedLegacySnapshot
          || liveOpIdRef.current !== opId
          || scopeGenRef.current !== opScopeGen
          || (controller.signal.aborted && !timedOut)
        ) {
          return;
        }
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          callbacksRef.current.onAuthRequired?.();
          return;
        }
        if (isCostsBusy(error)) updateLive((current) => ({ ...current, liveCostsBusy: true }));
        if (error instanceof ApiError && error.status === 409) {
          if (!callbacksRef.current.onRangeBoundsConflict?.(error)) {
            const streak = ++resetStreakRef.current;
            if (streak >= 2) {
              resetCooldownUntilRef.current = Date.now() + backoffDelayMs(streak - 2);
            }
            setState((current) => (
              current.scope === scope && current.scopeGen === opScopeGen && current.mode === 'latest' && current.atTop
                ? { ...current, needsResync: true }
                : current
            ));
          }
          return;
        }
        if (error instanceof ApiError && [400, 404, 405, 501].includes(error.status)) {
          sseUnsupportedRef.current = true;
          setState((current) => (
            current.scope === scope && current.scopeGen === opScopeGen
              ? { ...current, sseUnsupported: true }
              : current
          ));
          return;
        }
        if (error instanceof ApiError && error.status === 429) {
          capacityCooldownUntilRef.current = Date.now() + (error.retryAfterMs ?? 5_000);
          bumpConnectToken();
          return;
        }

        // 首屏已就绪，后台 SSE 异常完全静默退避或进入握手冷却，绝不污染 error 与 loading。
        if (!handshakeConfirmed) {
          const failures = ++handshakeFailuresRef.current;
          if (failures >= 2) {
            handshakeCooldownUntilRef.current = Date.now() + handshakeCooldownMs(failures);
            bumpConnectToken();
            return;
          }
          const delay = backoffDelayMs(streamAttemptsRef.current++);
          retryTimer = setTimeout(bumpConnectToken, delay);
          return;
        }

        const delay = backoffDelayMs(streamAttemptsRef.current++);
        retryTimer = setTimeout(bumpConnectToken, delay);
      } finally {
        clearWatchdogs();
        clearPending();
        if (onAbortListener) controller.signal.removeEventListener('abort', onAbortListener);
        controller.abort();
        if (liveRef.current === controller) liveRef.current = null;
      }
    })();

    return () => {
      disposed = true;
      clearWatchdogs();
      clearPending();
      clearTimeout(retryTimer);
      if (onAbortListener) controller.signal.removeEventListener('abort', onAbortListener);
      controller.abort();
      if (liveRef.current === controller) liveRef.current = null;
    };
    // 仅由连接资格、scope 代际与显式 sseConnectToken 驱动建流；状态内 liveCursor 推进不重建健康流。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldConnectLive, scope, state.scopeGen, state.sseConnectToken]);

  const startReading = useCallback(() => {
    settleRefresh();
    abortBaseline();
    abortLive();
    setState((current) => (
      current.mode === 'reading' && !current.loading && current.baselineJob === null
        ? current
        : { ...current, mode: 'reading', loading: false, baselineJob: null }
    ));
  }, [abortBaseline, abortLive, settleRefresh]);

  const setAtTop = useCallback((atTop: boolean) => {
    setState((current) => {
      if (current.atTop === atTop) return current;
      if (!atTop) {
        // 仅在已有基线时取消在途刷新/恢复/重同步，绝不因程序化位置变化误杀首屏 initial 加载。
        const cancelBaseline = current.hasBaseline && (
          current.mode === 'restoring'
          || current.mode === 'refreshing'
          || current.baselineJob?.kind === 'refresh'
          || current.baselineJob?.kind === 'resync'
        );
        const fallbackMode = current.mode === 'restoring'
          ? 'reading'
          : current.baselineJob?.kind === 'refresh'
            ? (current.baselineJob.fallbackMode ?? 'latest')
            : current.mode === 'refreshing'
              ? 'latest'
              : current.mode;
        return {
          ...current,
          atTop: false,
          loading: cancelBaseline ? false : current.loading,
          mode: cancelBaseline ? fallbackMode : current.mode,
          baselineJob: cancelBaseline ? null : current.baselineJob,
        };
      }
      return {
        ...current,
        atTop: true,
        sseConnectToken: current.mode === 'latest' ? current.sseConnectToken + 1 : current.sseConnectToken,
      };
    });
  }, []);

  const returnToTop = useCallback(() => {
    const nextJobId = ++baselineJobIdRef.current;
    setState((current) => (
      current.mode === 'reading' && current.atTop && document.visibilityState !== 'hidden'
        ? {
            ...current,
            mode: 'restoring',
            loading: true,
            loadingMore: false,
            baselineJob: { id: nextJobId, kind: 'restore' },
          }
        : current
    ));
  }, []);

  const refresh = useCallback(() => new Promise<void>((resolve) => {
    if (!enabled) {
      resolve();
      return;
    }
    settleRefresh();
    abortHistory();
    abortLive();
    // 手动全局刷新清除握手冷却与会话 SSE 降级标记，允许重探实时能力（仍遵守服务端 429 容量窗口）。
    handshakeFailuresRef.current = 0;
    handshakeCooldownUntilRef.current = 0;
    resetStreakRef.current = 0;
    resetCooldownUntilRef.current = 0;
    streamAttemptsRef.current = 0;
    baselineAttemptsRef.current = 0;
    sseUnsupportedRef.current = false;

    const resolveFallbackMode = (current: FeedState): 'latest' | 'reading' => {
      if (current.scope !== scope) return 'latest';
      if (current.baselineJob?.kind === 'refresh') {
        return current.baselineJob.fallbackMode ?? 'latest';
      }
      return current.mode === 'reading' || current.mode === 'restoring' ? 'reading' : 'latest';
    };

    if (document.visibilityState === 'hidden') {
      const pendingJobId = ++baselineJobIdRef.current;
      setState((current) => {
        const base = current.scope === scope ? current : emptyState(scope, scopeGenRef.current, false, null);
        const fallbackMode = resolveFallbackMode(current);
        return {
          ...base,
          mode: fallbackMode,
          loading: false,
          loadingMore: false,
          error: '',
          needsResync: false,
          sseUnsupported: false,
          baselineJob: base.hasBaseline
            ? { id: pendingJobId, kind: 'refresh', fallbackMode }
            : { id: pendingJobId, kind: 'initial' },
        };
      });
      resolve();
      return;
    }

    const refreshToken = {};
    const nextJobId = ++baselineJobIdRef.current;
    refreshRef.current = { token: refreshToken, resolve };
    setState((current) => {
      const base = current.scope === scope ? current : emptyState(scope, scopeGenRef.current, false, null);
      const fallbackMode = resolveFallbackMode(current);
      return {
        ...base,
        mode: 'refreshing',
        loading: true,
        loadingMore: false,
        error: '',
        needsResync: false,
        sseUnsupported: false,
        baselineJob: { id: nextJobId, kind: 'refresh', refreshToken, fallbackMode },
      };
    });
  }), [enabled, scope, abortHistory, abortLive, settleRefresh]);

  const loadMore = useCallback(async () => {
    if (!enabled || state.scope !== scope) return;
    const opScopeGen = state.scopeGen;
    startReading();
    const cursor = state.historyCursor;
    if (!cursor || historyRef.current) return;

    const controller = new AbortController();
    const opId = ++historyOpIdRef.current;
    historyRef.current = controller;
    setState((current) => (
      current.scope === scope && current.scopeGen === opScopeGen
        ? { ...current, loadingMore: true, loadMoreError: '' }
        : current
    ));
    try {
      const response = await fetchUsageEvents(request, controller.signal, {
        ...options,
        cursor,
        includeLive: false,
      });
      if (historyRef.current !== controller || historyOpIdRef.current !== opId || scopeGenRef.current !== opScopeGen) {
        return;
      }
      setState((current) => (
        current.scope === scope && current.scopeGen === opScopeGen && current.mode === 'reading'
          ? {
              ...current,
              events: appendHistory(current.events, response.events),
              autoLoadMore: true,
              historyCursor: response.has_more === true ? response.next_cursor?.trim() || null : null,
            }
          : current
      ));
    } catch (error) {
      if (controller.signal.aborted || historyOpIdRef.current !== opId || scopeGenRef.current !== opScopeGen) return;
      let message = '';
      if (!callbacksRef.current.onRangeBoundsConflict?.(error)) {
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          callbacksRef.current.onAuthRequired?.();
        } else {
          message = isCostsBusy(error) ? 'COSTS_BUSY' : 'LOAD_MORE_FAILED';
        }
      }
      setState((current) => (
        current.scope === scope && current.scopeGen === opScopeGen
          ? { ...current, autoLoadMore: false, loadMoreError: message }
          : current
      ));
    } finally {
      if (historyRef.current === controller) {
        historyRef.current = null;
        if (historyOpIdRef.current === opId && scopeGenRef.current === opScopeGen) {
          setState((current) => (
            current.scope === scope && current.scopeGen === opScopeGen
              ? { ...current, loadingMore: false }
              : current
          ));
        }
      }
    }
    // scope 代表全部 request/options；翻页消费当前画面冻结的游标，与 SSE 解耦。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, scope, state.scope, state.scopeGen, state.historyCursor, startReading]);

  const current = state.scope === scope ? state : emptyState(scope, state.scopeGen, state.sseUnsupported);
  return {
    ...current,
    liveCostsBusy: current.liveCostsBusy && current.mode === 'latest' && current.atTop,
    reading: current.mode === 'reading' || current.mode === 'restoring',
    restoring: current.mode === 'restoring',
    refresh,
    loadMore,
    setAtTop,
    startReading,
    returnToTop,
  };
}
