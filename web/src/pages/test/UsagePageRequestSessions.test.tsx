// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { triggerHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { ApiError } from '@/lib/api';
import type { UsageEventsResponse } from '@/lib/types';
import { serializeUsageRangeState } from '@/utils/usage/customRange';
import { sessionsResponseFixture } from '@/components/usage/test/requestSessionsFixture';
import { requestEventsBaselinePage, requestEventsLiveReady } from './requestEventsLiveFixture';

const api = vi.hoisted(() => ({ fetchUsageSessions: vi.fn(), openUsageEventsLive: vi.fn(), fetchCpaApiKeyOptions: vi.fn(), fetchUsageEventModelFilterOptions: vi.fn(), fetchUsageEventSourceFilterOptions: vi.fn() }));
vi.mock('react-chartjs-2', () => ({ Bar: () => null, Chart: () => null, Doughnut: () => null, Line: () => null, Scatter: () => null }));
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), ...api, fetchUsageEvents: async () => requestEventsBaselinePage(detail), fetchStatus: async () => ({ timezone: 'Asia/Shanghai' }), fetchVersion: async () => ({ version: 'test' }) }));
import { UsagePage, REQUEST_EVENTS_PREFERENCES_STORAGE_KEY } from '../UsagePage';

const detail: UsageEventsResponse = { events: [{ id: '1', timestamp: '2026-11-10T16:00:00+08:00', model: 'gpt-5', source: 'Credential', failed: false, latency_ms: 10, tokens: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 2 } }], total_count: 1, page: 1, page_size: 50, total_pages: 1, has_more: false };

describe('request events session view integration', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await i18n.changeLanguage('en'); localStorage.clear(); window.history.replaceState(null, '', '/request-events');
    localStorage.setItem('cli-proxy-usage-time-range-v1', '24h');
    localStorage.setItem('cli-proxy-usage-api-key-filter-v1', '11');
    localStorage.setItem(REQUEST_EVENTS_PREFERENCES_STORAGE_KEY, JSON.stringify({ version: 9, filters: { model: 'gpt-5', source: 'source-1', result: 'failed' }, visibleColumnIds: ['timestamp', 'source', 'model', 'total_tokens'] }));
    api.fetchUsageSessions.mockReset().mockResolvedValue(sessionsResponseFixture());
    api.openUsageEventsLive.mockReset().mockImplementation(async (_request, _options, signal) => requestEventsLiveReady(signal));
    api.fetchCpaApiKeyOptions.mockReset().mockResolvedValue({ options: [{ id: '11', label: 'Main key' }, { id: '22', label: 'Second key' }] });
    api.fetchUsageEventModelFilterOptions.mockReset().mockResolvedValue({ models: ['gpt-5'] });
    api.fetchUsageEventSourceFilterOptions.mockReset().mockResolvedValue({ sources: [{ value: 'source-1', label: 'Credential' }] });
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.restoreAllMocks(); });
  const view = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-request-events-view-switch] button')).find((node) => node.textContent === name)!;
  const card = () => container.querySelector<HTMLElement>('[data-request-sessions-card]')!;
  const clickText = async (node: Element, text: string) => { const button = Array.from(node.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent?.trim() === text)!; expect(button).toBeDefined(); await act(async () => button.click()); };

  it.each(['', '?embed=cpamc'])('keeps detail preferences, pauses hidden subscriptions, locally expands and preserves session reading position %s', async (search) => {
    window.history.replaceState(null, '', '/request-events' + search);
    await act(async () => root.render(<UsagePage />));
    expect(api.fetchUsageSessions).not.toHaveBeenCalled();
    expect(api.openUsageEventsLive).toHaveBeenCalledOnce();
    const preferences = localStorage.getItem(REQUEST_EVENTS_PREFERENCES_STORAGE_KEY);
    await act(async () => view('Sessions').click());
    expect(api.openUsageEventsLive.mock.calls[0][2].aborted).toBe(true);
    expect(api.fetchUsageSessions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ range: '24h' }), expect.objectContaining({ apiKeyId: '11', cursor: undefined, signal: expect.any(AbortSignal) }));
    const options = api.fetchUsageSessions.mock.calls[0][1];
    expect(options).not.toHaveProperty('model'); expect(options).not.toHaveProperty('source'); expect(options).not.toHaveProperty('result');
    expect(card().querySelectorAll('tbody tr')).toHaveLength(10);
    expect(card().querySelectorAll('th')).toHaveLength(10);
    expect(container.querySelector('time')?.textContent).toBe('Updated 16:40:00');
    const filterCalls = api.fetchUsageEventModelFilterOptions.mock.calls.length;
    const localCalls = api.fetchUsageSessions.mock.calls.length;
    await clickText(card(), 'Primary credential+1');
    expect(document.querySelector('[data-session-composition="source"]')).not.toBeNull();
    expect(api.fetchUsageSessions).toHaveBeenCalledTimes(localCalls);
    const viewport = card().querySelector<HTMLElement>('[role="region"]')!;
    viewport.scrollTop = 180;
    viewport.scrollLeft = 70;
    api.fetchUsageSessions.mockResolvedValueOnce({ ...sessionsResponseFixture(10), data_time: '2026-11-10T16:49:00+08:00' });
    await clickText(card(), 'Load more');
    expect(card().querySelectorAll('tbody tr')).toHaveLength(20);
    expect(viewport.scrollTop).toBe(180);
    expect(container.querySelector('time')?.textContent).toBe('Updated 16:40:00');
    await act(async () => view('Details').click());
    expect(document.querySelector('[data-session-composition]')).toBeNull();
    expect(api.openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(REQUEST_EVENTS_PREFERENCES_STORAGE_KEY)).toBe(preferences);
    await act(async () => view('Sessions').click());
    expect(card().querySelectorAll('tbody tr')).toHaveLength(20);
    expect(viewport.scrollTop).toBe(180);
    expect(api.fetchUsageSessions).toHaveBeenCalledTimes(2);
    expect(api.openUsageEventsLive.mock.lastCall![2].aborted).toBe(true);
    const nextFilters = api.fetchUsageEventModelFilterOptions.mock.calls.length;
    expect(nextFilters).toBe(filterCalls + 1);
    api.fetchUsageSessions.mockResolvedValueOnce({ ...sessionsResponseFixture(), data_time: '2026-11-10T16:50:00+08:00' });
    await act(async () => triggerHeaderRefresh());
    expect(card().querySelectorAll('tbody tr')).toHaveLength(10);
    expect(viewport.scrollTop).toBe(0);
    expect(viewport.scrollLeft).toBe(70);
    expect(container.querySelector('time')?.textContent).toBe('Updated 16:50:00');
    expect(api.fetchUsageEventModelFilterOptions).toHaveBeenCalledTimes(nextFilters);
    expect(api.openUsageEventsLive).toHaveBeenCalledTimes(2);
    expect(api.fetchUsageSessions.mock.lastCall![1].cursor).toBeUndefined();
  });

  it('refresh failure retains loaded rows/time and a new top API Key starts a clean session scope', async () => {
    await act(async () => root.render(<UsagePage />));
    await act(async () => view('Sessions').click());
    const oldTime = container.querySelector('time')?.dateTime;
    const viewport = card().querySelector<HTMLElement>('[role="region"]')!;
    viewport.scrollTop = 120;
    api.fetchUsageSessions.mockRejectedValueOnce(new Error('session query failed'));
    await act(async () => triggerHeaderRefresh());
    expect(viewport.scrollTop).toBe(120);
    expect(card().querySelectorAll('tbody tr')).toHaveLength(10);
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed');
    expect(container.textContent).not.toContain('session query failed');
    expect(container.querySelector('time')?.dateTime).toBe(oldTime);
    const top = container.querySelector<HTMLButtonElement>('[data-dashboard-toolbar] button[aria-label^="API Key: "]')!;
    await act(async () => top.click());
    const option = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((item) => item.textContent === 'Second key')!;
    api.fetchUsageSessions.mockResolvedValueOnce(sessionsResponseFixture(30, 3, 3));
    await act(async () => option.click());
    expect(card().querySelectorAll('tbody tr')).toHaveLength(3);
    expect(api.fetchUsageSessions.mock.lastCall![1]).toMatchObject({ apiKeyId: '22', cursor: undefined });
    expect(api.openUsageEventsLive).toHaveBeenCalledOnce();
  });

  it('keeps the session card in loading state while a saved API Key is still resolving', async () => {
    let resolveKeys!: (value: { options: Array<{ id: string; label: string }> }) => void;
    api.fetchCpaApiKeyOptions.mockImplementationOnce(() => new Promise((done) => { resolveKeys = done; }));
    await act(async () => root.render(<UsagePage />));
    await act(async () => view('Sessions').click());
    expect(api.fetchUsageSessions).not.toHaveBeenCalled();
    expect(card().textContent).toContain('Loading...');
    expect(card().textContent).not.toContain('No sessions in this range');
    expect(card().textContent).not.toContain('0 sessions');
    await act(async () => resolveKeys({ options: [{ id: '11', label: 'Main key' }] }));
    expect(api.fetchUsageSessions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ range: '24h' }), expect.objectContaining({ apiKeyId: '11' }));
    expect(card().querySelectorAll('tbody tr')).toHaveLength(10);
  });

  it('recovers a 90-day custom range conflict across midnight without shrinking shared 365-day storage', async () => {
    const storedRange = serializeUsageRangeState({
      range: 'custom',
      customRange: { unit: 'day', start: '2026-08-20', end: '2026-11-17' },
      timeZone: 'Asia/Shanghai',
    });
    localStorage.setItem('cli-proxy-usage-time-range-v1', storedRange);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-11-17T23:50:00+08:00').getTime());
    await act(async () => root.render(<UsagePage />));
    await act(async () => view('Sessions').click());
    expect(api.fetchUsageSessions).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ range: 'custom', start: '2026-08-20', end: '2026-11-17' }),
      expect.objectContaining({ cursor: undefined }),
    );
    nowSpy.mockReturnValue(new Date('2026-11-18T00:05:00+08:00').getTime());
    api.fetchUsageSessions
      .mockRejectedValueOnce(new ApiError('range out of bounds', 409))
      .mockResolvedValueOnce(sessionsResponseFixture(20, 4, 4));
    await act(async () => triggerHeaderRefresh());
    expect(api.fetchUsageSessions).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: 'custom', start: '2026-08-21', end: '2026-11-17' }),
      expect.objectContaining({ cursor: undefined }),
    );
    expect(container.querySelector('[data-dashboard-status]')).toBeNull();
    expect(card().querySelectorAll('tbody tr')).toHaveLength(4);
    expect(localStorage.getItem('cli-proxy-usage-time-range-v1')).toBe(storedRange);
  });

  it('surfaces 409 error instead of hanging in loading when timezone normalization does not change query bounds', async () => {
    localStorage.setItem('cli-proxy-usage-time-range-v1', serializeUsageRangeState({
      range: 'custom',
      customRange: { unit: 'day', start: '2026-08-20', end: '2026-11-17' },
      timeZone: 'Asia/Chongqing',
    }));
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-11-17T23:59:00+08:00').getTime());
    api.fetchUsageSessions.mockRejectedValueOnce(new ApiError('server already rolled over', 409));
    await act(async () => root.render(<UsagePage />));
    await act(async () => view('Sessions').click());
    expect(card().textContent).not.toContain('Loading...');
    expect(card().querySelector('[data-load-failure]')?.textContent).toContain('Unable to load sessions');
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed');
  });
});
