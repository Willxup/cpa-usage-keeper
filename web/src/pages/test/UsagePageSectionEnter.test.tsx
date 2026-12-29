// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import credentialHealthStyles from '@/components/usage/credentials/CredentialHealthPanel.module.scss';
import credentialQuotaStyles from '@/components/usage/credentials/quota/CredentialQuota.module.scss';
import credentialStyles from '@/components/usage/credentials/CredentialSections.module.scss';
import overviewStyles from '@/components/usage/OverviewActivity.module.scss';
import realtimeStyles from '@/components/usage/OverviewRealtime.module.scss';
import statStyles from '@/components/usage/StatCards.module.scss';
import comparisonStyles from '@/components/usage/UsageComparisonCharts.module.scss';
import { buildUsageActivityFixture } from '@/components/usage/test/activityFixtures';
import i18n from '@/i18n';
import { ApiError } from '@/lib/api';
import type { CpaApiKeyOptionsResponse, OverviewRealtimeBlock, UsageActivityResponse, UsageOverviewComparisons, UsageOverviewResponse } from '@/lib/types';
import { useUsageStatsStore } from '@/stores';

const api = vi.hoisted(() => ({
  fetchCpaApiKeyOptions: vi.fn(),
  fetchUsageOverview: vi.fn(),
  fetchUsageOverviewRealtime: vi.fn(),
  fetchUsageActivity: vi.fn(),
  fetchUsageOverviewComparisons: vi.fn(),
  fetchUsageIdentitiesPage: vi.fn(),
  fetchUsageQuotaCache: vi.fn(),
}));

vi.mock('@/components/dashboard/BackToTop', () => ({
  BackToTop: () => null,
}));

vi.mock('react-chartjs-2', () => ({
  Bar: () => null,
  Chart: () => null,
  Doughnut: () => null,
  Line: () => null,
  Scatter: () => null,
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  ...api,
  fetchStatus: async () => ({ timezone: 'UTC' }),
  fetchVersion: async () => ({ version: 'test' }),
  fetchCpaApiKeySettings: async () => ({ items: [], hideApiKeyPlaintext: false }),
  fetchAuthSessions: async () => ({ items: [] }),
  fetchUsageQuotaInspectionStatus: async () => ({}),
  fetchQuotaAutoRefreshSettings: async () => ({}),
  fetchUsageQuotaResetCredits: async () => ({}),
}));

import { UsagePage } from '../UsagePage';

const overviewSnapshot = {
  timezone: 'Asia/Shanghai',
  usage: { total_requests: 12, success_count: 12, failure_count: 0, total_tokens: 240 },
  summary: {
    rpm: .2, tpm: 4, input_tokens: 160, reasoning_tokens: 0, cache_read_tokens: 0,
    cache_creation_tokens: 0, total_cost: .04, cost_available: true,
  },
  series: {
    buckets: ['2026-06-03T03:00:00Z'], tokens: [240], requests: [12], rpm: [.2], tpm: [4], cost: [.04], cache_read_rate: [0],
  },
} satisfies UsageOverviewResponse;

describe('UsagePage section-enter coordination and tab re-entry keys', () => {
  let container: HTMLDivElement;
  let root: Root;

  const navigate = async (subpath: string) => {
    const link = container.querySelector<HTMLAnchorElement>(`[data-dashboard-toolbar] a[href^="/cpa/${subpath}"]`);
    expect(link, `missing toolbar link for ${subpath}`).not.toBeNull();
    await act(async () => {
      link!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
  };

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await i18n.changeLanguage('en');
    localStorage.clear();
    useUsageStatsStore.getState().clearUsageStats();
    window.__APP_BASE_PATH__ = '/cpa';
    window.history.replaceState(null, '', '/cpa/overview');

    api.fetchCpaApiKeyOptions.mockReset().mockResolvedValue({ options: [] });
    api.fetchUsageOverview.mockReset();
    api.fetchUsageOverviewRealtime.mockReset();
    api.fetchUsageActivity.mockReset().mockResolvedValue(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
    api.fetchUsageOverviewComparisons.mockReset().mockResolvedValue({
      models: [],
      api_keys: [],
      credentials: [],
      ai_providers: [],
    });
    api.fetchUsageIdentitiesPage.mockReset().mockResolvedValue({
      identities: [],
      total_count: 0,
      total_pages: 0,
      type_counts: [
        { type: 'codex', count: 2 },
        { type: 'claude', count: 3 },
      ],
    });
    api.fetchUsageQuotaCache.mockReset().mockResolvedValue({ items: [] });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    delete window.__APP_BASE_PATH__;
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    useUsageStatsStore.getState().clearUsageStats();
    vi.restoreAllMocks();
  });

  it('keeps failed first-load cards still while the next automatic refresh runs', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      api.fetchUsageOverview.mockReset().mockRejectedValueOnce(new Error('offline')).mockReturnValue(new Promise(() => {}));
      api.fetchUsageActivity.mockReset().mockRejectedValueOnce(new Error('offline')).mockReturnValue(new Promise(() => {}));
      api.fetchUsageOverviewComparisons.mockReset().mockRejectedValueOnce(new Error('offline')).mockReturnValue(new Promise(() => {}));
      await act(async () => root.render(<UsagePage />));
      const sections = () => Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
      expect(sections()).toHaveLength(3);
      expect(sections()[0].getAttribute('aria-busy')).toBe('false');
      expect(sections()[0].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load usage statistics.');
      expect(sections()[1].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load recent activity.');
      expect(sections()[2].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load the usage distribution.');

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(api.fetchUsageOverview).toHaveBeenCalledTimes(2);
      expect(api.fetchUsageActivity).toHaveBeenCalledTimes(2);
      expect(api.fetchUsageOverviewComparisons).toHaveBeenCalledTimes(2);
      const retryingSections = sections();
      expect(retryingSections[0].getAttribute('aria-busy')).toBe('false');
      expect(retryingSections[0].getAttribute('data-section-enter')).toBe('ready');
      expect(retryingSections[1].querySelector('[aria-busy="true"]')).not.toBeNull();
      expect(retryingSections[2].getAttribute('aria-busy')).toBe('true');
      expect(retryingSections[0].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load usage statistics.');
      expect(retryingSections[1].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load recent activity.');
      expect(retryingSections[2].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load the usage distribution.');
      expect(retryingSections[0].querySelector(`.${statStyles.skeleton}`)).toBeNull();
      expect(retryingSections[1].querySelector(`.${overviewStyles.skeleton}`)).toBeNull();
      expect(retryingSections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows all three overview skeleton sections immediately without a loading overlay, never flashes placeholder dashes or zero cards, and preserves sections on refresh', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-06-03T03:58:00Z'));
    const initialOverview = Promise.withResolvers<UsageOverviewResponse>();
    const initialActivity = Promise.withResolvers<UsageActivityResponse>();
    const initialComparisons = Promise.withResolvers<UsageOverviewComparisons>();
    api.fetchUsageOverview.mockReturnValueOnce(initialOverview.promise);
    api.fetchUsageActivity.mockReturnValueOnce(initialActivity.promise);
    api.fetchUsageOverviewComparisons.mockReturnValueOnce(initialComparisons.promise);

    // 首帧（useEffect 尚未执行）即直接渲染三段骨架屏，且不出现遮罩、— 或 0 值卡片。
    const preEffectHost = document.createElement('div');
    preEffectHost.innerHTML = renderToStaticMarkup(<UsagePage />);
    const preEffectSections = Array.from(preEffectHost.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(preEffectSections).toHaveLength(3);
    expect(preEffectSections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(Array.from(preEffectSections[0].querySelectorAll(`.${statStyles.value}`)).some((node) => node.textContent === '0' || node.textContent === '—')).toBe(false);
    expect(preEffectSections[1].querySelector(`.${overviewStyles.skeleton}`)).not.toBeNull();
    expect(preEffectSections[1].querySelector(`.${overviewStyles.empty}`)).toBeNull();
    expect(preEffectSections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
    expect(preEffectSections[2].querySelector(`.${comparisonStyles.empty}`)).toBeNull();

    await act(async () => root.render(<UsagePage />));

    // 首次无缓存加载直接呈现三个可见骨架屏，不再盖毛玻璃遮罩，也不闪出 — 或 0 值卡片。
    const loadingSections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(loadingSections).toHaveLength(3);
    expect(loadingSections.map((node) => node.dataset.sectionEnter)).toEqual(['ready', 'ready', 'ready']);
    expect(loadingSections[0].classList.contains(overviewStyles.overviewEnterStep0)).toBe(true);
    expect(loadingSections[1].classList.contains(overviewStyles.overviewEnterStep1)).toBe(true);
    expect(loadingSections[2].classList.contains(overviewStyles.overviewEnterStep2)).toBe(true);
    expect(loadingSections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(loadingSections[1].querySelector(`.${overviewStyles.skeleton}`)).not.toBeNull();
    expect(loadingSections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();

    await act(async () => {
      initialActivity.resolve(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
      initialComparisons.resolve({
        granularity: 'daily', buckets: ['2026-06-03'], models: [],
        api_keys: ['one', 'two'].map(key => ({
          key, label: key, requests: 1, failures: 0, total_tokens: 120, token_series: [120], cost: null,
        })),
      });
      await Promise.all([initialActivity.promise, initialComparisons.promise]);
    });

    await act(async () => {
      clock.mockReturnValue(Date.parse('2026-06-03T04:00:00Z'));
      initialOverview.resolve(overviewSnapshot);
      await initialOverview.promise;
    });

    const revealedSections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(revealedSections).toHaveLength(3);
    expect(revealedSections[0]).toBe(loadingSections[0]);
    expect(revealedSections[1]).toBe(loadingSections[1]);
    expect(revealedSections[2]).toBe(loadingSections[2]);
    expect(revealedSections[0].classList.contains(overviewStyles.overviewEnterStep0)).toBe(true);
    expect(revealedSections[1].classList.contains(overviewStyles.overviewEnterStep1)).toBe(true);
    expect(revealedSections[2].classList.contains(overviewStyles.overviewEnterStep2)).toBe(true);
    expect(revealedSections[0].querySelector(`.${statStyles.skeleton}`)).toBeNull();
    expect(revealedSections[1].querySelector(`.${overviewStyles.skeleton}`)).toBeNull();
    expect(revealedSections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();

    expect(revealedSections[0].textContent).toContain('Now 12:00 · 240');
    expect(revealedSections[0].querySelector('[data-count-up]')).not.toBeNull();
    const timeline = Array.from(revealedSections[1].querySelectorAll('button')).find(button => button.textContent === 'Timeline')!;
    await act(async () => timeline.click());
    // Activity 先于 overview 到达；切换视图只重绘已收到的快照。
    expect(revealedSections[1].textContent).toContain('Now 11:58');
    const distribution = revealedSections[2];
    await act(async () => distribution.querySelector<HTMLButtonElement>('[data-dimension="api_keys"]')!.click());
    await act(async () => distribution.querySelector<HTMLButtonElement>('[aria-label="Show 100% share"]')!.click());
    await act(async () => distribution.querySelector<HTMLButtonElement>('tbody button')!.click());
    expect(distribution.querySelector('tbody button')?.getAttribute('aria-pressed')).toBe('false');
    expect(distribution.querySelector('[aria-label="Show stacked usage"]')).not.toBeNull();
    expect(api.fetchUsageActivity).toHaveBeenCalledOnce();
    expect(api.fetchUsageOverview).toHaveBeenCalledOnce();
    expect(api.fetchUsageOverviewComparisons).toHaveBeenCalledOnce();
    clock.mockReturnValue(Date.parse('2026-06-03T04:05:00Z'));

    // 同视图手动刷新期间已有 usage 缓存，既不盖遮罩也不卸载重建宏区块。
    const manualRefresh = Promise.withResolvers<UsageOverviewResponse>();
    api.fetchUsageOverview.mockReturnValueOnce(manualRefresh.promise);
    const refreshButton = container.querySelector<HTMLButtonElement>('[data-dashboard-refresh]')!;
    await act(async () => refreshButton.click());

    const refreshingSections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(refreshingSections[0]).toBe(revealedSections[0]);
    expect(refreshingSections[0].textContent).toContain('Now 12:00 · 240');
    expect(refreshingSections[1]).toBe(revealedSections[1]);
    expect(refreshingSections[1].textContent).toContain('Now 12:05');
    expect(refreshingSections[2]).toBe(revealedSections[2]);

    await act(async () => {
      clock.mockReturnValue(Date.parse('2026-06-03T04:06:00Z'));
      manualRefresh.resolve(overviewSnapshot);
      await manualRefresh.promise;
    });

    expect(revealedSections[0].textContent).toContain('Now 12:06 · 240');

    // 切去其他 Tab 再切回 overview：宏区块随分支重挂载，且命中缓存首帧即处于 ready 错峰态。
    await navigate('settings');
    expect(container.querySelectorAll('[data-section-enter]')).toHaveLength(0);

    const reentryOverview = Promise.withResolvers<UsageOverviewResponse>();
    api.fetchUsageOverview.mockReturnValueOnce(reentryOverview.promise);
    await navigate('overview');

    const reenteredSections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(reenteredSections).toHaveLength(3);
    expect(reenteredSections[0]).not.toBe(revealedSections[0]);

    await act(async () => {
      reentryOverview.resolve(overviewSnapshot);
      await reentryOverview.promise;
    });
  });

  it('remounts CredentialProviderFilterBar across credentials and ai-provider tabs while preserving it on in-tab filter clicks', async () => {
    window.history.replaceState(null, '', '/cpa/credentials');
    await act(async () => root.render(<UsagePage />));

    const credentialsToolbar = container.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(credentialsToolbar).not.toBeNull();
    expect(credentialsToolbar.classList.contains(credentialStyles.credentialFilterBarEnter)).toBe(true);

    const claudeFilter = Array.from(credentialsToolbar.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      button.textContent?.startsWith('Claude'),
    );
    expect(claudeFilter).toBeDefined();
    await act(async () => claudeFilter!.click());
    expect(container.querySelector('[role="toolbar"]')).toBe(credentialsToolbar);

    await navigate('ai-provider');
    const aiProviderToolbar = container.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(aiProviderToolbar).not.toBeNull();
    expect(aiProviderToolbar).not.toBe(credentialsToolbar);
    expect(aiProviderToolbar.classList.contains(credentialStyles.credentialFilterBarEnter)).toBe(true);

    await navigate('credentials');
    const reenteredCredentialsToolbar = container.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(reenteredCredentialsToolbar).not.toBeNull();
    expect(reenteredCredentialsToolbar).not.toBe(aiProviderToolbar);
    expect(reenteredCredentialsToolbar.classList.contains(credentialStyles.credentialFilterBarEnter)).toBe(true);
  });

  it('keeps all three overview sections in skeleton shimmer while a persisted selectedApiKeyId resolves and reveals data without any overlay', async () => {
    localStorage.setItem('cli-proxy-usage-api-key-filter-v1', '42');
    const apiKeyOptionsDeferred = Promise.withResolvers<CpaApiKeyOptionsResponse>();
    const initialOverview = Promise.withResolvers<UsageOverviewResponse>();
    const initialActivity = Promise.withResolvers<UsageActivityResponse>();
    const initialComparisons = Promise.withResolvers<UsageOverviewComparisons>();
    api.fetchCpaApiKeyOptions.mockReturnValueOnce(apiKeyOptionsDeferred.promise);
    api.fetchUsageOverview.mockReturnValueOnce(initialOverview.promise);
    api.fetchUsageActivity.mockReturnValueOnce(initialActivity.promise);
    api.fetchUsageOverviewComparisons.mockReturnValueOnce(initialComparisons.promise);

    await act(async () => root.render(<UsagePage />));

    // 持久化 API Key 选项尚未解析时，总览直接展示三段骨架屏且不显示遮罩或错误短横线。
    expect(api.fetchUsageOverview).not.toHaveBeenCalled();
    expect(api.fetchUsageActivity).not.toHaveBeenCalled();
    expect(api.fetchUsageOverviewComparisons).not.toHaveBeenCalled();
    const sections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(sections).toHaveLength(3);
    expect(sections.map((node) => node.dataset.sectionEnter)).toEqual(['ready', 'ready', 'ready']);
    expect(sections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(sections[1].querySelector(`.${overviewStyles.skeleton}`)).not.toBeNull();
    expect(sections[1].querySelector(`.${overviewStyles.empty}`)).toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.empty}`)).toBeNull();

    await act(async () => {
      apiKeyOptionsDeferred.resolve({ options: [{ id: '42', label: 'Primary Key' }] });
      await apiKeyOptionsDeferred.promise;
    });

    // 选项解析后立即启动带 42 的总览三组请求，期间三段骨架屏持续可见，不出现遮罩或 — 闪烁。
    expect(api.fetchUsageOverview).toHaveBeenCalledTimes(1);
    expect(api.fetchUsageOverview).toHaveBeenLastCalledWith(expect.anything(), expect.any(AbortSignal), '42');
    expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(sections);
    expect(sections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(sections[1].querySelector(`.${overviewStyles.skeleton}`)).not.toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();

    await act(async () => {
      initialOverview.resolve(overviewSnapshot);
      initialActivity.resolve(buildUsageActivityFixture('day', '2026-06-02T16:00:00Z', 'Asia/Shanghai'));
      initialComparisons.resolve({ models: [], api_keys: [], credentials: [], ai_providers: [] });
      await Promise.all([initialOverview.promise, initialActivity.promise, initialComparisons.promise]);
    });

    expect(Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'))).toEqual(sections);
    expect(sections[0].querySelector(`.${statStyles.skeleton}`)).toBeNull();
    expect(sections[0].querySelector('[data-count-up]')).not.toBeNull();
    expect(sections[1].querySelector(`.${overviewStyles.skeleton}`)).toBeNull();
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();
  });

  it('replaces overview skeletons with unified LoadState failures and toolbar status when initial requests fail', async () => {
    api.fetchUsageOverview.mockRejectedValueOnce(new Error('Overview failed'));
    api.fetchUsageActivity.mockRejectedValueOnce(new Error('Activity failed'));
    api.fetchUsageOverviewComparisons.mockRejectedValueOnce(new Error('Comparisons failed'));

    await act(async () => root.render(<UsagePage />));

    const sections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(sections).toHaveLength(3);
    expect(sections[0].querySelector(`.${statStyles.skeleton}`)).toBeNull();
    expect(sections[0].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load usage statistics.');
    expect(sections[1].querySelector(`.${overviewStyles.skeleton}`)).toBeNull();
    expect(sections[1].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load recent activity.');
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).toBeNull();
    expect(sections[2].querySelector('[data-load-failure]')?.textContent).toBe('Unable to load the usage distribution.');
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed');
  });

  it('keeps overview stat cards and usage distribution in skeleton shimmer during initial COSTS_BUSY', async () => {
    const busyError = () => new ApiError('Cost statistics are being updated', 503, 'costs_busy');
    api.fetchUsageOverview.mockRejectedValueOnce(busyError());
    api.fetchUsageOverviewComparisons.mockRejectedValueOnce(busyError());

    await act(async () => root.render(<UsagePage />));

    const sections = Array.from(container.querySelectorAll<HTMLElement>('[data-section-enter]'));
    expect(sections).toHaveLength(3);
    expect(sections[0].querySelectorAll(`.${statStyles.bay}.${statStyles.skeleton}`)).toHaveLength(5);
    expect(sections[2].querySelector(`.${comparisonStyles.skeleton}`)).not.toBeNull();
    expect(container.querySelector('[data-load-failure]')).toBeNull();
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Costs are updating');
  });

  it('scopes credentials health/quota first reveals to visible list sub-modes and seals on filter change', async () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/cpa/credentials');
      localStorage.setItem(
        'cpa-usage-keeper-credentials-list-preferences-v1',
        JSON.stringify({ version: 1, viewMode: 'list', sort: 'priority', pageSize: 10, providerFilter: 'all' }),
      );
      localStorage.setItem('cpa.credentials.displayMode', 'quota');

      const codexIdentity = {
        id: 'cred-1',
        name: 'Codex Primary',
        displayName: 'Codex Primary',
        auth_type: 1,
        auth_type_name: 'oauth',
        identity: 'auth-codex-1',
        type: 'codex',
        provider: 'OpenAI',
        prefix: '',
        disabled: false,
        priority: 1,
        total_requests: 10,
        success_count: 10,
        failure_count: 0,
        input_tokens: 100,
        output_tokens: 50,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        total_tokens: 150,
        last_aggregated_usage_event_id: '1',
        is_deleted: false,
        created_at: '2026-07-01T00:00:00Z',
        updated_at: '2026-07-16T07:00:00Z',
      };
      const claudeIdentity = {
        ...codexIdentity,
        id: 'cred-2',
        name: 'Claude Primary',
        displayName: 'Claude Primary',
        identity: 'auth-claude-1',
        type: 'claude',
        provider: 'Anthropic',
      };

      api.fetchUsageIdentitiesPage.mockImplementation(async (_signal?: AbortSignal, options?: { types?: string[] }) => ({
        identities: options?.types?.includes('claude') ? [claudeIdentity] : [codexIdentity],
        total_count: 1,
        total_pages: 1,
        type_counts: [
          { type: 'codex', count: 1 },
          { type: 'claude', count: 1 },
        ],
      }));
      api.fetchUsageQuotaCache.mockResolvedValue({
        items: [{
          auth_index: 'auth-codex-1',
          status: 'completed',
          quota: {
            id: 'auth-codex-1',
            quota: [{ key: 'rate_limit.primary_window', label: '5h', usedPercent: 25 }],
          },
        }],
      });

      await act(async () => root.render(<UsagePage />));

      // 列表 quota 子模式下仅播放额度条首次展示，隐藏的 health 闸门不提前消耗。
      expect(container.querySelector(`.${credentialQuotaStyles.credentialQuotaFillEnter}`)).not.toBeNull();
      expect(container.querySelector(`.${credentialHealthStyles.credentialHealthGrid}`)).toBeNull();

      await act(async () => vi.advanceTimersByTime(750));

      // 超过 680ms 后首次切到 health 子模式，健康柱仍能获得一次首次展示。
      const healthToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Health"]')!;
      expect(healthToggle).not.toBeNull();
      await act(async () => healthToggle.click());
      expect(container.querySelector(`.${credentialHealthStyles.credentialHealthGridEnter}`)).not.toBeNull();

      // 首次展示窗口内切换供应商筛选，立即封口且新结果不再重播健康柱入场动画。
      const claudeFilter = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')).find((button) =>
        button.textContent?.startsWith('Claude'),
      )!;
      expect(claudeFilter).toBeDefined();
      await act(async () => claudeFilter.click());
      expect(container.textContent).toContain('Claude Primary');
      expect(container.querySelector(`.${credentialHealthStyles.credentialHealthGrid}`)).not.toBeNull();
      expect(container.querySelector(`.${credentialHealthStyles.credentialHealthGridEnter}`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds realtime in loading state until a persisted selectedApiKeyId resolves and across API key switches without flashing empty cards', async () => {
    window.history.replaceState(null, '', '/cpa/realtime');
    localStorage.setItem('cli-proxy-usage-api-key-filter-v1', '42');
    const apiKeyOptionsDeferred = Promise.withResolvers<CpaApiKeyOptionsResponse>();
    const initialRealtime = Promise.withResolvers<OverviewRealtimeBlock>();
    const switchedRealtime = Promise.withResolvers<OverviewRealtimeBlock>();
    const apiKeyOptionsPayload: CpaApiKeyOptionsResponse = {
      options: [
        { id: '42', label: 'Primary Key' },
        { id: '99', label: 'Secondary Key' },
      ],
    };
    api.fetchCpaApiKeyOptions
      .mockReturnValueOnce(apiKeyOptionsDeferred.promise)
      .mockResolvedValue(apiKeyOptionsPayload);
    api.fetchUsageOverviewRealtime
      .mockReturnValueOnce(initialRealtime.promise)
      .mockReturnValueOnce(switchedRealtime.promise);

    const buildRealtime = (label: string): OverviewRealtimeBlock => ({
      window: '15m',
      timezone: 'UTC',
      bucket_seconds: 30,
      window_start: '2026-06-09T11:55:00Z',
      window_end: '2026-06-09T12:10:00Z',
      token_velocity: [{ bucket: '2026-06-09T11:55:00Z', tokens_per_minute: 120, tokens: 60, cost: 0.01 }],
      latency_scatter: { points: [{ ttft_ms: 120, latency_ms: 480 }], total_points: 1, p95_ttft_ms: 120, p95_latency_ms: 480, max_ttft_ms: 120, max_latency_ms: 480 },
      current_usage: { models: [{ key: label, label, tokens: 60, requests: 1, share: 100, cost: 0.01 }], api_keys: [], credentials: [], ai_providers: [] },
      request_level: [{ bucket: '2026-06-09T11:55:00Z', requests_per_minute: 2, requests: 1 }],
      cache_level: [{ bucket: '2026-06-09T11:55:00Z', cache_read_rate: 25, cache_read_tokens: 10, cache_creation_tokens: 0, input_tokens: 40 }],
    } as OverviewRealtimeBlock);

    let sawGridDuringPending = false;
    const observer = new MutationObserver(() => {
      if (container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)) {
        sawGridDuringPending = true;
      }
    });
    observer.observe(container, { childList: true, subtree: true });

    try {
      await act(async () => root.render(<UsagePage />));

      // 持久化 API Key 选项尚未返回时，直接呈现 loading 占位而不先渲染空 5 卡网格。
      expect(api.fetchUsageOverviewRealtime).not.toHaveBeenCalled();
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).not.toBeNull();
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).toBeNull();
      expect(sawGridDuringPending).toBe(false);

      await act(async () => {
        apiKeyOptionsDeferred.resolve(apiKeyOptionsPayload);
        await apiKeyOptionsDeferred.promise;
      });

      // 选项就绪后发起带 42 的实时请求，期间持续保持 loading 占位，不闪出空网格。
      expect(api.fetchUsageOverviewRealtime).toHaveBeenCalledTimes(1);
      expect(api.fetchUsageOverviewRealtime).toHaveBeenLastCalledWith(expect.objectContaining({ apiKeyId: '42' }));
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).not.toBeNull();
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).toBeNull();
      expect(sawGridDuringPending).toBe(false);

      await act(async () => {
        initialRealtime.resolve(buildRealtime('gpt-5-primary'));
        await initialRealtime.promise;
      });

      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).toBeNull();
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).not.toBeNull();
      expect(container.textContent).toContain('gpt-5-primary');

      // 切换 API Key 筛选时直接进入 loading 占位，避免在 useEffect 设置 realtimeLoading 前闪出空网格。
      sawGridDuringPending = false;
      const apiKeySelectTrigger = container.querySelector<HTMLButtonElement>('[data-dashboard-toolbar] button[aria-haspopup="listbox"]')!;
      expect(apiKeySelectTrigger).not.toBeNull();
      await act(async () => apiKeySelectTrigger.click());
      const secondaryOption = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find((option) => option.textContent?.includes('Secondary Key'))!;
      expect(secondaryOption).toBeDefined();
      await act(async () => secondaryOption.click());

      expect(api.fetchUsageOverviewRealtime).toHaveBeenCalledTimes(2);
      expect(api.fetchUsageOverviewRealtime).toHaveBeenLastCalledWith(expect.objectContaining({ apiKeyId: '99' }));
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).not.toBeNull();
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).toBeNull();
      expect(sawGridDuringPending).toBe(false);

      await act(async () => {
        switchedRealtime.resolve(buildRealtime('gpt-5-secondary'));
        await switchedRealtime.promise;
      });

      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeSection} > [data-load-pending]`)).toBeNull();
      expect(container.querySelector(`.${realtimeStyles.overviewRealtimeGrid}`)).not.toBeNull();
      expect(container.textContent).toContain('gpt-5-secondary');
    } finally {
      observer.disconnect();
    }
  });
});
