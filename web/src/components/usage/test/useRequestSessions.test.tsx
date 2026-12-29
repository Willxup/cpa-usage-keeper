// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fetchUsageSessions, openUsageEventsLive } from '@/lib/api';
import type { UsageSessionsResponse } from '@/lib/types';
import { useRequestSessions } from '../useRequestSessions';
import { sessionFixture, sessionsResponseFixture } from './requestSessionsFixture';

vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), fetchUsageSessions: vi.fn(), openUsageEventsLive: vi.fn() }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let latest: ReturnType<typeof useRequestSessions>;
const auth = vi.fn();
function Harness({ enabled = true, apiKeyId = '1', range = '24h' }: { enabled?: boolean; apiKeyId?: string; range?: '24h' | '7d' }) {
  const result = useRequestSessions({ enabled, apiKeyId, request: { range }, onAuthRequired: auth });
  useEffect(() => { latest = result; });
  return <div>{result.sessions.map((row) => row.id).join(',')}</div>;
}

describe('on-demand root sessions', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => { vi.mocked(fetchUsageSessions).mockReset().mockResolvedValue(sessionsResponseFixture()); auth.mockReset(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
  const render = async (props = {}) => { await act(async () => root.render(<Harness {...props} />)); };

  it('loads ten complete rows, appends stably, guards duplicate clicks and never opens a stream or polls', async () => {
    await render();
    expect(latest.sessions).toHaveLength(10);
    expect(latest.sessions[0].tokens.total_tokens).toBe(500);
    let resolve!: (page: UsageSessionsResponse) => void;
    vi.mocked(fetchUsageSessions).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    let pending!: Promise<void>;
    await act(async () => { pending = latest.loadMore(); void latest.loadMore(); });
    expect(fetchUsageSessions).toHaveBeenCalledTimes(2);
    const duplicate = sessionFixture({ id: 'session-0', tokens: { ...sessionFixture().tokens, total_tokens: 999999 } });
    await act(async () => { resolve({ ...sessionsResponseFixture(10), sessions: [duplicate, ...sessionsResponseFixture(10).sessions] }); await pending; });
    expect(latest.sessions).toHaveLength(20);
    expect(latest.sessions[0].tokens.total_tokens).toBe(500);
    expect(latest.sessions.map((row) => row.id)).toEqual(Array.from({ length: 20 }, (_, i) => `session-${i}`));
    expect(vi.mocked(fetchUsageSessions).mock.calls[1][1]?.cursor).toBe('cursor-10');
    vi.useFakeTimers();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(300_000); });
    expect(fetchUsageSessions).toHaveBeenCalledTimes(2);
    expect(openUsageEventsLive).not.toHaveBeenCalled();
  });

  it('retains rows and cursor on continuation error; retry finishes with fewer than ten rows', async () => {
    await render(); const first = latest.sessions;
    vi.mocked(fetchUsageSessions).mockRejectedValueOnce(new Error('next failed'));
    await act(async () => latest.loadMore());
    expect(latest.sessions).toBe(first);
    expect(latest.loadMoreError).toBe('next failed');
    expect(latest.cursor).toBe('cursor-10');
    vi.mocked(fetchUsageSessions).mockResolvedValueOnce(sessionsResponseFixture(10, 3, 13));
    await act(async () => latest.loadMore());
    expect(latest.sessions).toHaveLength(13);
    expect(latest.totalCount).toBe(23);
    expect(latest.hasMore).toBe(false);
    expect(latest.loadMoreError).toBe('');
    expect(vi.mocked(fetchUsageSessions).mock.calls[2][1]?.cursor).toBe('cursor-10');
  });

  it('manual refresh replaces the first batch; failed refresh keeps same-scope data and update time', async () => {
    await render(); const previous = latest.sessions; const time = latest.lastUpdated;
    vi.mocked(fetchUsageSessions).mockRejectedValueOnce(new ApiError('Cost busy', 503, 'costs_busy'));
    await act(async () => latest.refresh());
    expect(latest.sessions).toBe(previous);
    expect(latest.lastUpdated).toBe(time);
    expect(latest.error).toBe('COSTS_BUSY');
    vi.mocked(fetchUsageSessions).mockResolvedValueOnce(sessionsResponseFixture(20, 3));
    await act(async () => latest.refresh());
    expect(latest.sessions.map((row) => row.id)).toEqual(['session-20', 'session-21', 'session-22']);
    expect(vi.mocked(fetchUsageSessions).mock.calls[2][1]?.cursor).toBeUndefined();
  });

  it('cancels previous scope, hides old data immediately and ignores an old response even if abort is ignored', async () => {
    await render();
    let resolve!: (page: UsageSessionsResponse) => void;
    vi.mocked(fetchUsageSessions).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    let pending!: Promise<void>;
    await act(async () => { pending = latest.loadMore(); });
    const signal = vi.mocked(fetchUsageSessions).mock.calls[1][1]?.signal;
    let newResolve!: (page: UsageSessionsResponse) => void;
    vi.mocked(fetchUsageSessions).mockImplementationOnce(() => new Promise((done) => { newResolve = done; }));
    await render({ apiKeyId: '2', range: '7d' });
    expect(signal?.aborted).toBe(true);
    expect(latest.sessions).toEqual([]);
    expect(latest.lastUpdated).toBeNull();
    await act(async () => { resolve(sessionsResponseFixture(10)); await pending; newResolve(sessionsResponseFixture(30, 3, 3)); });
    expect(latest.sessions.map((row) => row.id)).toEqual(['session-30', 'session-31', 'session-32']);
  });

  it('keeps loaded sessions while disabled, cancels in-flight reads and refreshes without automatic activity', async () => {
    await render();
    await render({ enabled: false });
    await render();
    expect(fetchUsageSessions).toHaveBeenCalledTimes(1);
    expect(latest.sessions).toHaveLength(10);
    let resolve!: (page: UsageSessionsResponse) => void;
    vi.mocked(fetchUsageSessions).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    let pending!: Promise<void>;
    await act(async () => { pending = latest.loadMore(); });
    await render({ enabled: false });
    expect(vi.mocked(fetchUsageSessions).mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => { resolve(sessionsResponseFixture(10)); await pending; });
    expect(latest.sessions).toHaveLength(10);
    await render();
    expect(fetchUsageSessions).toHaveBeenCalledTimes(2);
  });

  it('reports initial errors and routes unauthorized responses through existing auth callback', async () => {
    vi.mocked(fetchUsageSessions).mockRejectedValueOnce(new ApiError('sign in', 401));
    await render();
    expect(latest.error).toBe('AUTH_REQUIRED');
    expect(latest.loading).toBe(false);
    expect(auth).toHaveBeenCalledOnce();
    vi.mocked(fetchUsageSessions).mockResolvedValueOnce(sessionsResponseFixture());
    await act(async () => latest.refresh());
    expect(latest.error).toBe('');
    expect(latest.sessions).toHaveLength(10);
  });
});
