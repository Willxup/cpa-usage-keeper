// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { KeyRankingPage } from '../KeyRankingPage';
import { insightsSample } from '@/components/usage/ranking/test/insightsSample';
import { KeyViewerShell } from '@/features/key-viewer/KeyViewerShell';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());

it('keeps viewer ranking read-only, refreshes the board and public insights and gates the nav item', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    requests.push(input);
    if (input.endsWith('/catalog')) return Response.json({ avatars: [] });
    if (input.includes('/insights/')) return Response.json({}, { status: 404 });
    return Response.json({
      board: 'usage',
      period: 'today', start: '2026-11-24', end: '2026-11-25',
      entries: [{
        rank: 1,
        client_id: '42',
        display_name: 'Alice',
        metric: '1500000',
        avatar_id: '1',
        reporting_clients: ['keeper', 'oh-my-cpa'],
      }],
    });
  });
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<KeyRankingPage onNavigate={() => {}} rankingEnabled />));
    expect(host.querySelector('[href="/key-ranking"]')).not.toBeNull();
    expect(host.querySelectorAll('.card')).toHaveLength(1);
    expect(host.textContent).toContain('Alice'); expect(host.textContent).not.toContain('My Rank');
    expect(
      Array.from(host.querySelectorAll('[data-ranking-podium-rank="1"] [data-ranking-client]'), (el) => el.getAttribute('data-ranking-client')),
    ).toEqual(['keeper', 'oh-my-cpa']);
    expect(
      Array.from(host.querySelectorAll('tbody tr:first-child [data-ranking-client]'), (el) => el.getAttribute('data-ranking-client')),
    ).toEqual(['keeper', 'oh-my-cpa']);
    expect(host.querySelector('[data-dashboard-filter]')).toBeNull();
    expect(host.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed');
    expect(host.querySelector('[data-load-failure]')?.textContent).toBe('Unable to load insights.');
    expect(host.querySelector('[data-load-failure] button')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-dashboard-refresh]')!.click());
    expect(requests.sort()).toEqual([
      '/api/v1/ranking/avatars/catalog',
      '/api/v1/ranking/insights/models?granularity=day', '/api/v1/ranking/insights/models?granularity=day&refresh=1',
      '/api/v1/ranking/leaderboards/usage/today', '/api/v1/ranking/leaderboards/usage/today?refresh=1',
    ]);
    await act(async () => root.render(<KeyViewerShell activePage="overview" onRefresh={() => {}} onNavigate={() => {}}>Overview</KeyViewerShell>));
    expect(host.querySelector('[href="/key-ranking"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('keeps the leaderboard and clears the toolbar status when all reads recover', async () => {
  let failing = false;
  vi.stubGlobal('fetch', async (input: string) => {
    if (input.endsWith('/catalog')) return Response.json({ avatars: [] });
    if (failing) return Response.json({}, { status: 502 });
    if (input.includes('/insights/')) return Response.json(insightsSample('day'));
    return Response.json({
      board: 'usage', period: 'today', start: '2026-11-24', end: '2026-11-25',
      entries: [{ rank: 1, client_id: '42', display_name: 'Alice', metric: '1500000', avatar_id: '1' }],
    });
  });
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const refresh = () => act(async () => host.querySelector<HTMLButtonElement>('[data-dashboard-refresh]')!.click());
  try {
    await act(async () => root.render(<KeyRankingPage onNavigate={() => {}} rankingEnabled />));
    expect(host.querySelector('[data-dashboard-status]')).toBeNull();
    failing = true;
    await refresh();
    expect(host.querySelector('tbody')?.textContent).toContain('Alice');
    expect(host.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed');
    expect(host.querySelector('[data-load-failure]')).toBeNull();
    failing = false;
    await refresh();
    expect(host.querySelector('[data-dashboard-status]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
