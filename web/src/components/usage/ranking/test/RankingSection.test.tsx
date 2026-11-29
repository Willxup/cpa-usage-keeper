// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { RankingSection, type RankingHandle } from '../RankingSection';
import type { Participation } from '../rankingApi';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const fetchMock = vi.fn<typeof fetch>();
let root: Root, host: HTMLDivElement, state: Participation, completed: boolean;
const calls = () => fetchMock.mock.calls.map(([input]) => String(input));
const click = async (text: string) => {
  const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text && !b.disabled);
  expect(button, `missing button ${text}`).toBeDefined();
  await act(async () => button!.click());
};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const mockPopup = () => {
  const popup = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  return popup;
};
const snapshot = {
  board: 'overall',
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
      metric: '92.45',
      details: {
        total_tokens: '9007199254740993',
        request_count: '1280',
        success_rate: '99.22',
        cache_read_rate: null,
        ttft_mean_ms: '0.50',
        latency_mean_ms: '1850.00',
      },
    },
    {
      rank: 2,
      client_id: '43',
      display_name: 'Bob',
      avatar_id: '3',
      metric: '88.10',
      details: {
        total_tokens: '2500000',
        request_count: '420',
        success_rate: '98.50',
        cache_read_rate: '75.00',
        ttft_mean_ms: '210.00',
        latency_mean_ms: '1200.00',
      },
    },
  ],
};

const render = async (onAuthRequired?: () => void) => {
  const ref = createRef<RankingHandle>();
  await act(async () => root.render(<RankingSection ref={ref} onAuthRequired={onAuthRequired} />));
  return ref;
};

beforeEach(() => {
  window.history.replaceState(null, '', '/sub/ranking');
  window.__APP_BASE_PATH__ = '/sub';
  state = 'active';
  completed = false;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  fetchMock.mockReset().mockImplementation(async (input) => {
    const path = String(input).split('/api/v1/ranking/')[1];
    switch (path) {
      case 'avatars/catalog':
        return json({ default_avatar_id: 3, avatars: [{ avatar_id: 3, path: 'images/default.webp' }] });
      case 'status':
        return json({
          status: state,
          client_id: '42',
          display_name: 'Alice',
          avatar_id: '3',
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
      case 'leaderboards/overall/today':
      case 'leaderboards/overall/today?refresh=1':
        return json(snapshot);
      default:
        throw new Error(`Unexpected request ${path}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.__APP_BASE_PATH__;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('admin ranking', () => {
  it('renders a single leaderboard card with podium, exact counts, fallback avatars and local seat', async () => {
    const ref = await render();
    expect(host.querySelectorAll('.card')).toHaveLength(1);
    expect(host.querySelectorAll('[data-ranking-podium-rank]')).toHaveLength(2);
    expect(host.querySelector('[data-ranking-podium-rank="1"]')?.textContent).toContain('This Instance');
    expect(host.querySelector('tbody img')?.getAttribute('src')).toBe('/sub/api/v1/ranking/avatars/images/default.webp');

    const count = host.querySelector<HTMLElement>('tbody [aria-label="9,007,199,254,740,993"]')!;
    await act(async () => count.focus());
    expect(Array.from(document.querySelectorAll('[role="tooltip"]'), (tip) => tip.textContent)).toContain('9,007,199,254,740,993');

    await act(async () => ref.current!.refresh(true));
    expect(calls().slice(-2)).toEqual(expect.arrayContaining(['/sub/api/v1/ranking/status', '/sub/api/v1/ranking/leaderboards/overall/today?refresh=1']));

    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    await click('Token Usage');
    expect(host.querySelectorAll('th')).toHaveLength(9);
    expect(host.querySelector('tbody')?.textContent).toContain('92.45 pts');
    await act(async () => pending.resolve(json({ ...snapshot, board: 'usage', entries: [{ ...snapshot.entries[0], metric: '1520394102' }] })));
    expect(host.querySelectorAll('th')).toHaveLength(3);
    expect(host.querySelector('tbody')?.textContent).toContain('1.52 B');
  });

  it('uses unified pill Select dropdowns for both board and period on mobile viewports', async () => {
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
    const selects = host.querySelectorAll('button[aria-haspopup="listbox"]');
    expect(selects).toHaveLength(2);
    expect(selects[0]?.getAttribute('aria-label')).toBe('Leaderboard type');
    expect(selects[1]?.getAttribute('aria-label')).toBe('Period');
  });

  it.each([401, 403])('clears the previous seat when status refresh returns %i', async (status) => {
    const onAuthRequired = vi.fn();
    const ref = await render(onAuthRequired);
    expect(host.textContent).toContain('This Instance');
    fetchMock.mockResolvedValueOnce(json({}, status));
    await act(async () => ref.current!.refresh());
    expect(host.textContent).not.toContain('This Instance');
    expect(onAuthRequired).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  });

  it('distinguishes cache generation, empty boards and retryable errors', async () => {
    await render();
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'leaderboard_unavailable' } }, 503));
    await click('Last Week');
    expect(host.querySelector('.empty-title')?.textContent).toContain('being generated');
    fetchMock.mockResolvedValueOnce(json({ ...snapshot, period: 'month', entries: [] }));
    await click('Last Month');
    expect(host.querySelector('.empty-title')?.textContent).toBe('No leaderboard entries');
    fetchMock.mockResolvedValueOnce(json({}, 502));
    await click('Yesterday');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    fetchMock.mockResolvedValueOnce(json({ ...snapshot, period: 'yesterday' }));
    await click('Retry');
    expect(host.querySelector('tbody')).not.toBeNull();
  });

  it('starts with the catalog default, uses action pill buttons, polls on focus and confirms withdrawal', async () => {
    state = 'unregistered';
    const popup = mockPopup();
    await render();
    await click('Join Leaderboard');
    expect(document.querySelector('[aria-label="Avatar 3"]')?.getAttribute('aria-pressed')).toBe('true');

    const authorizeBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Authorize with GitHub')!;
    const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!;
    expect(authorizeBtn.classList.contains('btn-action')).toBe(true);
    expect(cancelBtn.classList.contains('btn-action')).toBe(true);

    await click('Authorize with GitHub');
    const start = fetchMock.mock.calls.find(([path]) => String(path).endsWith('/register/start'))!;
    expect(JSON.parse(String(start[1]?.body))).toEqual({ avatar_id: '3', return_to: `${window.location.origin}/sub/ranking?ranking_oauth=1` });
    expect(popup.location.replace).toHaveBeenCalledWith('https://example.org/authorize');
    expect(document.body.textContent).toContain('Open authorization page');

    completed = true;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(host.textContent).toContain('This Instance');

    const manageTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Alice · Participation"]')!;
    await act(async () => manageTrigger.click());
    await click('Leave');
    expect(calls().filter((path) => path.endsWith('/withdraw'))).toHaveLength(0);
    await click('Confirm withdrawal');
    expect(host.textContent).toContain('Join Leaderboard');
    expect(host.textContent).not.toContain('This Instance');
  });

  it('reopens authorization with a new request instead of the consumed URL', async () => {
    state = 'pending_oauth';
    const popup = mockPopup();
    await render();
    await click('Pending authorization');
    await click('Open authorization page');
    const start = fetchMock.mock.calls.find(([path]) => String(path).endsWith('/register/start'));
    expect(start?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(start?.[1]?.body))).toEqual({ return_to: `${window.location.origin}/sub/ranking?ranking_oauth=1` });
    expect(popup.opener).toBeNull();
    expect(popup.location.replace).toHaveBeenCalledWith('https://example.org/authorize');
  });

  it('consumes the OAuth return flag once without removing embed mode', async () => {
    window.history.replaceState(null, '', '/sub/ranking?embed=cpamc&ranking_oauth=1');
    completed = true;
    await render();
    expect(window.location.search).toBe('?embed=cpamc');
    expect(calls().filter((path) => path.endsWith('/register/complete'))).toHaveLength(1);
    expect(calls()).toContain('/sub/api/v1/ranking/leaderboards/overall/today?refresh=1');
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
    expect(calls().filter((path) => path.endsWith('/register/complete'))).toHaveLength(1);
    expect(host.textContent).toContain('Join Leaderboard');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(calls().filter((path) => path.endsWith('/register/complete'))).toHaveLength(1);
  });
});
