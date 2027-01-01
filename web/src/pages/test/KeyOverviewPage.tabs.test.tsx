// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import overviewStyles from '@/components/usage/OverviewActivity.module.scss';
import realtimeStyles from '@/components/usage/OverviewRealtime.module.scss';
import statStyles from '@/components/usage/StatCards.module.scss';
import comparisonStyles from '@/components/usage/UsageComparisonCharts.module.scss';
import { buildUsageActivityFixture } from '@/components/usage/test/activityFixtures';
import i18n from '@/i18n';
import { isKeyViewerPath, KEY_VIEWER_PAGE_PATHS } from '@/features/key-viewer/navigation';
import { ApiError } from '@/lib/api';
import type { OverviewRealtimeBlock, UsageActivityResponse, UsageOverviewComparisons, UsageOverviewResponse } from '@/lib/types';

const api = vi.hoisted(() => ({ fetchKeyOverview: vi.fn(), fetchKeyOverviewRealtime: vi.fn(), fetchKeyActivity: vi.fn(), fetchUsageOverviewComparisons: vi.fn() }));
vi.mock('@/components/dashboard/BackToTop', () => ({ BackToTop: () => null }));
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), ...api }));
vi.mock('react-chartjs-2', () => ({ Bar: () => null, Chart: () => null, Doughnut: () => null, Line: () => null, Scatter: () => null }));
import { KeyOverviewPage } from '../KeyOverviewPage';

const buildKeyOverviewSnapshot = (requests: number, cost: number, day = '03'): UsageOverviewResponse => ({
  timezone: 'Asia/Shanghai',
  usage: { total_requests: requests, success_count: requests, failure_count: 0, total_tokens: requests * 20 },
  summary: {
    rpm: .2, tpm: 4, input_tokens: requests * 12, reasoning_tokens: 0,
    cache_read_tokens: 0, cache_creation_tokens: 0, total_cost: cost, cost_available: true,
  },
  series: {
    buckets: [`2026-06-${day}T03:00:00Z`], tokens: [requests * 20], requests: [requests],
    rpm: [.2], tpm: [4], cost: [cost], cache_read_rate: [0],
  },
});

const buildRealtimeSnapshot = (window: '15m' | '30m' | '60m'): OverviewRealtimeBlock => ({
  window,
  timezone: 'UTC',
  bucket_seconds: 30,
  window_start: '2026-06-09T11:55:00Z',
  window_end: '2026-06-09T12:10:00Z',
  token_velocity: [{ bucket: '2026-06-09T11:55:00Z', tokens_per_minute: 120, tokens: 60, cost: 0.01 }],
  latency_scatter: { points: [{ ttft_ms: 120, latency_ms: 480 }], total_points: 1, p95_ttft_ms: 120, p95_latency_ms: 480, max_ttft_ms: 120, max_latency_ms: 480 },
  current_usage: { models: [{ key: 'gpt-5', label: 'gpt-5', tokens: 60, requests: 1, share: 100, cost: 0.01 }], api_keys: [], credentials: [], ai_providers: [] },
  request_level: [{ bucket: '2026-06-09T11:55:00Z', requests_per_minute: 2, requests: 1 }],
  cache_level: [{ bucket: '2026-06-09T11:55:00Z', cache_read_rate: 25, cache_read_tokens: 10, cache_creation_tokens: 0, input_tokens: 40 }],
} as OverviewRealtimeBlock);

it('routes and loads only the selected Key Viewer tab and cancels inactive requests', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await i18n.changeLanguage('en');
  localStorage.clear();
  Object.values(api).forEach((mock) => mock.mockReset().mockReturnValue(new Promise(() => undefined)));
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    expect(Object.keys(KEY_VIEWER_PAGE_PATHS).slice(0, 2)).toEqual(['overview', 'realtime']);
    expect(isKeyViewerPath('/key-realtime')).toBe(true);
    await act(async () => root.render(<KeyOverviewPage onNavigate={() => undefined} />));
    expect(api.fetchKeyOverview).toHaveBeenCalledOnce();
    expect(api.fetchKeyOverviewRealtime).not.toHaveBeenCalled();
    expect(api.fetchKeyActivity).toHaveBeenCalledOnce();
    expect(api.fetchUsageOverviewComparisons).toHaveBeenCalledOnce();
    const overviewSignal = api.fetchKeyOverview.mock.calls[0][1] as AbortSignal;
    const comparisonSignal = api.fetchUsageOverviewComparisons.mock.calls[0][1].signal as AbortSignal;
    await act(async () => root.render(<KeyOverviewPage page="realtime" onNavigate={() => undefined} />));
    expect(overviewSignal.aborted).toBe(true);
    expect(comparisonSignal.aborted).toBe(true);
    expect(api.fetchKeyOverviewRealtime).toHaveBeenCalledOnce();
    expect(api.fetchKeyOverview).toHaveBeenCalledOnce();
    expect(api.fetchKeyActivity).toHaveBeenCalledOnce();
    expect(api.fetchUsageOverviewComparisons).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-time-range-trigger]')).toBeNull();
    const realtimeSignal = api.fetchKeyOverviewRealtime.mock.calls[0][0].signal as AbortSignal;
    await act(async () => root.render(<KeyOverviewPage onNavigate={() => undefined} />));
    expect(realtimeSignal.aborted).toBe(true);
    expect(api.fetchKeyOverview).toHaveBeenCalledTimes(2);
    expect(api.fetchUsageOverviewComparisons).toHaveBeenCalledTimes(2);
    expect(api.fetchKeyOverviewRealtime).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); container.remove(); localStorage.clear(); }
});

it('shows Key Viewer overview skeletons immediately without a loading overlay across initial load, range switches, and COSTS_BUSY without deadlocking', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await i18n.changeLanguage('en');
  localStorage.clear();
  api.fetchKeyOverview.mockReset();
  api.fetchKeyOverviewRealtime.mockReset();
  api.fetchKeyActivity.mockReset();
  api.fetchUsageOverviewComparisons.mockReset();

  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-06-03T03:58:00Z'));
  const initialOverview = Promise.withResolvers<UsageOverviewResponse>();
  const initialActivity = Promise.withResolvers<UsageActivityResponse>();
  const initialComparisons = Promise.withResolvers<UsageOverviewComparisons>();
  const rangeSwitchOverview = Promise.withResolvers<UsageOverviewResponse>();
  const rangeSwitchComparisons = Promise.withResolvers<UsageOverviewComparisons>();
  api.fetchKeyOverview
    .mockReturnValueOnce(initialOverview.promise)
    .mockReturnValueOnce(rangeSwitchOverview.promise);
  api.fetchKeyActivity
    .mockReturnValueOnce(initialActivity.promise)
    .mockResolvedValue(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
  api.fetchUsageOverviewComparisons
    .mockReturnValueOnce(initialComparisons.promise)
    .mockReturnValueOnce(rangeSwitchComparisons.promise)
    .mockResolvedValue({ models: [], api_keys: [], credentials: [], ai_providers: [] });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // 首帧（useEffect 尚未执行）即直接渲染三段骨架屏，不出现遮罩、0 值卡片或 — 占位。
    const preEffectHost = document.createElement('div');
    preEffectHost.innerHTML = renderToStaticMarkup(<KeyOverviewPage onNavigate={() => undefined} />);
    const preEffectSections = Array.from(preEffectHost.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(preEffectSections).toHaveLength(3);
    expect(preEffectSections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(Array.from(preEffectSections[0].querySelectorAll(`.${statStyles.value}`)).some((node) => node.textContent === '0' || node.textContent === '—')).toBe(false);
    expect(preEffectSections[1].querySelector(`.${overviewStyles.skeleton}`)).not.toBeNull();
    expect(preEffectSections[1].querySelector(`.${overviewStyles.empty}`)).toBeNull();
    expect(preEffectSections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
    expect(preEffectSections[2].querySelector(`.${comparisonStyles.empty}`)).toBeNull();

    await act(async () => root.render(<KeyOverviewPage onNavigate={() => undefined} />));

    // 首帧直接以 ready 态呈现三段骨架屏，不显示毛玻璃遮罩，也不闪出 0 值卡片或 — 占位。
    const sections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(sections).toHaveLength(3);
    expect(sections.map((node) => node.dataset.sectionEnter)).toEqual(['ready', 'ready', 'ready']);
    expect(sections[0].classList.contains(overviewStyles.overviewEnterStep0)).toBe(true);
    expect(sections[1].classList.contains(overviewStyles.overviewEnterStep1)).toBe(true);
    expect(sections[2].classList.contains(overviewStyles.overviewEnterStep2)).toBe(true);
    expect(sections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(sections[1].querySelector(`.${overviewStyles.skeleton}`)).not.toBeNull();
    expect(sections[1].querySelector(`.${overviewStyles.empty}`)).toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.empty}`)).toBeNull();

    await act(async () => {
      initialActivity.resolve(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
      initialComparisons.resolve({ models: [], api_keys: [], credentials: [], ai_providers: [] });
      await Promise.all([initialActivity.promise, initialComparisons.promise]);
    });

    await act(async () => {
      clock.mockReturnValue(Date.parse('2026-06-03T04:15:00Z'));
      initialOverview.resolve(buildKeyOverviewSnapshot(12, 1.25));
      await initialOverview.promise;
    });

    expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(sections);
    expect(sections[0].querySelector(`.${statStyles.skeleton}`)).toBeNull();
    expect(sections[1].querySelector(`.${overviewStyles.skeleton}`)).toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();

    expect(sections[0].textContent).toContain('Now 12:15 · 240');
    const timeline = Array.from(sections[1].querySelectorAll('button')).find(button => button.textContent === 'Timeline')!;
    await act(async () => timeline.click());
    expect(sections[1].textContent).toContain('Now 11:58');
    const distribution = sections[2];
    expect(Array.from(distribution.querySelectorAll<HTMLElement>('[data-dimension]'), el => el.dataset.dimension))
      .toEqual(['models', 'api_keys']);
    await act(async () => distribution.querySelector<HTMLButtonElement>('[data-dimension="api_keys"]')!.click());
    await act(async () => distribution.querySelector<HTMLButtonElement>('[aria-label="Show 100% share"]')!.click());
    expect(api.fetchKeyActivity).toHaveBeenCalledOnce();
    expect(api.fetchKeyOverview).toHaveBeenCalledOnce();
    expect(api.fetchUsageOverviewComparisons).toHaveBeenCalledOnce();
    clock.mockReturnValue(Date.parse('2026-06-03T04:18:00Z'));

    // 同页切换时间范围时无遮罩，StatCards 与对比图平滑切回骨架屏且维持 ready 态不重播入场。
    const trigger = container.querySelector<HTMLButtonElement>('[data-time-range-trigger]')!;
    await act(async () => trigger.click());
    expect(sections[0].textContent).toContain('Now 12:15 · 240');
    const yesterdayButton = document.body.querySelector<HTMLButtonElement>('[data-time-range-mode="yesterday"]')!;
    await act(async () => yesterdayButton.click());

    expect(api.fetchKeyOverview).toHaveBeenCalledTimes(2);
    expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(sections);
    expect(sections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();

    await act(async () => {
      rangeSwitchOverview.resolve(buildKeyOverviewSnapshot(24, 2.5, '02'));
      rangeSwitchComparisons.resolve({ models: [], api_keys: [], credentials: [], ai_providers: [] });
      await Promise.all([rangeSwitchOverview.promise, rangeSwitchComparisons.promise]);
    });

    expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(sections);
    expect(sections[0].querySelector(`.${statStyles.skeleton}`)).toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();

    expect(sections[0].textContent).toContain('Even pace');
    expect(sections[0].textContent).not.toContain('Projected day');

    // 卸载重进遇到首次 COSTS_BUSY 时，全程无遮罩，骨架屏在等待及 busy 期间保持可见，且提示直接呈现而不死锁。
    await act(async () => root.unmount());
    const busyInitial = Promise.withResolvers<UsageOverviewResponse>();
    const busyRefresh = Promise.withResolvers<UsageOverviewResponse>();
    const busyComparisonsInitial = Promise.withResolvers<UsageOverviewComparisons>();
    const busyComparisonsRefresh = Promise.withResolvers<UsageOverviewComparisons>();
    api.fetchKeyOverview
      .mockReturnValueOnce(busyInitial.promise)
      .mockReturnValueOnce(busyRefresh.promise);
    api.fetchUsageOverviewComparisons
      .mockReturnValueOnce(busyComparisonsInitial.promise)
      .mockReturnValueOnce(busyComparisonsRefresh.promise);
    const remountRoot = createRoot(container);

    try {
      await act(async () => remountRoot.render(<KeyOverviewPage onNavigate={() => undefined} />));
      const remountedSections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
      expect(remountedSections).toHaveLength(3);
      expect(remountedSections[0]).not.toBe(sections[0]);
      expect(remountedSections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
      expect(remountedSections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();

      await act(async () => {
        const busyError = () => new ApiError('Cost statistics are being updated', 503, 'costs_busy');
        busyInitial.reject(busyError());
        busyComparisonsInitial.reject(busyError());
        await Promise.allSettled([busyInitial.promise, busyComparisonsInitial.promise]);
      });

      expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Costs are updating');
      expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(remountedSections);
      expect(remountedSections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
      expect(remountedSections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
      expect(container.querySelector('[data-load-failure]')).toBeNull();

      const refreshButton = container.querySelector<HTMLButtonElement>('[data-dashboard-refresh]')!;
      await act(async () => refreshButton.click());
      expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(remountedSections);

      await act(async () => {
        const busyError = () => new ApiError('Cost statistics are being updated', 503, 'costs_busy');
        busyRefresh.reject(busyError());
        busyComparisonsRefresh.reject(busyError());
        await Promise.allSettled([busyRefresh.promise, busyComparisonsRefresh.promise]);
      });

      expect(remountedSections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
      expect(remountedSections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
      expect(container.querySelector('[data-load-failure]')).toBeNull();
      expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Costs are updating');
    } finally {
      await act(async () => remountRoot.unmount());
    }
  } finally {
    clock.mockRestore();
    container.remove();
    localStorage.clear();
  }
});

it('holds Key Viewer realtime in loading state before initial fetch and across window switches', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await i18n.changeLanguage('en');
  localStorage.clear();
  api.fetchKeyOverview.mockReset();
  api.fetchKeyOverviewRealtime.mockReset();
  api.fetchKeyActivity.mockReset();
  api.fetchUsageOverviewComparisons.mockReset();

  const initialRealtime = Promise.withResolvers<OverviewRealtimeBlock>();
  const switchedRealtime = Promise.withResolvers<OverviewRealtimeBlock>();
  api.fetchKeyOverviewRealtime
    .mockReturnValueOnce(initialRealtime.promise)
    .mockReturnValueOnce(switchedRealtime.promise);

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let sawGridBeforeResolve = false;
  const observer = new MutationObserver(() => {
    if (container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)) {
      sawGridBeforeResolve = true;
    }
  });
  observer.observe(container, { childList: true, subtree: true });

  try {
    await act(async () => root.render(<KeyOverviewPage page="realtime" onNavigate={() => undefined} />));

    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).not.toBeNull();
    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).toBeNull();
    expect(sawGridBeforeResolve).toBe(false);

    await act(async () => {
      initialRealtime.resolve(buildRealtimeSnapshot('15m'));
      await initialRealtime.promise;
    });

    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).toBeNull();
    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).not.toBeNull();

    // 切换时间窗口时直接进入加载占位，不得在 useEffect 启动前先闪出空 5 卡网格。
    sawGridBeforeResolve = false;
    const window30mButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === '30m')!;
    expect(window30mButton).toBeDefined();
    await act(async () => window30mButton.click());

    expect(api.fetchKeyOverviewRealtime).toHaveBeenCalledTimes(2);
    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).not.toBeNull();
    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).toBeNull();
    expect(sawGridBeforeResolve).toBe(false);

    await act(async () => {
      switchedRealtime.resolve(buildRealtimeSnapshot('30m'));
      await switchedRealtime.promise;
    });

    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).toBeNull();
    expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).not.toBeNull();
  } finally {
    observer.disconnect();
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
  }
});

it('keeps failed first-load Key Viewer cards still while the next automatic refresh runs', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await i18n.changeLanguage('en');
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  api.fetchKeyOverview.mockReset().mockRejectedValueOnce(new Error('offline')).mockReturnValue(new Promise(() => undefined));
  api.fetchKeyActivity.mockReset().mockResolvedValue(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
  api.fetchUsageOverviewComparisons.mockReset().mockResolvedValue({ models: [], api_keys: [], credentials: [], ai_providers: [] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<KeyOverviewPage onNavigate={() => undefined} />));
    const cards = () => container.querySelector('[data-section-enter]')!;
    expect(cards().getAttribute('aria-busy')).toBe('false');
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api.fetchKeyOverview).toHaveBeenCalledTimes(2);
    expect(cards().getAttribute('aria-busy')).toBe('false');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.useRealTimers();
  }
});

it('shows LoadState failure in Key Viewer usage distribution on non-busy comparison failure', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await i18n.changeLanguage('en');
  localStorage.clear();
  api.fetchKeyOverview.mockReset().mockResolvedValue(buildKeyOverviewSnapshot(12, 1.25));
  api.fetchKeyActivity.mockReset().mockResolvedValue(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
  api.fetchUsageOverviewComparisons.mockReset().mockRejectedValueOnce(new Error('Comparisons failed'));

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<KeyOverviewPage onNavigate={() => undefined} />));
    const sections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(sections).toHaveLength(3);
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();
    expect(sections[2].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load the usage distribution.');
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
  }
});
