// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fetchUsageEvents, openUsageEventsLive } from '@/lib/api';
import type { UsageEvent, UsageEventsResponse } from '@/lib/types';
import { useRequestEventsFeed } from '../useRequestEventsFeed';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  openUsageEventsLive: vi.fn(),
  fetchUsageEvents: vi.fn(),
}));

const encoder = new TextEncoder();
const bounds = { range_start: '2026-01-01T00:00:00Z', range_end: '2026-12-31T00:00:00Z', end_exclusive: false };
const event = (id: string, timestamp = '2026-06-01T00:00:00.900000001Z'): UsageEvent => ({ id, timestamp }) as UsageEvent;
const baseline = (
  events: UsageEvent[],
  { hasMore = true, total = 150, liveCursor = 'live-cursor-1', nextCursor }: { hasMore?: boolean; total?: number; liveCursor?: string | null; nextCursor?: string } = {},
): UsageEventsResponse => ({
  events,
  total_count: total,
  page: 1,
  page_size: 50,
  total_pages: 1,
  has_more: hasMore,
  next_cursor: hasMore ? (nextCursor ?? 'baseline-cursor') : undefined,
  ...bounds,
  live_cursor: liveCursor ?? undefined,
  snapshot_at: '2026-06-01T00:00:00Z',
});
const historyPage = (events: UsageEvent[], next?: string): UsageEventsResponse => ({
  events,
  total_count: -1,
  page: 1,
  page_size: 50,
  total_pages: 0,
  has_more: Boolean(next),
  next_cursor: next,
});

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
};

let streams: ReadableStreamDefaultController<Uint8Array>[];
let latest: ReturnType<typeof useRequestEventsFeed>;
const onAuthRequired = vi.fn();
const onRangeBoundsConflict = vi.fn((_error: unknown) => false);

function Harness({ model = '', enabled = true }: { model?: string; enabled?: boolean }) {
  const feed = useRequestEventsFeed({
    enabled,
    request: { range: 'today' },
    options: { cursorMode: true, pageSize: 50, model },
    onAuthRequired,
    onRangeBoundsConflict,
  });
  useEffect(() => { latest = feed; });
  return <div>{feed.events.map((item) => item.id).join(',')}</div>;
}

async function emit(index: number, kind: string, data: unknown) {
  await act(async () => {
    streams[index].enqueue(encoder.encode(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`));
    await flushMicrotasks();
  });
}

async function emitRaw(index: number, chunk: string) {
  await act(async () => {
    streams[index].enqueue(encoder.encode(chunk));
    await flushMicrotasks();
  });
}

function decodeCursor(cursor: string | null) {
  return atob((cursor ?? '').replace(/-/g, '+').replace(/_/g, '/'));
}

describe('useRequestEventsFeed', () => {
  let root: Root;
  let container: HTMLDivElement;

  const mount = async (props?: { model?: string; enabled?: boolean }) => {
    await act(async () => {
      root.render(<Harness {...props} />);
      await flushMicrotasks();
    });
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    streams = [];
    onAuthRequired.mockReset();
    onRangeBoundsConflict.mockReset().mockReturnValue(false);
    // 故意不在 mock abort 时关闭流，确保迟到帧也无法通过代际和身份检查。
    vi.mocked(openUsageEventsLive).mockReset().mockImplementation(async () => {
      const body = new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    vi.mocked(fetchUsageEvents).mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps 50 unique latest rows in SQL text order and pages from the actual boundary (UTC and int64)', async () => {
    vi.useFakeTimers();
    const rows = Array.from({ length: 50 }, (_, i) => event(String(9007199254741041n - BigInt(i))));
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline(rows));
    await mount();
    expect(vi.mocked(fetchUsageEvents)).toHaveBeenCalledWith(
      { range: 'today' },
      expect.any(AbortSignal),
      expect.objectContaining({ cursor: undefined, includeLive: true }),
    );
    expect(vi.mocked(openUsageEventsLive)).toHaveBeenCalledWith(
      { range: 'today' },
      expect.objectContaining({ liveCursor: 'live-cursor-1' }),
      expect.any(AbortSignal),
    );
    await emit(0, 'ready', bounds);
    // RFC3339Nano 的 Z 在文本排序中大于小数点，即使实际瞬间更早。
    const utcLate = event('9007199254741052', '2026-06-01T00:00:00Z');
    await emit(0, 'append', { ...bounds, events: [utcLate, rows[0], utcLate], live_cursor: 'live-cursor-2' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events).toHaveLength(50);
    expect(latest.events[0].id).toBe(utcLate.id);
    expect(latest.events.filter((row) => row.id === utcLate.id)).toHaveLength(1);

    const next = event('9007199254741053');
    await emit(0, 'append', { ...bounds, events: [next, utcLate], live_cursor: 'live-cursor-3' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events).toHaveLength(50);
    expect(latest.events.slice(0, 2).map((row) => row.id)).toEqual([utcLate.id, next.id]);
    const last = latest.events[49];
    expect(decodeCursor(latest.historyCursor)).toBe(`${last.timestamp}|${last.id}`);

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([rows[48], rows[49]]));
    await act(async () => { await latest.loadMore(); });
    expect(vi.mocked(fetchUsageEvents).mock.calls[1][2]).toMatchObject({ includeLive: false });
    expect(decodeCursor(vi.mocked(fetchUsageEvents).mock.calls[1][2]?.cursor ?? null)).toBe(`${last.timestamp}|${last.id}`);
    expect(latest.events.slice(-2).map((row) => row.id)).toEqual([rows[48].id, rows[49].id]);
  });

  it('keeps pagination available when a late event falls below an initially complete first page', async () => {
    vi.useFakeTimers();
    const rows = Array.from({ length: 50 }, (_, i) => event(String(100 - i)));
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline(rows, { hasMore: false, total: 50 }));
    await mount();
    await emit(0, 'ready', bounds);
    await emit(0, 'append', { ...bounds, events: [event('1')], live_cursor: 'live-cursor-2' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events).toHaveLength(50);
    expect(decodeCursor(latest.historyCursor)).toBe(`${rows[49].timestamp}|${rows[49].id}`);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('1')]));
    await act(async () => { await latest.loadMore(); });
    expect(latest.events.at(-1)?.id).toBe('1');
  });

  it('closes the stream as soon as reading starts, discards queued data and appends history without rearranging', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5'), event('4')]));
    await mount();
    await emit(0, 'ready', bounds);
    await emit(0, 'append', { ...bounds, events: [event('6')], live_cursor: 'live-cursor-2' });
    await act(async () => { latest.setAtTop(false); latest.startReading(); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('3')]));
    await emit(0, 'heartbeat', { ...bounds, busy: false, total_count: 0 });
    await act(async () => {
      await latest.loadMore();
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3']);
    expect(latest.totalCount).toBe(150);
  });

  it('cancels restoration on renewed reading, keeps the old cursor and ignores a late baseline response', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5'), event('4')]));
    await mount();
    await emit(0, 'ready', bounds);

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('3')], 'history-2'));
    await act(async () => { await latest.loadMore(); });

    let resolveOldHistory!: (value: UsageEventsResponse) => void;
    let oldHistory!: Promise<void>;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveOldHistory = resolve; }));
    await act(async () => { oldHistory = latest.loadMore(); await flushMicrotasks(); });

    let resolveRestore!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveRestore = resolve; }));
    await act(async () => { latest.setAtTop(true); latest.returnToTop(); await flushMicrotasks(); });
    expect(vi.mocked(fetchUsageEvents).mock.calls[2][1]?.aborted).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3']);
    expect(latest.restoring).toBe(true);

    await act(async () => { latest.setAtTop(false); latest.startReading(); await flushMicrotasks(); });
    expect(vi.mocked(fetchUsageEvents).mock.calls[3][1]?.aborted).toBe(true);
    await act(async () => {
      resolveRestore(baseline([event('9')], { liveCursor: 'live-stale' }));
      resolveOldHistory(historyPage([event('1')]));
      await oldHistory;
      await flushMicrotasks();
    });
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3']);
    expect(latest.historyCursor).toBe('history-2');

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('2')]));
    await act(async () => { await latest.loadMore(); });
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3', '2']);
    expect(vi.mocked(fetchUsageEvents).mock.calls[4][2]?.cursor).toBe('history-2');

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('10'), event('9')], { liveCursor: 'live-cursor-restored', nextCursor: 'restored-cursor' }));
    await act(async () => { latest.setAtTop(true); latest.returnToTop(); await flushMicrotasks(); });
    expect(latest.events.map((row) => row.id)).toEqual(['10', '9']);
    expect(latest.historyCursor).toBe('restored-cursor');
    expect(vi.mocked(openUsageEventsLive).mock.lastCall?.[1].liveCursor).toBe('live-cursor-restored');
  });

  it('resolves manual refresh on HTTP completion, resets atTop on empty result and keeps non-top on non-empty result', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    await emit(0, 'ready', bounds);

    await act(async () => { latest.setAtTop(false); latest.startReading(); });
    // 非空刷新保持原非顶状态，不自动重连 SSE。
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5b')], { liveCursor: 'live-cursor-nonempty' }));
    let nonEmptyDone = false;
    await act(async () => {
      void latest.refresh().then(() => { nonEmptyDone = true; });
      await flushMicrotasks();
    });
    expect(nonEmptyDone).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5b']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 空结果手动刷新立即 resolve 且重置 atTop=true，使后续首条事件能通过 SSE 到达。
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([], { hasMore: false, total: 0, liveCursor: 'live-cursor-empty' }));
    let emptyDone = false;
    await act(async () => {
      void latest.refresh().then(() => { emptyDone = true; });
      await flushMicrotasks();
    });
    expect(emptyDone).toBe(true);
    expect(latest.events).toEqual([]);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][2].aborted).toBe(false);
    await emit(1, 'ready', bounds);
    await emit(1, 'append', { ...bounds, events: [event('6')], live_cursor: 'live-cursor-6' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events.map((row) => row.id)).toEqual(['6']);
  });

  it('manual refresh aborts in-flight history and ignores the old response without waiting for SSE', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    await emit(0, 'ready', bounds);

    let resolveHistory!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveHistory = resolve; }));
    let history!: Promise<void>;
    await act(async () => { history = latest.loadMore(); await flushMicrotasks(); });

    let resolveRefresh!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    let done = false;
    await act(async () => {
      void latest.refresh().then(() => { done = true; });
      await flushMicrotasks();
    });
    expect(vi.mocked(fetchUsageEvents).mock.calls[1][1]?.aborted).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(done).toBe(false);

    await act(async () => {
      resolveRefresh(baseline([event('7')], { liveCursor: 'live-cursor-7' }));
      resolveHistory(historyPage([event('4')]));
      await history;
      await flushMicrotasks();
    });
    // HTTP 返回即完成 refresh，无需等 SSE ready。
    expect(done).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['7']);
  });

  it('reconnects SSE in latest mode on visibility recovery, but never while reading', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-cursor-5' }));
    await mount();
    await emit(0, 'ready', bounds);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await flushMicrotasks(); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      await flushMicrotasks();
    });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(1);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1].liveCursor).toBe('live-cursor-5');
    await emit(1, 'ready', bounds);

    await act(async () => { latest.startReading(); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('pageshow'));
      await flushMicrotasks();
    });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(fetchUsageEvents).toHaveBeenCalledTimes(1);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
  });

  it('keeps the history cursor when load more cancels an in-flight return baseline', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('4')], 'history-2'));
    await act(async () => { await latest.loadMore(); });

    let resolveRestore!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveRestore = resolve; }));
    await act(async () => { latest.returnToTop(); await flushMicrotasks(); });
    expect(latest.restoring).toBe(true);

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('3')]));
    await act(async () => { await latest.loadMore(); });
    expect(vi.mocked(fetchUsageEvents).mock.calls[2][1]?.aborted).toBe(true);
    expect(latest.restoring).toBe(false);
    await act(async () => {
      resolveRestore(baseline([event('9')]));
      await flushMicrotasks();
    });
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3']);
    expect(vi.mocked(fetchUsageEvents).mock.calls[3][2]?.cursor).toBe('history-2');
  });

  it('retries a failed return baseline while preserving history and the option to cancel', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('4')], 'history-2'));
    await act(async () => { await latest.loadMore(); });

    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new Error('temporary failure'));
    await act(async () => { latest.returnToTop(); await flushMicrotasks(); });
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4']);
    expect(latest.restoring).toBe(true);
    expect(latest.loading).toBe(true);

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('9')], { liveCursor: 'live-cursor-9' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(4);
    expect(latest.restoring).toBe(false);
    expect(latest.loading).toBe(false);
    expect(latest.events.map((row) => row.id)).toEqual(['9']);
  });

  it('retires the old stream and page on a filter change', async () => {
    vi.mocked(fetchUsageEvents)
      .mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-a' }))
      .mockResolvedValueOnce(baseline([event('2')], { liveCursor: 'live-b' }));
    await mount();
    await emit(0, 'ready', bounds);
    await mount({ model: 'other' });
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
    await emit(0, 'append', { ...bounds, events: [event('9')] });
    expect(latest.events.map((row) => row.id)).toEqual(['2']);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1]).toMatchObject({ model: 'other', liveCursor: 'live-b' });
  });

  it('reports an initial HTTP 500 until the existing retry receives a baseline', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents)
      .mockRejectedValueOnce(new ApiError('database failure', 500))
      .mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    await mount();
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('database failure');
    expect(openUsageEventsLive).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(2);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(latest.error).toBe('');
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);
  });

  it('aborts the SSE connection on malformed frames without losing the visible page or surfacing an error', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    await emit(0, 'ready', bounds);
    await emit(0, 'append', 'not an object');
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(latest.error).toBe('');
    expect(latest.loading).toBe(false);
  });

  it.each(['range conflict', 'unauthorized'] as const)('keeps history on a %s loadMore error', async (kind) => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { nextCursor: 'baseline-cursor' }));
    await mount();
    const error = kind === 'range conflict' ? new ApiError('range changed', 409) : new ApiError('unauthorized', 401);
    onRangeBoundsConflict.mockReturnValue(kind === 'range conflict');
    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(error);
    await act(async () => { await latest.loadMore(); });
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(latest.historyCursor).toBe('baseline-cursor');
    expect(latest.autoLoadMore).toBe(false);
    expect(onAuthRequired).toHaveBeenCalledTimes(kind === 'unauthorized' ? 1 : 0);
  });

  it('settles only the superseded refresh while the newest baseline HTTP is still pending', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    let resolveNewest!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveNewest = resolve; }));

    let firstDone = false;
    let secondDone = false;
    await act(async () => {
      void latest.refresh().then(() => { firstDone = true; });
      void latest.refresh().then(() => { secondDone = true; });
      await flushMicrotasks();
    });
    expect(firstDone).toBe(true);
    expect(secondDone).toBe(false);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);

    await act(async () => {
      resolveNewest(baseline([event('7')], { liveCursor: 'live-7' }));
      await flushMicrotasks();
    });
    expect(secondDone).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['7']);
  });

  it('rejects an append frame queued in the same turn as entering reading mode', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    await emit(0, 'ready', bounds);
    await act(async () => {
      latest.setAtTop(false);
      latest.startReading();
      streams[0].enqueue(encoder.encode(`event: append\ndata: ${JSON.stringify({ ...bounds, events: [event('9')] })}\n\n`));
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(latest.reading).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
  });

  it('disposes a pending SSE retry when reading begins, including a same-turn online event', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')]));
    await mount();
    await emit(0, 'ready', bounds);
    await act(async () => { streams[0].error(new Error('disconnected')); await flushMicrotasks(); });
    await act(async () => {
      latest.startReading();
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
  });

  it('updates the last authoritative count from heartbeats and keeps history errors visible', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { hasMore: true, total: 1 }));
    await mount();
    await emit(0, 'ready', bounds);
    await emit(0, 'append', { ...bounds, events: [event('6')], live_cursor: 'live-6' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events.map((row) => row.id)).toEqual(['6', '5']);
    expect(latest.totalCount).toBe(1);

    await emit(0, 'heartbeat', { ...bounds, busy: false, total_count: 2 });
    expect(latest.totalCount).toBe(2);
    // 保留清理后的最新权威值不伪造，旧行也不因此被强制清空。
    await emit(0, 'heartbeat', { ...bounds, busy: false, total_count: 1 });
    expect(latest.totalCount).toBe(1);
    expect(latest.events.map((row) => row.id)).toEqual(['6', '5']);

    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new ApiError('cursor failed', 500));
    await act(async () => { await latest.loadMore(); });
    expect(latest.autoLoadMore).toBe(false);
    expect(latest.loadMoreError).toBe('LOAD_MORE_FAILED');
    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'));
    await act(async () => { await latest.loadMore(); });
    expect(latest.loadMoreError).toBe('COSTS_BUSY');
    expect(latest.events.map((row) => row.id)).toEqual(['6', '5']);
    // 续页失败不代表已显示的内容过期。
    expect(latest.error).toBe('');
  });

  it.each([false, true])('Issue #735: renders HTTP baseline immediately when SSE hangs or drips comments without ready (empty: %s)', async (emptyBaseline) => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const initialRows = emptyBaseline ? [] : [event('5'), event('4')];
    vi.mocked(fetchUsageEvents).mockResolvedValue(baseline(initialRows, {
      hasMore: !emptyBaseline,
      total: initialRows.length,
      liveCursor: 'live-735',
      nextCursor: 'cursor-735',
    }));

    await mount();
    // HTTP 返回即刻渲染首屏与总数，不等待 SSE ready，无 loading 或错误红框。
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');
    expect(latest.events.map((row) => row.id)).toEqual(initialRows.map((row) => row.id));
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 每 2 秒吐注释或未闭合半帧，绝不能给 8s 握手定时器续命。
    const drips = [': proxy-keepalive\n\n', ': still-buffering\n\n', 'event: ready\ndata: {"range_start":'];
    for (const chunk of drips) {
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      await emitRaw(0, chunk);
      expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(false);
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    // 第 8 秒准时中止第 1 次挂起握手，全程静默无错误、无 loading。
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');

    // 第 1 次握手失败走短退避 (~1s) 重试 1 次。
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    // 第 2 次握手再次 8s 超时 -> 进入 60s 冷却。
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][2].aborted).toBe(true);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');

    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(3);

    // 第 3 次继续失败 -> 冷却阶梯翻倍到 120s。
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[2][2].aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(119_000); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(3);

    // 显式手动 refresh() 立即结算且清除握手冷却，允许重探一次 SSE。
    let refreshed = false;
    await act(async () => {
      void latest.refresh().then(() => { refreshed = true; });
      await flushMicrotasks();
    });
    expect(refreshed).toBe(true);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');
    expect(openUsageEventsLive).toHaveBeenCalledTimes(4);

    if (!emptyBaseline) {
      // SSE 尚未 ready 时用户点 loadMore，立刻取消挂起握手并完成历史分页。
      vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('3')]));
      await act(async () => { await latest.loadMore(); });
      expect(vi.mocked(openUsageEventsLive).mock.calls[3][2].aborted).toBe(true);
      expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3']);
    }
  });

  it('commits pending append and checkpoint watermarks atomically and never advances past discarded 250ms batches', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    await mount();
    await emit(0, 'ready', bounds);

    // 250ms 缓冲期间收到 append + checkpoint 后立即切 hidden：未上屏批次与水位一起丢弃。
    await emit(0, 'append', { ...bounds, events: [event('6')], live_cursor: 'live-6' });
    await emit(0, 'checkpoint', { ...bounds, live_cursor: 'live-7' });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(latest.events.map((row) => row.id)).toEqual(['5']);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(latest.events.map((row) => row.id)).toEqual(['5']);

    // 回到前台后仍携带旧水位 live-5 建流，绝不漏掉事件 6。
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await flushMicrotasks(); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1].liveCursor).toBe('live-5');

    // 本次等满 250ms，事件 6 与 live-7 原子提交，同时健康流不因水位变化自我重连。
    await emit(1, 'ready', bounds);
    await emit(1, 'append', { ...bounds, events: [event('6')], live_cursor: 'live-6' });
    await emit(1, 'checkpoint', { ...bounds, live_cursor: 'live-7' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events.map((row) => row.id)).toEqual(['6', '5']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);

    // 再次离开顶部丢弃新的未提交 pending（事件 8 / live-8），回顶后应从已提交的 live-7 续流。
    await emit(1, 'append', { ...bounds, events: [event('8')], live_cursor: 'live-8' });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { latest.setAtTop(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(latest.events.map((row) => row.id)).toEqual(['6', '5']);

    await act(async () => { latest.setAtTop(true); await flushMicrotasks(); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(3);
    expect(vi.mocked(openUsageEventsLive).mock.calls[2][1].liveCursor).toBe('live-7');
  });

  it('does not reset backoff on ready -> immediate EOF or busy heartbeat, and resets only after a normal periodic heartbeat', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    await mount();

    // 第 1 次 ready -> 立即 EOF：退避 1s。
    await emit(0, 'ready', bounds);
    await act(async () => { streams[0].close(); await flushMicrotasks(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);

    // 第 2 次 ready -> 立即 EOF：退避翻倍为 2s（不能被 ready 清零）。
    await emit(1, 'ready', bounds);
    await act(async () => { streams[1].close(); await flushMicrotasks(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(3);

    // 第 3 次收到 busy=true 或无 total_count 心跳后断开：退避继续翻倍为 4s。
    await emit(2, 'ready', bounds);
    await emit(2, 'heartbeat', { ...bounds, busy: true });
    await emit(2, 'heartbeat', { ...bounds, busy: false });
    await act(async () => { streams[2].close(); await flushMicrotasks(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3999); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(4);

    // 第 4 次收到带 total_count 且非 busy 的正常周期心跳后断开：退避清零回到 1s。
    await emit(3, 'ready', bounds);
    await emit(3, 'heartbeat', { ...bounds, busy: false, total_count: 1 });
    await act(async () => { streams[3].close(); await flushMicrotasks(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(5);
  });

  it('isolates rapid A -> B -> A filter switches so a late first-A HTTP response cannot overwrite second-A', async () => {
    let resolveFirstA!: (value: UsageEventsResponse) => void;
    let resolveB!: (value: UsageEventsResponse) => void;
    let resolveSecondA!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstA = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecondA = resolve; }));

    await mount({ model: 'A' });
    await mount({ model: 'B' });
    await mount({ model: 'A' });

    await act(async () => {
      resolveFirstA(baseline([event('stale-A')], { liveCursor: 'live-stale-A' }));
      resolveB(baseline([event('stale-B')], { liveCursor: 'live-stale-B' }));
      await flushMicrotasks();
    });
    expect(latest.events).toEqual([]);
    expect(latest.loading).toBe(true);
    expect(openUsageEventsLive).not.toHaveBeenCalled();

    await act(async () => {
      resolveSecondA(baseline([event('fresh-A')], { liveCursor: 'live-fresh-A' }));
      await flushMicrotasks();
    });
    expect(latest.events.map((row) => row.id)).toEqual(['fresh-A']);
    expect(latest.loading).toBe(false);
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][1].liveCursor).toBe('live-fresh-A');
  });

  it('handles SSE reset with silent HTTP resync and backs off consecutive resets without looping', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    await mount();
    await emit(0, 'ready', bounds);

    let resolveResync1!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveResync1 = resolve; }));
    await emit(0, 'reset', { code: 'range_changed' });

    // reset 触发静默后台 HTTP 重同步：保留旧画面、不闪 loading、无错误。
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
    expect(fetchUsageEvents).toHaveBeenCalledTimes(2);
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');

    await act(async () => {
      resolveResync1(baseline([event('8')], { liveCursor: 'live-8' }));
      await flushMicrotasks();
    });
    expect(latest.events.map((row) => row.id)).toEqual(['8']);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1].liveCursor).toBe('live-8');

    // 未经正常心跳立即再次收到 reset：必须走退避，避免 reset -> HTTP -> reset 死循环。
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('9')], { liveCursor: 'live-9' }));
    await emit(1, 'reset', { code: 'stale_cursor' });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(3);
    expect(latest.events.map((row) => row.id)).toEqual(['9']);
  });

  it('keeps SSE 429 capacity cooldown silent across filter changes and online events while HTTP baselines load immediately', async () => {
    vi.useFakeTimers();
    const capacityError = new ApiError('Live connection capacity is full', 429);
    capacityError.retryAfterMs = 5000;
    vi.mocked(fetchUsageEvents)
      .mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-a' }))
      .mockResolvedValueOnce(baseline([event('6')], { liveCursor: 'live-b' }));
    vi.mocked(openUsageEventsLive).mockRejectedValueOnce(capacityError);

    await mount({ model: 'A' });
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 1 秒后切换筛选：HTTP 首屏立刻秒开，但 /live 仍遵守剩余 4 秒容量冷却。
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await mount({ model: 'B' });
    expect(latest.events.map((row) => row.id)).toEqual(['6']);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 2 秒后触发 online 也不能提前打 /live。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      window.dispatchEvent(new Event('online'));
      await flushMicrotasks();
    });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 剩余 3 秒届满后才对新筛选建立 /live 连接。
    await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1]).toMatchObject({ model: 'B', liveCursor: 'live-b' });
  });

  it('works without live_cursor and silently disables session SSE on 501 or legacy snapshot until manual refresh', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: null, nextCursor: 'no-live-cursor' }));
    await mount();
    expect(latest.events.map((row) => row.id)).toEqual(['5']);
    expect(latest.loading).toBe(false);
    expect(openUsageEventsLive).not.toHaveBeenCalled();

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('4')]));
    await act(async () => { await latest.loadMore(); });
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4']);

    // 收到 501 或旧版 snapshot 帧后本会话静默禁用自动建流，切换筛选也不再打 /live，仅手动 refresh 重新试探。
    vi.mocked(fetchUsageEvents)
      .mockResolvedValueOnce(baseline([event('10')], { liveCursor: 'live-10' }))
      .mockResolvedValueOnce(baseline([event('11')], { liveCursor: 'live-11' }))
      .mockResolvedValueOnce(baseline([event('12')], { liveCursor: 'live-12' }))
      .mockResolvedValueOnce(baseline([event('13')], { liveCursor: 'live-13' }))
      .mockResolvedValueOnce(baseline([event('14')], { liveCursor: 'live-14' }));
    vi.mocked(openUsageEventsLive).mockRejectedValueOnce(new ApiError('not supported', 501));
    await mount({ model: 'unsupported-501' });
    expect(latest.events.map((row) => row.id)).toEqual(['10']);
    expect(latest.error).toBe('');
    expect(latest.loading).toBe(false);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    await mount({ model: 'still-disabled' });
    expect(latest.events.map((row) => row.id)).toEqual(['11']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 手动 refresh 清除禁用标记，重新试探；若服务端返回旧版 snapshot 帧则再次静默禁用。
    let refresh1!: Promise<void>;
    await act(async () => { refresh1 = latest.refresh(); });
    await act(async () => { await refresh1; await flushMicrotasks(); });
    expect(latest.events.map((row) => row.id)).toEqual(['12']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    await emit(0, 'snapshot', { ...bounds, events: [event('99')], total_count: 1, has_more: false });
    expect(latest.events.map((row) => row.id)).toEqual(['12']);
    expect(latest.error).toBe('');
    expect(latest.loading).toBe(false);

    await mount({ model: 'next' });
    expect(latest.events.map((row) => row.id)).toEqual(['13']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);

    let refresh2!: Promise<void>;
    await act(async () => { refresh2 = latest.refresh(); });
    await act(async () => { await refresh2; await flushMicrotasks(); });
    expect(latest.events.map((row) => row.id)).toEqual(['14']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(3);
  });

  it('silently resyncs HTTP baseline before reconnecting when the committed liveCursor is older than 5 minutes', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents)
      .mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-old' }))
      .mockResolvedValueOnce(baseline([event('15')], { liveCursor: 'live-fresh' }));
    await mount();
    await emit(0, 'ready', bounds);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000); });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await flushMicrotasks(); });

    expect(fetchUsageEvents).toHaveBeenCalledTimes(2);
    expect(latest.events.map((row) => row.id)).toEqual(['15']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1].liveCursor).toBe('live-fresh');
  });

  it('keeps the HTTP page when a live handshake reports costs_busy and clears it on ready', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    vi.mocked(openUsageEventsLive).mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'));
    await mount();
    expect(latest.liveCostsBusy).toBe(true);
    expect(latest.events.map((item) => item.id)).toEqual(['5']);
    expect(latest.error).toBe('');
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    await emit(0, 'ready', bounds);
    expect(latest.liveCostsBusy).toBe(false);
    expect(latest.events.map((item) => item.id)).toEqual(['5']);
    expect(fetchUsageEvents).toHaveBeenCalledOnce();
  });

  it('reports a live cost gate until its recovery heartbeat without dropping the baseline', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    await mount();
    await emit(0, 'ready', bounds);
    await emit(0, 'busy', { code: 'costs_busy', retry_ms: 2000 });
    expect(latest.liveCostsBusy).toBe(true);
    expect(latest.events.map((item) => item.id)).toEqual(['5']);
    await emit(0, 'heartbeat', { ...bounds, busy: true });
    expect(latest.liveCostsBusy).toBe(true);
    // 重算结束的即时心跳没有总数，也不能提前清零断线退避。
    await emit(0, 'heartbeat', { ...bounds, busy: false });
    expect(latest.liveCostsBusy).toBe(false);
    expect(latest.events.map((item) => item.id)).toEqual(['5']);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);
  });

  it('enforces the 45s post-ready protocol frame watchdog and ignores comment bytes as liveness', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5' }));
    await mount();
    await emit(0, 'ready', bounds);

    // 40 秒内收到合法 busy 帧会重置 45 秒活性定时器。
    await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
    await emit(0, 'busy', { code: 'costs_busy', retry_ms: 2000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(false);

    // 此后只收到注释字节不能续命，满 45 秒静默中止并进入后台退避重连。
    await emitRaw(0, ': proxy-comment\n\n');
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    expect(vi.mocked(openUsageEventsLive).mock.calls[0][2].aborted).toBe(true);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('');

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
  });

  it('retries manual refresh with backoff after 503 costs_busy, replaces recalculated rows and clears the error banner', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const oldRow = { ...event('5'), cost_usd: 1.0 } as UsageEvent;
    const recalculatedRow = { ...event('5'), cost_usd: 2.5 } as UsageEvent;
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([oldRow], { liveCursor: 'live-before-recalc' }));
    await mount();
    await emit(0, 'ready', bounds);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    vi.mocked(fetchUsageEvents)
      .mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'))
      .mockResolvedValueOnce(baseline([recalculatedRow], { liveCursor: 'live-after-recalc' }));
    let refreshDone = false;
    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = latest.refresh().then(() => { refreshDone = true; });
    });
    await act(async () => { await refreshPromise; await flushMicrotasks(); });

    // 首次失败立即 resolve Promise 并展示 COSTS_BUSY，但保持旧金额且不提前用旧游标连 SSE。
    expect(refreshDone).toBe(true);
    expect(latest.loading).toBe(false);
    expect(latest.error).toBe('COSTS_BUSY');
    expect(latest.events[0].cost_usd).toBe(1.0);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(1);

    // 退避重试自动拉取重算后的新基线，替换旧费用、清除横幅并用新水位连 SSE。
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(3);
    expect(latest.error).toBe('');
    expect(latest.loading).toBe(false);
    expect(latest.events[0].cost_usd).toBe(2.5);
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(vi.mocked(openUsageEventsLive).mock.calls[1][1].liveCursor).toBe('live-after-recalc');

    // 退避等待期间用户进入阅读模式会取消未完成的刷新重试。
    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'));
    await act(async () => { refreshPromise = latest.refresh(); });
    await act(async () => { await refreshPromise; await flushMicrotasks(); });
    expect(latest.error).toBe('COSTS_BUSY');
    await act(async () => { latest.startReading(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(4);
    expect(latest.reading).toBe(true);
  });

  it('preserves reading mode and completes deferred baseline refresh when interrupted by hidden, terminal error or same-tick setAtTop(false)', async () => {
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5'), event('4')], { liveCursor: 'live-5', nextCursor: 'cursor-page-1' }));
    await mount();
    await emit(0, 'ready', bounds);

    // 模拟深翻页阅读模式（多页历史行，非顶部）。
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('3'), event('2')], 'cursor-page-2'));
    await act(async () => { latest.setAtTop(false); await latest.loadMore(); });
    expect(latest.reading).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3', '2']);

    // 路径 A：阅读模式下点 refresh() 在途切 hidden -> 立即结算 Promise、保持 reading 态；回前台自动完成刷新重置为最新首屏。
    let resolveAbortedRefresh!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveAbortedRefresh = resolve; }));
    let hiddenRefreshDone = false;
    await act(async () => { void latest.refresh().then(() => { hiddenRefreshDone = true; }); await flushMicrotasks(); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await flushMicrotasks(); });
    expect(hiddenRefreshDone).toBe(true);
    expect(latest.reading).toBe(true);
    expect(latest.events.map((row) => row.id)).toEqual(['5', '4', '3', '2']);
    await act(async () => { resolveAbortedRefresh(baseline([event('stale')])); await flushMicrotasks(); });

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('10'), event('9')], { liveCursor: 'live-10' }));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await flushMicrotasks(); });
    expect(latest.reading).toBe(false);
    expect(latest.events.map((row) => row.id)).toEqual(['10', '9']);

    // 在已经 hidden 的阅读态直接调用 refresh()：立即结算 Promise、保持 reading，回前台自动完成刷新。
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('8a')], 'cursor-page-2b'));
    await act(async () => { latest.setAtTop(false); await latest.loadMore(); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    let whileHiddenDone = false;
    await act(async () => { void latest.refresh().then(() => { whileHiddenDone = true; }); await flushMicrotasks(); });
    expect(whileHiddenDone).toBe(true);
    expect(latest.reading).toBe(true);
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('10b'), event('9b')], { liveCursor: 'live-10b' }));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await flushMicrotasks(); });
    expect(latest.reading).toBe(false);
    expect(latest.events.map((row) => row.id)).toEqual(['10b', '9b']);

    // 路径 B：在阅读模式遇到终态错误（400）时退回 reading 而非 latest，回顶 returnToTop() 仍可正常恢复。
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(historyPage([event('8')], 'cursor-page-3'));
    await act(async () => { await latest.loadMore(); });
    expect(latest.reading).toBe(true);
    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new ApiError('bad filter', 400));
    let terminalRefresh!: Promise<void>;
    await act(async () => { terminalRefresh = latest.refresh(); });
    await act(async () => { await terminalRefresh; await flushMicrotasks(); });
    expect(latest.reading).toBe(true);
    expect(latest.error).toBe('bad filter');
    expect(latest.events.map((row) => row.id)).toEqual(['10b', '9b', '8']);

    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('11')], { liveCursor: 'live-11' }));
    await act(async () => { latest.setAtTop(true); latest.returnToTop(); await flushMicrotasks(); });
    expect(latest.reading).toBe(false);
    expect(latest.events.map((row) => row.id)).toEqual(['11']);

    // 路径 C：同一同步 tick 内在顶部调用 refresh() 紧接程序化 setAtTop(false) 时，Promise 立即结算且不发多余 HTTP。
    const httpCallsBefore = vi.mocked(fetchUsageEvents).mock.calls.length;
    let sameTickDone = false;
    await act(async () => {
      void latest.refresh().then(() => { sameTickDone = true; });
      latest.setAtTop(false);
      await flushMicrotasks();
    });
    expect(sameTickDone).toBe(true);
    expect(vi.mocked(fetchUsageEvents).mock.calls.length).toBe(httpCallsBefore);
  });

  it('recovers via online after a failed !hasBaseline refresh and never cancels initial baseline on programmatic setAtTop(false)', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(fetchUsageEvents)
      .mockRejectedValueOnce(new ApiError('offline', 500))
      .mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'))
      .mockResolvedValueOnce(baseline([event('20')], { liveCursor: 'live-20' }));

    await mount();
    expect(latest.error).toBe('offline');

    let refreshPromise!: Promise<void>;
    await act(async () => { refreshPromise = latest.refresh(); });
    await act(async () => { await refreshPromise; await flushMicrotasks(); });
    expect(latest.error).toBe('COSTS_BUSY');
    expect(latest.events).toEqual([]);

    // !hasBaseline 下 refresh 失败后触发 online，应立即自愈拉取首屏。
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await flushMicrotasks();
    });
    expect(fetchUsageEvents).toHaveBeenCalledTimes(3);
    expect(latest.events.map((row) => row.id)).toEqual(['20']);
    expect(latest.error).toBe('');

    // 切换筛选进入新的 !hasBaseline 首屏加载时，程序化 setAtTop(false) 绝不能取消首屏 HTTP。
    let resolveInitial!: (value: UsageEventsResponse) => void;
    vi.mocked(fetchUsageEvents).mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }));
    await mount({ model: 'fresh-scope' });
    const initialSignal = vi.mocked(fetchUsageEvents).mock.lastCall![1] as AbortSignal;
    await act(async () => { latest.setAtTop(false); await flushMicrotasks(); });
    expect(initialSignal.aborted).toBe(false);
    await act(async () => {
      resolveInitial(baseline([event('21')], { liveCursor: 'live-21' }));
      await flushMicrotasks();
    });
    expect(latest.events.map((row) => row.id)).toEqual(['21']);
    expect(latest.loading).toBe(false);
  });

  it('clears residual non-reading error on normal periodic heartbeat or flushed append in latest mode', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchUsageEvents).mockResolvedValueOnce(baseline([event('5')], { liveCursor: 'live-5', total: 1 }));
    await mount();
    await emit(0, 'ready', bounds);

    // 终态错误退回 latest 并留下错误提示；SSE 重连后 busy 心跳不清错，正常周期心跳与新上屏批次清错。
    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new ApiError('bad request', 400));
    let refreshPromise!: Promise<void>;
    await act(async () => { refreshPromise = latest.refresh(); });
    await act(async () => { await refreshPromise; await flushMicrotasks(); });
    expect(latest.error).toBe('bad request');
    expect(openUsageEventsLive).toHaveBeenCalledTimes(2);

    await emit(1, 'ready', bounds);
    await emit(1, 'heartbeat', { ...bounds, busy: true });
    expect(latest.error).toBe('bad request');
    await emit(1, 'heartbeat', { ...bounds, busy: false, total_count: 1 });
    expect(latest.error).toBe('');

    vi.mocked(fetchUsageEvents).mockRejectedValueOnce(new ApiError('bad request again', 400));
    await act(async () => { refreshPromise = latest.refresh(); });
    await act(async () => { await refreshPromise; await flushMicrotasks(); });
    expect(latest.error).toBe('bad request again');
    await emit(2, 'ready', bounds);
    await emit(2, 'append', { ...bounds, events: [event('6')], live_cursor: 'live-6' });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(latest.events.map((row) => row.id)).toEqual(['6', '5']);
    expect(latest.error).toBe('');
  });
});
