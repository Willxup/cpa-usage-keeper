// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { RankingSection, type RankingHandle } from '../RankingSection';
import type { Participation } from '../rankingApi';
import { insightsSample } from './insightsSample';
import { useNotificationStore } from '@/stores';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const fetchMock = vi.fn<typeof fetch>();
let root: Root, host: HTMLDivElement, state: Participation, completed: boolean;
const calls = () => fetchMock.mock.calls.map(([input]) => String(input));
const completeCalls = () => calls().filter((path) => path.endsWith('/register/complete'));
const click = async (text: string) => {
  const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text && !b.disabled);
  expect(button, `missing button ${text}`).toBeDefined();
  await act(async () => button!.click());
};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const touchPointer = (type: 'pointerdown' | 'pointerup' | 'pointercancel') => (
  new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch' })
);
// 按下与抬起组成一次轻点，返回按下事件以便断言默认行为。
const tapTouch = async (element: Element) => {
  const down = touchPointer('pointerdown');
  await act(async () => {
    element.dispatchEvent(down);
    element.dispatchEvent(touchPointer('pointerup'));
  });
  return down;
};
const deferFirstCompletion = () => {
  const response = Promise.withResolvers<Response>();
  const respond = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    if (String(input).endsWith('/register/complete') && completeCalls().length === 1) return response.promise;
    return respond(input, init);
  });
  return response;
};
const mockPopup = () => {
  const popup = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  return popup;
};
const snapshot = {
  board: 'usage',
  period: 'today',
  start: '2026-11-24',
  end: '2026-11-25',
  generated_at: '2026-11-24T08:30:00Z',
  entries: [
    {
      rank: 1,
      client_id: '42',
      display_name: 'Alice',
      avatar_id: '9',
      avatar_url: 'https://avatars.githubusercontent.com/u/42?v=4',
      metric: '9007199254740993',
    },
    {
      rank: 2,
      client_id: '43',
      display_name: 'Bob',
      avatar_id: '3',
      metric: '2500000',
    },
  ],
};

const onRefreshStatus = vi.fn();
const toasts = () => useNotificationStore.getState().toasts.map(({ kind, message }) => `${kind}: ${message}`);
const render = async (onAuthRequired?: () => void, timezone?: string) => {
  const ref = createRef<RankingHandle>();
  await act(async () => root.render(<RankingSection ref={ref} timezone={timezone} onAuthRequired={onAuthRequired} onRefreshStatus={onRefreshStatus} />));
  return ref;
};

beforeEach(() => {
  window.history.replaceState(null, '', '/sub/ranking');
  window.__APP_BASE_PATH__ = '/sub';
  state = 'active';
  completed = false;
  onRefreshStatus.mockReset();
  useNotificationStore.getState().clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  fetchMock.mockReset().mockImplementation(async (input) => {
    const path = String(input).split('/api/v1/ranking/')[1];
    switch (path) {
      case 'insights/models?granularity=day':
      case 'insights/models?granularity=day&refresh=1':
        return json({}, 404);
      case 'avatars/catalog':
        return json({ default_avatar_id: 3, avatars: [{ avatar_id: 3, path: 'images/default.webp' }] });
      case 'status':
        return json({
          status: state,
          client_id: '42',
          display_name: 'Alice',
          avatar_id: '3',
          avatar_url: 'https://avatars.githubusercontent.com/u/42?v=4',
          pending_authorize_url: 'https://example.org/already-used',
          today_synced_at: '2026-11-24T08:00:00Z',
          yesterday_synced_at: null,
        });
      case 'register/start':
        state = 'pending_oauth';
        return json({ authorize_url: 'https://example.org/authorize' });
      case 'register/complete':
        if (completed) state = 'active';
        return json(completed ? { status: 'active' } : { status: 'pending_oauth', retry_after_seconds: 9 }, completed ? 201 : 202);
      case 'withdraw':
        state = 'unregistered';
        return new Response(null, { status: 204 });
      case 'leaderboards/usage/today':
      case 'leaderboards/usage/today?refresh=1':
        return json(snapshot);
      default:
        throw new Error(`Unexpected request ${path}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
  delete window.__APP_BASE_PATH__;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('admin ranking', () => {
  it('renders spotlight podium gauges, proportion bars, dynamic TTFT latency rulers, interval help without cache timestamp, fallback avatars and local seat', async () => {
    const ref = await render(undefined, 'Asia/Shanghai');
    expect(host.querySelectorAll('.card')).toHaveLength(1);
    expect(host.querySelector('[data-board="usage"]')).not.toBeNull();
    expect(Array.from(host.querySelectorAll('th'), (th) => th.textContent)).toEqual(['Rank', 'Participant', 'Token usage']);
    expect(host.querySelectorAll('[data-ranking-podium-rank]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-ranking-podium-gauge]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-ranking-ttft-ruler]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-ranking-podium-telemetry]')).toHaveLength(0);
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).toContain('My Rank');
    expect(host.querySelector('tbody tr:first-child')?.textContent).toContain('My Rank');
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).toContain('NO.1');
    expect(host.querySelector('[data-ranking-podium-rank="2"]')?.textContent).toContain('NO.2');
    expect(host.querySelector<HTMLElement>('[data-ranking-podium-rank="1"]')?.style.getPropertyValue('--podium-ratio')).toBe('1.0000');

    const sourceFooter = host.querySelector<HTMLElement>('[data-ranking-source-footer]')!;
    expect(sourceFooter).not.toBeNull();
    expect(sourceFooter.textContent).toBe('Powered By');

    const sourceLinks = Array.from(sourceFooter.querySelectorAll<HTMLAnchorElement>('a'));
    expect(sourceLinks).toHaveLength(2);
    const [rankingSiteLink, githubRepoLink] = sourceLinks;
    expect(rankingSiteLink?.getAttribute('href')).toBe('https://ranking.router-for.ai');
    expect(rankingSiteLink?.getAttribute('target')).toBe('_blank');
    expect(rankingSiteLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(rankingSiteLink?.getAttribute('aria-label')).toBe('Website · ranking.router-for.ai');
    expect(rankingSiteLink?.textContent).toBe('');
    expect(rankingSiteLink?.querySelector('img')).not.toBeNull();

    expect(githubRepoLink?.getAttribute('href')).toBe('https://github.com/router-for-me/cpa-usage-ranking');
    expect(githubRepoLink?.getAttribute('target')).toBe('_blank');
    expect(githubRepoLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(githubRepoLink?.getAttribute('aria-label')).toBe('GitHub · router-for-me/cpa-usage-ranking');
    expect(githubRepoLink?.textContent).toBe('');
    expect(githubRepoLink?.querySelector('svg')).not.toBeNull();

    await act(async () => rankingSiteLink!.focus());
    const rankingTipId = rankingSiteLink?.getAttribute('aria-describedby');
    expect(rankingTipId).toBeTruthy();
    expect(githubRepoLink?.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(rankingTipId!)?.textContent).toBe('Website · ranking.router-for.ai');

    await act(async () => {
      // 只验证点击会关闭提示，避免测试环境真的访问外部排行站。
      rankingSiteLink!.addEventListener('click', event => event.preventDefault(), { once: true });
      rankingSiteLink!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(rankingSiteLink?.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(rankingTipId!)).toBeNull();

    await act(async () => githubRepoLink!.focus());
    const githubTipId = githubRepoLink?.getAttribute('aria-describedby');
    expect(rankingSiteLink?.getAttribute('aria-describedby')).toBeNull();
    expect(githubTipId).toBeTruthy();
    expect(document.getElementById(githubTipId!)?.textContent).toBe('GitHub · router-for-me/cpa-usage-ranking');
    await act(async () => {
      githubRepoLink!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(githubRepoLink?.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(githubTipId!)).toBeNull();
    await act(async () => githubRepoLink!.blur());

    await act(async () => {
      rankingSiteLink!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const hoverTipId = rankingSiteLink?.getAttribute('aria-describedby');
    expect(hoverTipId).toBeTruthy();
    expect(document.getElementById(hoverTipId!)?.textContent).toBe('Website · ranking.router-for.ai');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(rankingSiteLink?.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(hoverTipId!)).toBeNull();

    const manageTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Alice · Participation"]')!;
    expect(manageTrigger.querySelector('[data-ranking-status-dot="active"]')).not.toBeNull();
    await act(async () => manageTrigger.click());
    expect(document.querySelector('[role="dialog"] [data-variant="success"]')?.textContent).toBe('Participating');
    expect(document.body.textContent).toContain('2026-11-24 16:00');
    expect(document.body.textContent).not.toContain('2026-11-24 08:00 UTC');
    await click('Close');

    const helpBtn = host.querySelector<HTMLButtonElement>('[aria-label="Leaderboard scoring and interval"]')!;
    const descId = helpBtn.getAttribute('aria-describedby')!;
    const helpDescription = document.getElementById(descId)?.textContent ?? '';
    expect(helpDescription).toContain('Interval: UTC 2026-11-24 to 2026-11-25 (exclusive)');
    expect(helpDescription).not.toContain('Cache updated');

    const ratioValues = () => Array.from(host.querySelectorAll<HTMLElement>('tbody td'))
      .map((td) => td.style.getPropertyValue('--metric-ratio'))
      .filter(Boolean);
    const usageRatios = ratioValues().map(Number);
    expect(usageRatios).toHaveLength(2);
    expect(usageRatios[0]).toBe(1);
    expect(usageRatios[1]).toBeGreaterThan(0);
    expect(usageRatios[1]).toBeLessThan(1);

    const firstRowImg = host.querySelector<HTMLImageElement>('tbody tr:first-child img')!;
    const secondRowImg = host.querySelector<HTMLImageElement>('tbody tr:nth-child(2) img')!;
    expect(firstRowImg.getAttribute('src')).toBe('https://avatars.githubusercontent.com/u/42?v=4');
    expect(firstRowImg.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(secondRowImg.getAttribute('src')).toBe('/sub/api/v1/ranking/avatars/images/default.webp');
    await act(async () => { firstRowImg.dispatchEvent(new Event('error')); });
    expect(host.querySelector<HTMLImageElement>('tbody tr:first-child img')?.getAttribute('src')).toBe('/sub/api/v1/ranking/avatars/images/default.webp');

    expect(host.querySelector('tbody tr:first-child td:nth-child(3)')?.textContent).toBe('9007199.25 B');
    expect(host.querySelector('tbody tr:nth-child(2) td:nth-child(3)')?.textContent).toBe('2.50 M');
    expect(host.querySelector('tbody td:nth-child(n+3) [tabindex]')).toBeNull();
    expect(host.querySelector('[data-ranking-podium-rank] > :not(header) [tabindex]')).toBeNull();

    await act(async () => ref.current!.refresh(true));
    expect(calls().slice(-3)).toEqual(expect.arrayContaining([
      '/sub/api/v1/ranking/status', '/sub/api/v1/ranking/leaderboards/usage/today?refresh=1',
      '/sub/api/v1/ranking/insights/models?granularity=day&refresh=1',
    ]));

    const firstSlot = host.querySelector('[data-ranking-podium-slot="1"]')!;
    const firstGauge = firstSlot.querySelector('[data-ranking-podium-gauge]');
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    await click('Total Cost');
    expect(host.querySelectorAll('th')).toHaveLength(3);
    expect(host.querySelector('tbody')?.textContent).toContain('9007199.25 B');
    expect(host.querySelector('[aria-label="Find my rank"]')).toBeNull();
    expect(firstSlot.textContent).not.toContain('My Rank');
    await act(async () => pending.resolve(json({
      ...snapshot,
      board: 'cost',
      entries: [
        { ...snapshot.entries[0], metric: '1234567.89' },
        { ...snapshot.entries[1], metric: '1234.56' },
      ],
    })));
    expect(host.querySelector('[data-board="cost"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Find my rank"]')?.textContent).toContain('#1');
    expect(host.querySelector('[data-ranking-podium-slot="1"]')).toBe(firstSlot);
    expect(firstSlot.querySelector('[data-ranking-podium-gauge]')).toBe(firstGauge);
    // 新数据落位的第一帧就只展示一种读数，不能在动画结束前把两套数字和单位叠在一起。
    expect(firstSlot.textContent).toContain('$1.23 M');
    expect(firstSlot.textContent).not.toContain('9007199.25 B');
    expect(Array.from(host.querySelectorAll('th'), (th) => th.textContent)).toEqual(['Rank', 'Participant', 'Total cost']);
    expect(host.querySelectorAll('[data-ranking-podium-gauge]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-ranking-ttft-ruler]')).toHaveLength(0);
    expect(host.querySelector('tbody')?.textContent).toContain('$1.23 M');
    expect(host.querySelector('tbody')?.textContent).toContain('$1,234.56');
    expect(host.querySelector('tbody td:nth-child(3) [tabindex]')).toBeNull();
    const costRatios = ratioValues().map(Number);
    expect(costRatios[0]).toBe(1);
    expect(costRatios[1]).toBeGreaterThan(0);
    expect(costRatios[1]).toBeLessThan(1);
    expect(document.getElementById(descId)?.textContent ?? '').toContain('Ranked by estimated USD spend');

    fetchMock.mockResolvedValueOnce(json({
      ...snapshot,
      board: 'cache',
      entries: [
        { ...snapshot.entries[0], metric: '82.40' },
        { ...snapshot.entries[1], metric: '45.00' },
      ],
    }));
    await click('Cache Reuse');
    expect(host.querySelector('[data-board="cache"]')).not.toBeNull();
    expect(Array.from(host.querySelectorAll('th'), (th) => th.textContent)).toEqual(['Rank', 'Participant', 'Cache reuse rate']);
    expect(host.querySelector('tbody')?.textContent).toContain('82.40 %');
    expect(host.querySelector('tbody')?.textContent).toContain('45.00 %');
    expect(ratioValues()).toEqual(['0.8240', '0.4500']);

    fetchMock.mockResolvedValueOnce(json({
      ...snapshot,
      board: 'success',
      entries: [
        { ...snapshot.entries[0], metric: '99.10' },
        { ...snapshot.entries[1], metric: '88.50' },
      ],
    }));
    await click('Reliability');
    expect(host.querySelector('[data-board="success"]')).not.toBeNull();
    expect(Array.from(host.querySelectorAll('th'), (th) => th.textContent)).toEqual(['Rank', 'Participant', 'Reliability score']);
    expect(host.querySelector('tbody')?.textContent).toContain('99.10 pts');
    expect(host.querySelector('tbody')?.textContent).toContain('88.50 pts');
    expect(ratioValues()).toEqual(['0.9910', '0.8850']);

    // Fast sub-second TTFT distribution
    fetchMock.mockResolvedValueOnce(json({
      ...snapshot,
      board: 'ttft',
      entries: [
        { ...snapshot.entries[0], metric: '200.00' },
        { ...snapshot.entries[1], metric: '400.00' },
      ],
    }));
    await click('First-Token Latency');
    expect(host.querySelector('[data-board="ttft"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-ranking-podium-gauge]')).toHaveLength(0);
    expect(ratioValues()).toEqual([]);

    const podiumCard1 = host.querySelector('[data-ranking-podium-rank="1"]')!;
    const podiumCard2 = host.querySelector('[data-ranking-podium-rank="2"]')!;
    expect(podiumCard1.querySelector('[data-ranking-ttft-delta="fastest"]')?.textContent).toBe('Fastest');
    expect(podiumCard2.querySelector('[data-ranking-ttft-delta="diff"]')?.textContent).toBe('+200 ms');

    const fastTicks = Array.from(podiumCard1.querySelectorAll('[data-ranking-ttft-ticks] span'), (s) => s.textContent);
    expect(fastTicks).toEqual(['0ms', '200ms', '300ms', '500ms+']);

    const rulers = Array.from(host.querySelectorAll<HTMLElement>('[data-ranking-ttft-ruler]'));
    expect(rulers).toHaveLength(4);
    expect(rulers[0]?.getAttribute('data-zone')).toBe('fast');
    expect(rulers[1]?.getAttribute('data-zone')).toBe('slow');
    expect(rulers[2]?.getAttribute('data-zone')).toBe('fast');
    expect(rulers[3]?.getAttribute('data-zone')).toBe('slow');
    expect(parseFloat(rulers[0]!.style.getPropertyValue('--ttft-pos'))).toBeLessThan(
      parseFloat(rulers[1]!.style.getPropertyValue('--ttft-pos')),
    );

    // Slow multi-second TTFT distribution: scale adapts to seconds and #1 (1500ms) lands in fast, not slow
    fetchMock.mockResolvedValueOnce(json({
      ...snapshot,
      board: 'ttft',
      period: 'week',
      entries: [
        { ...snapshot.entries[0], rank: 1, metric: '1500.00' },
        { ...snapshot.entries[1], rank: 2, metric: '3200.00' },
        { rank: 3, client_id: '44', display_name: 'Carol', avatar_id: '3', metric: '5800.00' },
      ],
    }));
    await click('Last Week');
    const slowPodium1 = host.querySelector('[data-ranking-podium-rank="1"]')!;
    const slowPodium2 = host.querySelector('[data-ranking-podium-rank="2"]')!;
    const slowPodium3 = host.querySelector('[data-ranking-podium-rank="3"]')!;
    const slowTicks = Array.from(slowPodium1.querySelectorAll('[data-ranking-ttft-ticks] span'), (s) => s.textContent);
    expect(slowTicks).toContain('1s');
    expect(slowPodium1.querySelector('[data-ranking-ttft-ruler]')?.getAttribute('data-zone')).toBe('fast');
    expect(slowPodium2.querySelector('[data-ranking-ttft-ruler]')?.getAttribute('data-zone')).toBe('moderate');
    expect(slowPodium3.querySelector('[data-ranking-ttft-ruler]')?.getAttribute('data-zone')).toBe('slow');

    // Tied upstream competition ranks (1, 1, 3) and close non-tied TTFT runner-up (100.00 vs 100.02 ms)
    fetchMock.mockResolvedValueOnce(json({
      ...snapshot,
      board: 'ttft',
      period: 'yesterday',
      entries: [
        { rank: 1, client_id: '42', display_name: 'Alice', avatar_id: '3', metric: '100.00' },
        { rank: 1, client_id: '43', display_name: 'Bob', avatar_id: '3', metric: '100.00' },
        { rank: 3, client_id: '44', display_name: 'Carol', avatar_id: '3', metric: '100.02' },
      ],
    }));
    await click('Yesterday');
    const slot1 = host.querySelector('[data-ranking-podium-slot="1"]')!;
    const slot2 = host.querySelector('[data-ranking-podium-slot="2"]')!;
    const slot3 = host.querySelector('[data-ranking-podium-slot="3"]')!;
    expect(slot1.textContent).toContain('NO.1');
    expect(slot2.textContent).toContain('NO.1');
    expect(slot3.textContent).toContain('NO.3');
    expect(slot1.querySelector('[data-ranking-ttft-delta="fastest"]')?.textContent).toBe('Fastest');
    expect(slot2.querySelector('[data-ranking-ttft-delta="fastest"]')?.textContent).toBe('Fastest');
    expect(slot3.querySelector('[data-ranking-ttft-delta="fastest"]')).toBeNull();
    expect(slot3.querySelector('[data-ranking-ttft-delta="diff"]')?.textContent).toBe('+<1 ms');

    fetchMock.mockResolvedValueOnce(json({
      ...snapshot,
      board: 'ttft',
      period: 'month',
      entries: [
        { rank: 1, client_id: '42', display_name: 'Alice', avatar_id: '3', metric: '100.00' },
        { rank: 2, client_id: '43', display_name: 'Bob', avatar_id: '3', metric: '100.02' },
      ],
    }));
    await click('Last Month');
    const closeSlot1 = host.querySelector('[data-ranking-podium-slot="1"]')!;
    const closeSlot2 = host.querySelector('[data-ranking-podium-slot="2"]')!;
    expect(closeSlot1.textContent).toContain('NO.1');
    expect(closeSlot2.textContent).toContain('NO.2');
    expect(closeSlot1.querySelector('[data-ranking-ttft-delta="fastest"]')?.textContent).toBe('Fastest');
    expect(closeSlot2.querySelector('[data-ranking-ttft-delta="fastest"]')).toBeNull();
    expect(closeSlot2.querySelector('[data-ranking-ttft-delta="diff"]')?.textContent).toBe('+<1 ms');
  });

  it('renders accessible board lens bar and period glider buttons across mobile and desktop viewports', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(max-width: 768px)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as MediaQueryList);

    await render();
    expect(host.querySelectorAll('button[aria-haspopup="listbox"]')).toHaveLength(0);

    const boardGroup = host.querySelector('[role="group"][aria-label="Leaderboard type"]');
    const periodGroup = host.querySelector('[role="group"][aria-label="Period"]');
    expect(boardGroup).not.toBeNull();
    expect(periodGroup).not.toBeNull();

    const boardButtons = Array.from(boardGroup!.querySelectorAll('button'));
    expect(boardButtons.map((b) => b.textContent)).toEqual([
      'Token Usage',
      'Total Cost',
      'Cache Reuse',
      'Reliability',
      'First-Token Latency',
    ]);
    expect(boardButtons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false']);

    const periodButtons = Array.from(periodGroup!.querySelectorAll('button'));
    expect(periodButtons.map((b) => b.textContent)).toEqual([
      'Today',
      'Yesterday',
      'Last Week',
      'Last Month',
    ]);
    expect(periodButtons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
  });

  it('keeps the podium but hides the previous period’s local rank until the selected period arrives', async () => {
    await render();
    const locate = () => host.querySelectorAll('[aria-label="Find my rank"]');
    const firstSlot = host.querySelector('[data-ranking-podium-slot="1"]')!;
    expect(locate()[0].textContent).toContain('#1');
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    await click('Yesterday');
    expect(host.querySelector('[data-board="usage"]')?.getAttribute('aria-busy')).toBe('true');
    expect(locate()).toHaveLength(0);
    expect(host.querySelector('tbody [data-local=true]')).toBeNull();
    expect(firstSlot.textContent).toContain('Alice');
    expect(firstSlot.textContent).not.toContain('My Rank');
    await act(async () => pending.resolve(json({ ...snapshot, period: 'yesterday', entries: [{ ...snapshot.entries[1], rank: 1 }] })));
    expect(locate()).toHaveLength(0);
    expect(host.querySelector('[data-ranking-podium-slot="1"]')).toBe(firstSlot);
    expect(firstSlot.textContent).toContain('Bob');
    await click('Today');
    expect(locate()[0].textContent).toContain('#1');
  });

  it.each([401, 403])('clears the previous seat when status refresh returns %i', async (status) => {
    const onAuthRequired = vi.fn();
    const ref = await render(onAuthRequired);
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).toContain('My Rank');
    fetchMock.mockResolvedValueOnce(json({}, status));
    await act(async () => ref.current!.refresh());
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).not.toContain('My Rank');
    expect(host.querySelector('tbody')?.textContent).not.toContain('My Rank');
    expect(onAuthRequired).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  });

  it('shows model brands without owner metadata in both the insights list and model detail', async () => {
    const day = insightsSample('day');
    const brands = {
      'MiniMax-M3.1-Flash': 'minimax', 'MiniMax-M4': 'minimax', 'doubao-seed-evolving': 'doubao',
      hy4: 'hunyuan', 'hy4-flash': 'hunyuan', 'mimo-v2.6-flash': 'xiaomimimo', 'mimo-v2.6-pro': 'xiaomimimo',
      'mistral-large-4': 'mistral', 'step-3.7-flash': 'stepfun', 'step-5': 'stepfun', 'step-5-preview': 'stepfun',
      'command-a-plus': 'cohere', 'chat-latest': 'openai',
    };
    day.series = Object.keys(brands).map(model => ({ ...day.series[0], model }));
    day.models = [];
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).endsWith('/insights/models?granularity=day')
      ? Promise.resolve(json(day)) : respond(input, init));
    await render();
    for (const [name, brand] of Object.entries(brands)) {
      expect(host.querySelector(`button[data-series="${name}"] [data-provider-brand-icon="${brand}"] img`), name).not.toBeNull();
    }
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-series="hy4"]')!.click());
    const header = host.querySelector('[aria-label="Back to insights"]')!.parentElement!;
    expect(header.querySelector('[data-provider-brand-icon="hunyuan"] img')).not.toBeNull();
  });

  it('shows just the unclassified token remainder without counting cache or reasoning twice', async () => {
    const day = insightsSample('day');
    const alpha = day.series[0];
    alpha.input_tokens[29] = '50';
    alpha.cache_read_tokens[29] = '20';
    alpha.cache_write_tokens[29] = '10';
    alpha.output_tokens[29] = '20';
    alpha.reasoning_tokens[29] = '5';
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).endsWith('/insights/models?granularity=day')
      ? Promise.resolve(json(day)) : respond(input, init));
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-series="alpha"]')!.click());
    expect(host.textContent).toContain('Unclassified 20.0%');
    expect(host.textContent).toContain('Other input 20.0%');
    expect(host.textContent).toContain('Other output 15.0%');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Next model"]')!.click());
    expect(host.textContent).toContain('Token breakdown');
    expect(host.textContent).not.toContain('Unclassified');
  });

  async function animatedInsights() {
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).endsWith('/insights/models?granularity=day')
      ? Promise.resolve(json(insightsSample('day'))) : respond(input, init));
    await render();
    const model = host.querySelector<HTMLButtonElement>('[aria-label="View alpha"]')!;
    const back = () => host.querySelector<HTMLButtonElement>('[aria-label="Back to insights"]');
    // happy-dom 不做布局；手动结束每次淡出，覆盖两端的切换时机而不依赖定时器。
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 100, 120, 22));
    const animate = vi.spyOn(HTMLElement.prototype, 'animate').mockImplementation(() => new Animation());
    const finish = () => act(async () => {
      animate.mock.results.at(-1)!.value.dispatchEvent(new Event('finish'));
    });
    return { model, back, animate, finish };
  }

  it('waits for the outgoing view, shares only matching bars and cleans up on interruption', async () => {
    const { model, back, animate, finish } = await animatedInsights();
    const bars = () => host.querySelectorAll('i[data-in-flight]');
    await act(async () => model.click());
    expect(back()).toBeNull();
    expect(model.querySelector('[data-in-flight][title="alpha"]')).not.toBeNull();
    expect(Array.from(bars(), el => el.getAttribute('data-model'))).toEqual(['alpha', 'alpha']);
    await finish();
    expect(document.activeElement).toBe(back());
    expect(bars()).toHaveLength(2);
    window.dispatchEvent(new Event('wheel'));
    expect(host.querySelector('[data-in-flight]')).toBeNull();
    await act(async () => back()!.click());
    expect(back()).not.toBeNull();
    await finish();
    expect(bars()).toHaveLength(2);
    expect(back()).toBeNull();
    expect(document.activeElement).toBe(model);

    await act(async () => model.click());
    const cancel = vi.spyOn(animate.mock.results.at(-1)!.value, 'cancel');
    await act(async () => host.querySelector<HTMLButtonElement>('[data-metric="cost"]')!.click());
    expect(cancel).toHaveBeenCalled();
    expect(back()).toBeNull();
    expect(host.querySelector('[data-in-flight]')).toBeNull();
  });

  it('does not fly a different model to the original row or morph request bars into token bars', async () => {
    const { model, back, finish } = await animatedInsights();
    await act(async () => model.click());
    await finish();
    await click('Reqs');
    await act(async () => back()!.click());
    expect(host.querySelector('[data-in-flight][title="alpha"]')).not.toBeNull();
    expect(host.querySelector('i[data-in-flight]')).toBeNull();
    await finish();
    await act(async () => model.click());
    await finish();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Next model"]')!.click());
    await act(async () => back()!.click());
    expect(host.querySelector('[data-in-flight]')).toBeNull();
    await finish();
    expect(document.activeElement).toBe(model);
  });

  it('dismisses a hovered trend with Escape before closing model details, even without chart focus', async () => {
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).endsWith('/insights/models?granularity=day')
      ? Promise.resolve(json(insightsSample('day'))) : respond(input, init));
    await render();
    const escape = () => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    const dismissHover = async () => {
      const plot = host.querySelector<HTMLElement>('[tabindex="0"][role="group"]')!;
      vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 200));
      await act(async () => { plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: 100 })); });
      expect(plot.querySelector('[role="status"]')).not.toBeNull();
      await escape();
      expect(plot.querySelector('[role="status"]')).toBeNull();
    };
    await dismissHover();
    const model = host.querySelector<HTMLButtonElement>('[data-series="alpha"]')!;
    await act(async () => model.click());
    const back = host.querySelector('[aria-label="Back to insights"]');
    expect(document.activeElement).toBe(back);
    await dismissHover();
    expect(document.activeElement).toBe(back);
    await escape();
    expect(document.activeElement).toBe(model);
  });

  it('keeps all seven metrics local to model details and starts each visit on the outer board', async () => {
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).endsWith('/insights/models?granularity=day')
      ? Promise.resolve(json(insightsSample('day'))) : respond(input, init));
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-metric="success"]')!.click());
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const open = () => act(async () => button('View alpha').click());
    const active = () => host.querySelector('[aria-label="Model metrics"] [aria-pressed=true]')?.textContent;
    const before = calls();
    const models = () => Array.from(host.querySelectorAll('[data-series]'), el => el.getAttribute('data-series'));
    const order = models();
    await open();
    expect(active()).toBe('OK%');
    const options = host.querySelectorAll<HTMLButtonElement>('[aria-label="Model metrics"] button');
    expect(Array.from(options, b => b.textContent)).toEqual(['Usage', 'Cost', 'Cache', 'Reqs', 'OK%', 'TTFT', 'Latency']);
    const expected = ['100', '$0.30', '80.00%', '10', '90.00%', '150 ms', '301 ms'];
    for (const [index, option] of options.entries()) {
      await act(async () => option.click());
      expect(active()).toBe(option.textContent);
      const name = option.getAttribute('aria-label');
      expect(host.textContent).toContain(`${name} · Last 30 days${expected[index]}`);
      expect(host.querySelector('[tabindex="0"][role="group"]')?.getAttribute('aria-label')).toContain(`${name} trend`);
    }
    // 指标组内方向键首尾循环，不能同时切换模型。
    await act(async () => {
      options[6].focus();
      options[6].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(active()).toBe('Usage');
    expect(document.activeElement).toBe(options[0]);
    expect(host.textContent).toContain('Token usage · Last 30 days100');
    await act(async () => { options[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(document.activeElement).toBe(options[6]);
    await act(async () => button('Next model').click());
    expect(active()).toBe('Latency');
    expect(host.textContent).toContain('Avg. latency · Last 30 days605 ms');
    await act(async () => button('Back to insights').click());
    expect(host.querySelector('[data-metric][aria-pressed=true]')?.getAttribute('data-metric')).toBe('success');
    expect(models()).toEqual(order);
    await open();
    expect(active()).toBe('OK%');
    expect(calls()).toEqual(before);
  });

  it('reports a stale daily overview independently of a successful weekly refresh', async () => {
    const respond = fetchMock.getMockImplementation()!;
    let dayFailed = false;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/insights/models?granularity=day')) return dayFailed ? json({}, 503) : json(insightsSample('day'));
      if (url.includes('/insights/models?granularity=week')) return json(insightsSample('week'));
      return respond(input, init);
    });
    const ref = await render();
    await click('Weekly');
    const values = () => Array.from(host.querySelectorAll('[data-metric] strong'), el => el.textContent);
    const before = values();
    expect(before).toHaveLength(5);
    dayFailed = true;
    await act(async () => ref.current!.refresh(true));
    expect(values()).toEqual(before);
    expect(onRefreshStatus).toHaveBeenLastCalledWith('failed');
    expect(host.querySelector('[data-load-failure]')).toBeNull();
    expect(host.querySelector('[aria-label="Time interval"] [aria-pressed=true]')?.textContent).toBe('Weekly');
    dayFailed = false;
    await act(async () => ref.current!.refresh(true));
    expect(onRefreshStatus).toHaveBeenLastCalledWith(null);
  });

  it('copies list granularity only on entry; late weekly data cannot change the list, search, focus or scroll on return', async () => {
    const weekly = Promise.withResolvers<Response>();
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith('/insights/models?granularity=day')) return Promise.resolve(json(insightsSample('day')));
      if (url.endsWith('/insights/models?granularity=week')) return weekly.promise;
      return respond(input, init);
    });
    await render();
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const grain = () => host.querySelector('[aria-label="Time interval"] [aria-pressed=true]')?.textContent;
    const open = () => act(async () => button('View alpha').click());
    const back = () => act(async () => button('Back to insights').click());
    expect(calls().some(path => path.includes('granularity=week'))).toBe(false);
    expect(host.querySelector('[data-series]')?.getAttribute('data-series')).toBe('today-only');
    await act(async () => button('Search models').click());
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'alp');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelectorAll('[data-series]')).toHaveLength(1);
    const ranks = host.querySelector('tbody')!;
    const list = host.querySelector<HTMLElement>('[aria-label="Models"]')!;
    ranks.scrollTop = 88; list.scrollTop = 41;
    await open();
    expect(grain()).toBe('Day');
    await click('Week');
    expect(grain()).toBe('Week');
    await back();
    await act(async () => weekly.resolve(json(insightsSample('week'))));
    expect(grain()).toBe('Daily');
    expect(host.querySelector<HTMLInputElement>('input[type=search]')?.value).toBe('alp');
    expect(document.activeElement).toBe(button('View alpha'));
    expect(ranks.scrollTop).toBe(88); expect(list.scrollTop).toBe(41);
    await click('Weekly');
    await open();
    expect(grain()).toBe('Week');
    await click('Day');
    await act(async () => button('Next model').click());
    expect(grain()).toBe('Day');
    await back();
    expect(grain()).toBe('Weekly');
    await open();
    expect(grain()).toBe('Week');
    expect(calls().filter(path => path.includes('/insights/'))).toHaveLength(2);
  });

  it('distinguishes cache generation, empty boards and retryable errors', async () => {
    const ref = await render();
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'leaderboard_unavailable' } }, 503));
    await click('Last Week');
    expect(host.querySelector('[data-variant="plain"]')?.textContent).toContain('being generated');
    fetchMock.mockResolvedValueOnce(json({ ...snapshot, period: 'month', entries: [] }));
    await click('Last Month');
    expect(host.querySelector('[data-variant="plain"]')?.textContent).toBe('No leaderboard entries');
    fetchMock.mockResolvedValueOnce(json({}, 502));
    await click('Yesterday');
    const failure = () => host.querySelector('[aria-label="Leaderboard"] [data-load-failure]');
    expect(failure()?.textContent).toContain('Unable to load ranking data.');
    expect(failure()?.querySelector('button')).toBeNull();
    expect(onRefreshStatus).toHaveBeenLastCalledWith('failed');
    expect(host.querySelector('tbody')).toBeNull();
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => String(input).includes('/leaderboards/usage/yesterday') ? json({ ...snapshot, period: 'yesterday' }) : respond(input, init));
    await act(async () => ref.current!.refresh(true));
    expect(failure()).toBeNull();
    expect(host.querySelector('tbody')).not.toBeNull();
  });

  it('keeps the leaderboard on a failed refresh but never shows it for another period', async () => {
    const respond = fetchMock.getMockImplementation()!;
    let failing = false;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/insights/models')) return json(insightsSample('day'));
      return failing && url.includes('/leaderboards/') ? json({}, 502) : respond(input, init);
    });
    const ref = await render();
    failing = true;
    await act(async () => ref.current!.refresh(true));
    expect(host.querySelector('tbody')?.textContent).toContain('Alice');
    expect(host.querySelector('[data-ranking-podium-slot="1"]')?.textContent).toContain('Alice');
    expect(onRefreshStatus).toHaveBeenLastCalledWith('failed');

    await click('Yesterday');
    expect(host.querySelector('tbody')).toBeNull();
    expect(host.querySelector('[data-ranking-podium-slot="1"]')).toBeNull();
    expect(host.querySelector('[aria-label="Leaderboard"] [data-load-failure]')).not.toBeNull();
    expect(onRefreshStatus).toHaveBeenLastCalledWith('failed');
  });

  it('says what failed when the participation status cannot be loaded', async () => {
    const respond = fetchMock.getMockImplementation()!;
    let failing = true;
    fetchMock.mockImplementation(async (input, init) => (
      failing && String(input).endsWith('/status') ? json({}, 502) : respond(input, init)
    ));
    const ref = await render();
    const status = host.querySelector<HTMLButtonElement>('[data-participation-failed] button');
    expect(status?.disabled).toBe(true);
    expect(status?.textContent).toBe('Participation status unavailable');
    expect(status?.querySelector('svg')).toBeTruthy();
    expect(onRefreshStatus).toHaveBeenLastCalledWith('failed');
    failing = false;
    await act(async () => ref.current!.refresh(true));
    expect(host.querySelector('[data-participation-failed]')).toBeNull();
    expect(host.querySelector('[aria-label="Alice · Participation"]')).not.toBeNull();
  });

  it('keeps fallback avatar collapsed and optional when joining, supports selecting a fallback avatar, polls on focus and confirms withdrawal', async () => {
    state = 'unregistered';
    const popup = mockPopup();
    await render();
    await click('Join Leaderboard');

    expect(document.body.textContent).toContain('No data manipulation');
    expect(document.body.textContent).toContain('No advertising or spam');
    expect(document.querySelector('[role="dialog"] ul')?.textContent).toContain('permanently banned');
    expect(document.querySelector('[role="dialog"] [data-variant="warning"]')).toBeNull();

    const fallbackToggle = document.querySelector<HTMLButtonElement>('[data-ranking-fallback-avatar] button[aria-expanded]')!;
    expect(fallbackToggle).not.toBeNull();
    expect(fallbackToggle.textContent).toContain('Fallback avatar');
    expect(fallbackToggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[aria-label="Avatar 3"]')).toBeNull();

    const agreeBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Agree & authorize')!;
    const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Cancel')!;
    expect(agreeBtn.classList.contains('btn-action')).toBe(true);
    expect(cancelBtn.classList.contains('btn-action')).toBe(true);
    expect(agreeBtn.disabled).toBe(false);

    // Join directly without picking a fallback avatar -> omits avatar_id
    await click('Agree & authorize');
    const firstStart = fetchMock.mock.calls.find(([path]) => String(path).endsWith('/register/start'))!;
    expect(JSON.parse(String(firstStart[1]?.body))).toEqual({});
    expect(popup.location.replace).toHaveBeenCalledWith('https://example.org/authorize');
    expect(document.body.textContent).toContain('Open authorization page');

    // Cancel pending, reopen Join modal, expand Fallback avatar and pick Avatar 3
    fetchMock.mockImplementationOnce(async () => {
      state = 'unregistered';
      return new Response(null, { status: 204 });
    });
    await click('Cancel');
    await click('Join Leaderboard');
    const toggleAgain = document.querySelector<HTMLButtonElement>('[data-ranking-fallback-avatar] button[aria-expanded]')!;
    await act(async () => toggleAgain.click());
    expect(toggleAgain.getAttribute('aria-expanded')).toBe('true');
    const avatar3 = document.querySelector<HTMLButtonElement>('[aria-label="Avatar 3"]')!;
    expect(avatar3.getAttribute('aria-pressed')).toBe('false');
    await act(async () => avatar3.click());
    expect(avatar3.getAttribute('aria-pressed')).toBe('true');

    await click('Agree & authorize');
    const registerCalls = fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/register/start'));
    const secondStart = registerCalls[registerCalls.length - 1]!;
    expect(JSON.parse(String(secondStart[1]?.body))).toEqual({ avatar_id: '3' });

    completed = true;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).toContain('My Rank');

    const manageTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Alice · Participation"]')
      ?? Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Alice');
    expect(manageTrigger).toBeDefined();
    expect(manageTrigger!.querySelector('img')?.getAttribute('src')).toBe('https://avatars.githubusercontent.com/u/42?v=4');
    await act(async () => manageTrigger!.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await click('Leave');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await click('Cancel');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await click('Leave');
    expect(calls().filter((path) => path.endsWith('/withdraw'))).toHaveLength(0);
    await click('Confirm withdrawal');
    expect(toasts()).toEqual(['success: Left the leaderboard', 'success: Joined the leaderboard', 'success: Authorization cancelled']);
    expect(host.textContent).toContain('Join Leaderboard');
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).not.toContain('My Rank');
  });

  it('reopens authorization with a new request instead of the consumed URL', async () => {
    state = 'pending_oauth';
    const popup = mockPopup();
    await render();
    await click('Pending authorization');
    await click('Open authorization page');
    const start = fetchMock.mock.calls.find(([path]) => String(path).endsWith('/register/start'));
    expect(start?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(start?.[1]?.body))).toEqual({});
    expect(popup.opener).toBeNull();
    expect(popup.location.replace).toHaveBeenCalledWith('https://example.org/authorize');
  });

  it('ignores an expired completion response arriving while reopening authorization', async () => {
    vi.useFakeTimers();
    state = 'pending_oauth';
    const oldComplete = deferFirstCompletion();
    const newStart = Promise.withResolvers<Response>();
    mockPopup();
    await render();
    await click('Pending authorization');
    expect(completeCalls()).toHaveLength(1);

    fetchMock.mockReturnValueOnce(newStart.promise);
    await click('Open authorization page');
    expect(calls()).toContain('/sub/api/v1/ranking/register/start');
    await act(async () => {
      state = 'unregistered';
      oldComplete.resolve(json({ error: { code: 'registration_request_expired' } }, 410));
    });
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(completeCalls()).toHaveLength(1);

    await act(async () => {
      state = 'pending_oauth';
      newStart.resolve(json({ authorize_url: 'https://example.org/authorize' }));
    });
    expect(completeCalls()).toHaveLength(2);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Open authorization page');

    completed = true;
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(completeCalls()).toHaveLength(3);
    expect(calls()).toContain('/sub/api/v1/ranking/leaderboards/usage/today?refresh=1');
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('restarts polling after reopening while an expired completion is still refreshing status', async () => {
    vi.useFakeTimers();
    state = 'pending_oauth';
    const oldComplete = deferFirstCompletion();
    const oldStatus = Promise.withResolvers<void>();
    const newStart = Promise.withResolvers<Response>();
    const respond = fetchMock.getMockImplementation()!;
    mockPopup();
    await render();
    await click('Pending authorization');

    fetchMock.mockImplementationOnce(async (input, init) => {
      expect(String(input)).toBe('/sub/api/v1/ranking/status');
      await oldStatus.promise;
      return respond(input, init);
    });
    await act(async () => {
      state = 'unregistered';
      oldComplete.resolve(json({ error: { code: 'registration_request_expired' } }, 410));
    });
    expect(calls().filter((path) => path.endsWith('/status'))).toHaveLength(2);
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(toasts()).toEqual(['error: GitHub authorization was not completed. Join again to retry.']);

    fetchMock.mockReturnValueOnce(newStart.promise);
    await click('Open authorization page');
    expect(calls()).toContain('/sub/api/v1/ranking/register/start');
    // 旧状态刷新在新注册写入后读到 pending_oauth。
    state = 'pending_oauth';
    await act(async () => oldStatus.resolve());
    expect(completeCalls()).toHaveLength(1);
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();

    await act(async () => newStart.resolve(json({ authorize_url: 'https://example.org/authorize' })));
    expect(completeCalls()).toHaveLength(2);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Open authorization page');

    completed = true;
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(completeCalls()).toHaveLength(3);
    expect(calls()).toContain('/sub/api/v1/ranking/leaderboards/usage/today?refresh=1');
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('polls at the requested interval after starting authorization in CPAMC embed and closes the dialog on success', async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/sub/ranking?embed=cpamc');
    state = 'unregistered';
    const popup = mockPopup();
    await render();
    expect(completeCalls()).toHaveLength(0);
    await click('Join Leaderboard');
    await click('Agree & authorize');

    const start = fetchMock.mock.calls.find(([path]) => String(path).endsWith('/register/start'))!;
    expect(JSON.parse(String(start[1]?.body))).toEqual({});
    expect(popup.location.replace).toHaveBeenCalledWith('https://example.org/authorize');
    expect(completeCalls()).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Open authorization page');
    expect(calls()).not.toContain('/sub/api/v1/ranking/leaderboards/usage/today?refresh=1');

    completed = true;
    await act(async () => vi.advanceTimersByTimeAsync(8999));
    expect(completeCalls()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(completeCalls()).toHaveLength(2);
    expect(calls()).toContain('/sub/api/v1/ranking/leaderboards/usage/today?refresh=1');
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).toContain('My Rank');
    // 等待弹窗退场动画结束。
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('stops polling and shows one authorization toast when the GitHub account reaches its seat limit', async () => {
    vi.useFakeTimers();
    state = 'unregistered';
    mockPopup();
    await render();
    await click('Join Leaderboard');
    await click('Agree & authorize');
    expect(completeCalls()).toHaveLength(1);

    fetchMock.mockImplementationOnce(async () => {
      state = 'unregistered';
      return json({ error: { code: 'github_account_seat_limit' } }, 409);
    });
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(completeCalls()).toHaveLength(2);
    expect(host.textContent).toContain('Join Leaderboard');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Agree & authorize');
    expect(dialog?.querySelector('[role="alert"]')).toBeNull();
    expect(toasts()).toEqual(['error: GitHub authorization was not completed. Join again to retry.']);
    expect(calls()).not.toContain('/sub/api/v1/ranking/leaderboards/usage/today?refresh=1');

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(completeCalls()).toHaveLength(2);
  });

  it('reports a finished authorization failure after the dialog was closed, but not a temporary one', async () => {
    vi.useFakeTimers();
    state = 'pending_oauth';
    await render();
    expect(completeCalls()).toHaveLength(1);

    await click('Pending authorization');
    fetchMock.mockResolvedValueOnce(json({}, 502));
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(completeCalls()).toHaveLength(2);
    expect(toasts()).toEqual([]);
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();

    // 开关弹窗不会额外触发一次授权检查。
    await act(async () => document.querySelector<HTMLButtonElement>('.modal-close-floating')!.click());
    expect(completeCalls()).toHaveLength(2);

    fetchMock.mockImplementationOnce(async () => {
      state = 'unregistered';
      return json({ error: { code: 'registration_request_expired' } }, 410);
    });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(toasts()).toEqual(['error: GitHub authorization was not completed. Join again to retry.']);
    expect(host.textContent).toContain('Join Leaderboard');
  });

  it('confirms a manual sync while the participation dialog stays open', async () => {
    const respond = fetchMock.getMockImplementation()!;
    let synced = false;
    fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/sync')) return respond(input, init);
      return synced ? new Response(null, { status: 204 }) : json({}, 502);
    });
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Alice · Participation"]')!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    await click('Sync now');
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    expect(toasts()).toEqual(['error: The ranking action failed. Try again.']);
    synced = true;
    await click('Sync now');
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    expect(toasts()).toEqual(['success: Sync requested']);
  });

  it('stops polling and refreshes status when registration_closed is returned on completion', async () => {
    state = 'pending_oauth';
    fetchMock.mockImplementation(async (input) => {
      const path = String(input).split('/api/v1/ranking/')[1];
      if (path === 'register/complete') {
        state = 'unregistered';
        return json({ error: { code: 'registration_closed' } }, 503);
      }
      if (path === 'status') return json({ status: state, client_id: '', display_name: '', avatar_id: '', pending_authorize_url: 'https://example.org/auth' });
      if (path === 'avatars/catalog') return json({ default_avatar_id: 3, avatars: [{ avatar_id: 3, path: 'images/default.webp' }] });
      return json(snapshot);
    });
    await render();
    expect(completeCalls()).toHaveLength(1);
    expect(host.textContent).toContain('Join Leaderboard');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(completeCalls()).toHaveLength(1);
  });

  it('keeps the restricted seat badge and retries avatar loading at the top', async () => {
    state = 'disabled';
    await render();
    const manageTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Alice · Participation"]')!;
    expect(manageTrigger.querySelector('[data-ranking-status-dot="disabled"]')).not.toBeNull();
    await act(async () => manageTrigger.click());
    expect(document.querySelector('[role="dialog"] [data-variant="danger"]')?.textContent).toBe('Restricted');
    await click('Close');

    await act(async () => root.unmount());
    root = createRoot(host);
    state = 'unregistered';
    let catalogFailures = 2;
    fetchMock.mockImplementation(async (input) => {
      const path = String(input).split('/api/v1/ranking/')[1];
      if (path === 'avatars/catalog') {
        if (catalogFailures-- > 0) return json({}, 502);
        return json({ default_avatar_id: 3, avatars: [{ avatar_id: 3, path: 'images/default.webp' }] });
      }
      if (path === 'status') return json({ status: 'unregistered' });
      return json(snapshot);
    });
    await render();
    await click('Join Leaderboard');
    const toggle = document.querySelector<HTMLButtonElement>('[data-ranking-fallback-avatar] button[aria-expanded]')!;
    await act(async () => toggle.click());
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(useNotificationStore.getState().toasts[0]).toMatchObject({ kind: 'error', message: 'Unable to load ranking data.', action: { label: 'Retry' } });
    await act(async () => useNotificationStore.getState().toasts[0].action!.onClick());
    expect(toasts()).toEqual([]);
    expect(document.querySelector('[aria-label="Avatar 3"]')).not.toBeNull();
  });

  it('renders client marks in podium meta rows and table rows without podium metric subtitles across boards, preserving avatar fallback and scoped tooltips', async () => {
    const clientEntries = [
      {
        ...snapshot.entries[0],
        rank: 1,
        client_id: '42',
        display_name: 'Alice',
        reporting_clients: ['cpa-usage-keeper', 'ecpa', 'keeper', 'unknown-agent'],
      },
      {
        ...snapshot.entries[1],
        rank: 2,
        client_id: '43',
        display_name: 'Bob',
        reporting_clients: ['oh-my-cpa', 'keeper'],
      },
      {
        rank: 3,
        client_id: '44',
        display_name: 'Carol',
        avatar_id: '3',
        metric: '1200000',
        reporting_clients: ['unrecognized-client'],
      },
      {
        rank: 4,
        client_id: '45',
        display_name: 'Dave',
        avatar_id: '3',
        metric: '900000',
        reporting_clients: ['easy-cliproxyapi', 'oh-my-cpa'],
      },
    ];

    let boardEntries = clientEntries;
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      const path = String(input).split('/api/v1/ranking/')[1];
      if (path === 'leaderboards/usage/today' || path === 'leaderboards/usage/today?refresh=1') {
        return Promise.resolve(json({ ...snapshot, entries: boardEntries }));
      }
      return respond(input, init);
    });

    const ref = await render();

    // 领奖台 1：本机参榜 + 客户端图标共存（客户端在前、My Rank 在后），且无副标题 Token usage。
    const podium1 = host.querySelector<HTMLElement>('[data-ranking-podium-rank="1"]')!;
    const podium1Meta = podium1.querySelector<HTMLElement>('[data-ranking-podium-meta]')!;
    expect(podium1Meta).not.toBeNull();
    expect(podium1.querySelector('header')?.textContent).not.toContain('Token usage');
    expect(
      Array.from(podium1Meta.querySelectorAll('[data-ranking-client]'), (el) => el.getAttribute('data-ranking-client')),
    ).toEqual(['keeper', 'easy-cliproxyapi']);
    expect(podium1Meta.firstElementChild?.hasAttribute('data-ranking-clients')).toBe(true);
    expect(podium1Meta.lastElementChild?.textContent).toContain('My Rank');

    // 领奖台 2：仅客户端图标、无 My Rank、无副标题。
    const podium2 = host.querySelector<HTMLElement>('[data-ranking-podium-rank="2"]')!;
    const podium2Meta = podium2.querySelector<HTMLElement>('[data-ranking-podium-meta]')!;
    expect(podium2Meta).not.toBeNull();
    expect(podium2.querySelector('header')?.textContent).not.toContain('Token usage');
    expect(podium2Meta.textContent).not.toContain('My Rank');
    expect(
      Array.from(podium2Meta.querySelectorAll('[data-ranking-client]'), (el) => el.getAttribute('data-ranking-client')),
    ).toEqual(['oh-my-cpa', 'keeper']);

    // 领奖台 3：仅有未知客户端且非本机，不渲染空的 .podiumMetaRow 容器。
    const podium3 = host.querySelector<HTMLElement>('[data-ranking-podium-rank="3"]')!;
    expect(podium3.querySelector('[data-ranking-podium-meta]')).toBeNull();
    expect(podium3.querySelector('[data-ranking-clients]')).toBeNull();
    expect(podium3.querySelector('header')?.textContent).not.toContain('Token usage');

    // 表格行：头像在首位（保证 tbody tr img 回退测试不受 ECPA 图标影响），客户端图标位于昵称右侧、My Rank 左侧。
    const row1 = host.querySelector<HTMLTableRowElement>('tbody tr:nth-child(1)')!;
    const row1Avatar = row1.querySelector<HTMLImageElement>('img')!;
    expect(row1Avatar.getAttribute('src')).toBe('https://avatars.githubusercontent.com/u/42?v=4');
    await act(async () => { row1Avatar.dispatchEvent(new Event('error')); });
    expect(row1.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe('/sub/api/v1/ranking/avatars/images/default.webp');

    const row1IdentityChildren = Array.from(row1.querySelectorAll('td:nth-child(2) > div > *'));
    expect(row1IdentityChildren).toHaveLength(4);
    expect(row1IdentityChildren[1]?.textContent).toBe('Alice');
    expect(row1IdentityChildren[2]?.hasAttribute('data-ranking-clients')).toBe(true);
    expect(row1IdentityChildren[3]?.textContent).toContain('My Rank');
    expect(
      Array.from(row1.querySelectorAll('[data-ranking-client]'), (el) => el.getAttribute('data-ranking-client')),
    ).toEqual(['keeper', 'easy-cliproxyapi']);

    const row3 = host.querySelector<HTMLTableRowElement>('tbody tr:nth-child(3)')!;
    expect(row3.querySelector('[data-ranking-clients]')).toBeNull();

    const row4 = host.querySelector<HTMLTableRowElement>('tbody tr:nth-child(4)')!;
    expect(
      Array.from(row4.querySelectorAll('[data-ranking-client]'), (el) => el.getAttribute('data-ranking-client')),
    ).toEqual(['easy-cliproxyapi', 'oh-my-cpa']);

    // 领奖台主指标区与表格数值列均不含多余 tabindex。
    expect(host.querySelector('[data-ranking-podium-rank] > :not(header) [tabindex]')).toBeNull();
    expect(host.querySelector('tbody td:nth-child(n+3) [tabindex]')).toBeNull();

    // 悬停提示与 aria-describedby 精确绑定：相同客户端图标（podium1/podium2/row1）仅当前激活项绑定，并验证 mouseleave 释放。
    const podium1Keeper = podium1.querySelector<HTMLElement>('[data-ranking-client="keeper"]')!;
    const podium2Keeper = podium2.querySelector<HTMLElement>('[data-ranking-client="keeper"]')!;
    const row1Keeper = row1.querySelector<HTMLElement>('[data-ranking-client="keeper"]')!;
    const row1Ecpa = row1.querySelector<HTMLElement>('[data-ranking-client="easy-cliproxyapi"]')!;
    const podium2Omc = podium2.querySelector<HTMLElement>('[data-ranking-client="oh-my-cpa"]')!;

    await act(async () => {
      podium1Keeper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const hoverTipId = podium1Keeper.getAttribute('aria-describedby');
    expect(hoverTipId).toBeTruthy();
    expect(document.getElementById(hoverTipId!)?.textContent).toBe('Reported via Keeper');
    expect(podium2Keeper.getAttribute('aria-describedby')).toBeNull();
    expect(row1Keeper.getAttribute('aria-describedby')).toBeNull();

    await act(async () => {
      podium1Keeper.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(podium1Keeper.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(hoverTipId!)).toBeNull();

    // 悬停后按 Escape 关闭提示。
    await act(async () => {
      podium1Keeper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const escHoverTipId = podium1Keeper.getAttribute('aria-describedby');
    expect(escHoverTipId).toBeTruthy();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(podium1Keeper.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(escHoverTipId!)).toBeNull();

    // 悬停 A 时 Tab 到 B：提示跟随新焦点 B，移开 A 后仍保持 B。
    await act(async () => {
      podium1Keeper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(podium1Keeper.getAttribute('aria-describedby')).toBeTruthy();
    await act(async () => row1Ecpa.focus());
    const focusTipId = row1Ecpa.getAttribute('aria-describedby');
    expect(focusTipId).toBeTruthy();
    expect(podium1Keeper.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(focusTipId!)?.textContent).toBe('Reported via EasyCLIProxyAPI');
    expect(podium2Omc.getAttribute('aria-describedby')).toBeNull();

    await act(async () => {
      podium1Keeper.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(row1Ecpa.getAttribute('aria-describedby')).toBe(focusTipId);
    expect(document.getElementById(focusTipId!)?.textContent).toBe('Reported via EasyCLIProxyAPI');

    // focus A -> hover B -> mouseleave B 回退到 A，再验证 Escape 与 blur 释放。
    await act(async () => {
      podium2Omc.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(podium2Omc.getAttribute('aria-describedby')).toBe(focusTipId);
    expect(row1Ecpa.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(focusTipId!)?.textContent).toBe('Reported via Oh-My-CPA');

    await act(async () => {
      podium2Omc.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(podium2Omc.getAttribute('aria-describedby')).toBeNull();
    expect(row1Ecpa.getAttribute('aria-describedby')).toBe(focusTipId);
    expect(document.getElementById(focusTipId!)?.textContent).toBe('Reported via EasyCLIProxyAPI');

    await act(async () => {
      row1Ecpa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(row1Ecpa.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(focusTipId!)).toBeNull();
    await act(async () => row1Ecpa.blur());

    // 同榜刷新导致悬停行名次对调：aria-describedby 保持在原参与者图标上，mouseleave 后正常释放且不阻塞后续键盘 focus。
    await act(async () => {
      row1Keeper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const reorderTipId = row1Keeper.getAttribute('aria-describedby');
    expect(reorderTipId).toBeTruthy();
    expect(document.getElementById(reorderTipId!)?.textContent).toBe('Reported via Keeper');

    boardEntries = [
      { ...clientEntries[1]!, rank: 1, metric: '9900000000000000' },
      { ...clientEntries[0]!, rank: 2, metric: '9007199254740993' },
      clientEntries[2]!,
      clientEntries[3]!,
    ];
    await act(async () => ref.current!.refresh(true));

    const swappedRow1 = host.querySelector<HTMLTableRowElement>('tbody tr:nth-child(1)')!;
    const swappedRow2 = host.querySelector<HTMLTableRowElement>('tbody tr:nth-child(2)')!;
    expect(host.querySelector('[data-ranking-podium-slot="1"]')).toBe(podium1);
    expect(podium1.querySelector('strong[title="Bob"]')?.textContent).toBe('Bob');
    expect(swappedRow1.textContent).toContain('Bob');
    expect(swappedRow2.textContent).toContain('Alice');
    const aliceKeeperAfterSwap = swappedRow2.querySelector<HTMLElement>('[data-ranking-client="keeper"]')!;
    const bobKeeperAfterSwap = swappedRow1.querySelector<HTMLElement>('[data-ranking-client="keeper"]')!;
    const bobOmcAfterSwap = swappedRow1.querySelector<HTMLElement>('[data-ranking-client="oh-my-cpa"]')!;
    expect(aliceKeeperAfterSwap).toBe(row1Keeper);
    expect(aliceKeeperAfterSwap.getAttribute('aria-describedby')).toBe(reorderTipId);
    expect(bobKeeperAfterSwap.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(reorderTipId!)?.textContent).toBe('Reported via Keeper');

    await act(async () => {
      aliceKeeperAfterSwap.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(aliceKeeperAfterSwap.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(reorderTipId!)).toBeNull();

    await act(async () => bobOmcAfterSwap.focus());
    const afterSwapFocusTipId = bobOmcAfterSwap.getAttribute('aria-describedby');
    expect(afterSwapFocusTipId).toBeTruthy();
    expect(document.getElementById(afterSwapFocusTipId!)?.textContent).toBe('Reported via Oh-My-CPA');
    await act(async () => bobOmcAfterSwap.blur());
    expect(bobOmcAfterSwap.getAttribute('aria-describedby')).toBeNull();

    // 同榜刷新卸载已悬停行：脱离文档的锚点自动关闭并清理引用，不阻塞后续键盘聚焦。
    const row4Ecpa = host.querySelector<HTMLElement>('tbody tr:nth-child(4) [data-ranking-client="easy-cliproxyapi"]')!;
    await act(async () => {
      row4Ecpa.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const removedRowTipId = row4Ecpa.getAttribute('aria-describedby');
    expect(removedRowTipId).toBeTruthy();

    boardEntries = clientEntries.slice(0, 3);
    await act(async () => ref.current!.refresh(true));
    expect(row4Ecpa.isConnected).toBe(false);
    expect(document.getElementById(removedRowTipId!)).toBeNull();

    const alicePodiumKeeper = host.querySelector<HTMLElement>('[data-ranking-podium-rank="1"] [data-ranking-client="keeper"]')!;
    const bobPodiumOmc = host.querySelector<HTMLElement>('[data-ranking-podium-rank="2"] [data-ranking-client="oh-my-cpa"]')!;
    await act(async () => bobPodiumOmc.focus());
    expect(bobPodiumOmc.getAttribute('aria-describedby')).toBeTruthy();
    await act(async () => bobPodiumOmc.blur());
    expect(bobPodiumOmc.getAttribute('aria-describedby')).toBeNull();

    // 从图标起手滑动由浏览器接管并 pointercancel，不打开提示。
    await act(async () => {
      alicePodiumKeeper.dispatchEvent(touchPointer('pointerdown'));
      alicePodiumKeeper.dispatchEvent(touchPointer('pointercancel'));
    });
    expect(alicePodiumKeeper.getAttribute('aria-describedby')).toBeNull();
    expect(document.body.textContent).not.toContain('Reported via Keeper');

    // 移动端触屏（pointerType === "touch"）轻点打开、切换、再次轻点关闭以及外部点击关闭。
    const touchOpenEvent = await tapTouch(alicePodiumKeeper);
    expect(touchOpenEvent.defaultPrevented).toBe(true);
    const touchTipId = alicePodiumKeeper.getAttribute('aria-describedby');
    expect(touchTipId).toBeTruthy();
    expect(document.getElementById(touchTipId!)?.textContent).toBe('Reported via Keeper');

    const touchSwitchEvent = await tapTouch(bobPodiumOmc);
    expect(touchSwitchEvent.defaultPrevented).toBe(true);
    expect(alicePodiumKeeper.getAttribute('aria-describedby')).toBeNull();
    expect(bobPodiumOmc.getAttribute('aria-describedby')).toBe(touchTipId);
    expect(document.getElementById(touchTipId!)?.textContent).toBe('Reported via Oh-My-CPA');

    const touchToggleCloseEvent = await tapTouch(bobPodiumOmc);
    expect(touchToggleCloseEvent.defaultPrevented).toBe(true);
    expect(bobPodiumOmc.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(touchTipId!)).toBeNull();

    await tapTouch(alicePodiumKeeper);
    expect(alicePodiumKeeper.getAttribute('aria-describedby')).toBe(touchTipId);
    await act(async () => {
      host.querySelector('th')!.dispatchEvent(touchPointer('pointerdown'));
    });
    expect(alicePodiumKeeper.getAttribute('aria-describedby')).toBeNull();
    expect(document.getElementById(touchTipId!)).toBeNull();

    // 切换其余全部 4 个榜单 Tab，确认所有领奖台卡片均不再显示副标题且客户端图标持续生效。
    const otherBoards = [
      { button: 'Total Cost', board: 'cost', hint: 'Total cost', metric: '1234567.89' },
      { button: 'Cache Reuse', board: 'cache', hint: 'Cache reuse rate', metric: '82.40' },
      { button: 'Reliability', board: 'success', hint: 'Reliability score', metric: '99.10' },
      { button: 'First-Token Latency', board: 'ttft', hint: 'Mean TTFT', metric: '210.00' },
    ] as const;

    for (const item of otherBoards) {
      fetchMock.mockResolvedValueOnce(json({
        ...snapshot,
        board: item.board,
        entries: clientEntries.map((entry, idx) => ({
          ...entry,
          metric: item.board === 'ttft' ? String(200 + idx * 100) : item.metric,
        })),
      }));
      await click(item.button);
      expect(host.querySelector(`[data-board="${item.board}"]`)).not.toBeNull();
      const cards = Array.from(host.querySelectorAll<HTMLElement>('[data-ranking-podium-rank]'));
      expect(cards).toHaveLength(3);
      for (const card of cards) {
        expect(card.textContent).not.toContain(item.hint);
      }
      expect(cards[0]!.querySelectorAll('[data-ranking-client]')).toHaveLength(2);
      expect(cards[1]!.querySelectorAll('[data-ranking-client]')).toHaveLength(2);
      expect(cards[2]!.querySelector('[data-ranking-podium-meta]')).toBeNull();
    }
  });

  it('disables the join button without opening the modal when joinDisabled is true', async () => {
    state = 'unregistered';
    await act(async () => {
      root.render(<RankingSection timezone="UTC" joinDisabled />);
    });
    const joinButton = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Join Leaderboard');
    expect(joinButton).toBeDefined();
    expect(joinButton!.disabled).toBe(true);
    await act(async () => joinButton!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
