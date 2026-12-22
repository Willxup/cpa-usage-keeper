// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import type { CodexQuotaHistoryCycle, CodexQuotaHistoryResponse, UsageIdentity } from '@/lib/types';

const mocks = vi.hoisted(() => ({ fetchUsageIdentities: vi.fn(), fetchCodexQuotaHistory: vi.fn(), apiFetch: vi.fn(), chartProps: [] as unknown[] }));
// Only the read endpoints exist in this module mock (apiFetch serves the
// key-usage read); any refresh, reset or cache call would fail without a server.
vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  fetchUsageIdentities: mocks.fetchUsageIdentities,
  fetchCodexQuotaHistory: mocks.fetchCodexQuotaHistory,
  apiFetch: mocks.apiFetch,
}));
vi.mock('react-chartjs-2', () => ({ Line: (props: unknown) => { mocks.chartProps.push(props); return <div data-testid="pool-chart" />; } }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key, i18n: { language: 'en' } }),
}));
import { QuotaPoolSection } from '@/components/usage/quotas/QuotaPoolSection';
import { poolMembers } from '@/components/usage/quotas/useQuotaPoolHistory';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const hour = 3_600_000;
const week = 168 * hour;
const now = Date.parse('2026-10-14T12:00:00Z');
const iso = (value: number) => new Date(value).toISOString();
const usage = { requests: 0, successful_requests: 0, failed_requests: 0, input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 0, total_cost_usd: 0, cost_available: true };

function identity(id: string, type: string, extra: Partial<UsageIdentity> = {}): UsageIdentity {
  return { id, name: `${id}@example.test`, auth_type: 1, auth_type_name: 'Credential', identity: id, type, provider: type, prefix: '', disabled: false, is_deleted: false, total_requests: 0, success_count: 0, failure_count: 0, input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cache_read_tokens: 0, total_tokens: 0, last_aggregated_usage_event_id: '0', created_at: iso(now), ...extra } as UsageIdentity;
}

function weeklyCycle(drops: [number, number][]): CodexQuotaHistoryCycle {
  const start = now - 48 * hour;
  return {
    id: 1, status: 'current', window_seconds: 604_800, window_started_at: iso(start), reset_at: iso(start + week), effective_started_at: iso(start), effective_ended_at: iso(start + week),
    first_observed_at: iso(start + hour), last_observed_at: iso(now), first_remaining_percent: 100, last_remaining_percent: drops.at(-1)?.[0] ?? 100, observation_count: 3, usage,
    transitions: drops.map(([to, at], index) => ({ from_remaining_percent: index === 0 ? 100 : drops[index - 1][0], to_remaining_percent: to, percentage_points: 1, is_direct: false, interval_started_at: iso(index === 0 ? start + hour : drops[index - 1][1]), interval_ended_at: iso(at), usage, tokens_per_point: 0, cost_per_point: 0, cost_per_point_available: false })),
  };
}

function history(cycles: CodexQuotaHistoryCycle[], role = 'secondary', seconds = 604_800, windows = [{ window_role: role, window_seconds: seconds, has_current_cycle: true, last_observed_at: iso(now) }]): CodexQuotaHistoryResponse {
  return { generated_at: iso(now), range_start: iso(now - 30 * 24 * hour), windows, selected_window: windows.find((window) => window.window_role === role) ?? null, cycles };
}

describe('quota pool membership', () => {
  it('includes enabled, nondeleted Claude and Codex credentials only', () => {
    const members = poolMembers([
      identity('claude-a', 'claude', { alias: 'Team A' }), identity('codex-a', 'codex'),
      identity('deleted', 'claude', { is_deleted: true }), identity('disabled', 'claude', { disabled: true }),
      identity('provider', 'claude', { auth_type: 2 }), identity('gemini', 'gemini-cli'), identity(' ', 'claude', { identity: ' ' }),
    ]);
    expect(members).toEqual([
      { id: 'claude-a', provider: 'claude', label: 'Team A' },
      { id: 'codex-a', provider: 'codex', label: 'codex-a@example.test' },
    ]);
  });
});

const observed = { visible: true };

describe('QuotaPoolSection', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(now);
    mocks.fetchUsageIdentities.mockReset(); mocks.fetchCodexQuotaHistory.mockReset(); mocks.apiFetch.mockReset(); mocks.chartProps.length = 0;
    observed.visible = true;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() { if (observed.visible) this.callback([{ isIntersecting: true }]); }
      disconnect() {}
    });
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  const render = async () => {
    await act(async () => { root.render(<QuotaPoolSection clockOffset={0} />); });
    await act(async () => { await Promise.resolve(); });
  };
  const text = () => container.textContent ?? '';

  it('sums known accounts, excludes unknown ones and derives burn from recorded drops', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('a', 'claude'), identity('b', 'claude'), identity('broken', 'claude')] });
    mocks.fetchCodexQuotaHistory.mockImplementation(async (authIndex: string) => {
      if (authIndex === 'a') return history([weeklyCycle([[90, now - 24 * hour], [70, now - 2 * hour]])]);
      if (authIndex === 'b') return history([weeklyCycle([[50, now - 3 * hour]])]);
      throw new ApiError('boom', 500);
    });
    await render();
    expect(mocks.fetchCodexQuotaHistory).toHaveBeenCalledWith('a', { windowRole: 'secondary' }, expect.any(AbortSignal));
    expect(container.querySelector('[data-pool-current]')?.textContent).toBe('120%');
    expect(text()).toContain('key_quota.pool_of:{"capacity":"200%"}');
    expect(text()).toContain('key_quota.pool_unknown:{"count":1}');
    expect(text()).toContain('key_quota.pool_accounts:{"count":3}');
    // Weekly defaults to a three-day burn: 30 points (a) + 50 points (b) over 72 hours.
    expect(text()).toContain('1.1%/h');
    expect(text()).toContain('key_quota.pool_runs_out:');
    expect(text()).toContain('key_quota.pool_first_empty');
    expect(container.querySelectorAll('[data-quota-pool]')).toHaveLength(1);
    expect(container.querySelector('[data-testid="pool-chart"]')).not.toBeNull();
  });

  it('says quota lasts until the reset, with what is left', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('a', 'claude')] });
    mocks.fetchCodexQuotaHistory.mockResolvedValue(history([weeklyCycle([[82, now - 2 * hour]])]));
    await render();
    // 18 points over 72 hours leaves 82 - 0.25 * 120 = 52 at the reset.
    expect(text()).toContain('key_quota.pool_lasts:{"left":"52%"}');
  });

  it('reads the role that reports the requested duration when the default guess does not', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('free', 'codex')] });
    const windows = [{ window_role: 'primary', window_seconds: 604_800, has_current_cycle: true, last_observed_at: iso(now) }];
    mocks.fetchCodexQuotaHistory
      .mockResolvedValueOnce(history([], 'secondary', 604_800, windows))
      .mockResolvedValueOnce(history([weeklyCycle([[40, now - hour]])], 'primary', 604_800, windows));
    await render();
    expect(mocks.fetchCodexQuotaHistory.mock.calls.map((call) => call[1])).toEqual([{ windowRole: 'secondary' }, { windowRole: 'primary' }]);
    expect(container.querySelector('[data-pool-current]')?.textContent).toBe('40%');
  });

  it('clears data and explains a cost recalculation instead of showing stale history', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('a', 'claude')] });
    mocks.fetchCodexQuotaHistory.mockRejectedValue(new ApiError('busy', 503, 'costs_busy'));
    await render();
    expect(text()).toContain('key_quota.pool_costs_busy');
    expect(container.querySelector('[data-quota-pool]')).toBeNull();
  });

  it('navigates and changes projections without reading history again', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('a', 'claude')] });
    mocks.fetchCodexQuotaHistory.mockResolvedValue(history([weeklyCycle([[70, now - 2 * hour]])]));
    await render();
    const calls = mocks.fetchCodexQuotaHistory.mock.calls.length;
    const click = async (label: string) => {
      const button = [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === label || candidate.getAttribute('aria-label') === label);
      expect(button, label).toBeTruthy();
      await act(async () => { button!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    };
    await click('key_quota.next_range');
    await click('key_quota.today');
    await click('2×');
    await click('24h');
    await click('key_quota.pool_mode_drain');
    expect(mocks.fetchCodexQuotaHistory.mock.calls.length).toBe(calls);
    await click('key_quota.window_short');
    expect(mocks.fetchCodexQuotaHistory).toHaveBeenLastCalledWith('a', { windowRole: 'primary' }, expect.any(AbortSignal));
  });

  it('reads nothing until the section scrolls into view', async () => {
    observed.visible = false;
    await render();
    expect(mocks.fetchUsageIdentities).not.toHaveBeenCalled();
    expect(mocks.fetchCodexQuotaHistory).not.toHaveBeenCalled();
    expect(text()).toContain('key_quota.pool_loading');
  });

  it('hides First empty for one account and separates estimated keys from measured use when toggled', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('a', 'codex')] });
    const shortStart = now - 2 * hour;
    const shortCycle = { ...weeklyCycle([[80, now - hour]]), window_seconds: 18_000, window_started_at: iso(shortStart), reset_at: iso(shortStart + 5 * hour), effective_started_at: iso(shortStart), effective_ended_at: iso(shortStart + 5 * hour), first_observed_at: iso(shortStart + 60_000) };
    shortCycle.transitions[0].interval_started_at = iso(shortStart + 60_000);
    mocks.fetchCodexQuotaHistory.mockImplementation(async (_authIndex: string, options: { windowRole?: string }) => options.windowRole === 'primary'
      ? history([shortCycle], 'primary', 18_000)
      : history([weeklyCycle([[90, now - 24 * hour], [70, now - 2 * hour]])]));
    const windowStart = now - 48 * hour;
    const estimateStep = (from: number, to: number, start: number, end: number, keys: { key_id: string; requests: number; points?: number }[]) =>
      ({ from_percent: from, to_percent: to, start: iso(start), end: iso(end), status: 'estimated', keys });
    mocks.apiFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
      keys: [{ id: 'key-7', label: 'Alice' }, { id: 'key-8', label: 'Bob' }],
      credentials: [{ auth_index: 'a', plan: 'pro-20x', cycles: [{ window_started_at: iso(windowStart), effective_end: iso(windowStart + week), steps: [
        estimateStep(100, 100, windowStart, windowStart + hour, []),
        // 10 measured points with no proxy requests in the interval.
        estimateStep(100, 90, windowStart + hour, now - 24 * hour, []),
        // 20 measured points; the proxy estimate covers 8 of them.
        estimateStep(90, 70, now - 24 * hour, now - 2 * hour, [{ key_id: 'key-7', requests: 4, points: 6 }, { key_id: 'key-8', requests: 1, points: 2 }]),
      ] }] }],
    }) });
    await render();
    expect(text()).not.toContain('key_quota.pool_first_empty');
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    const click = async (label: string) => {
      const button = [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
      await act(async () => { button!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    };
    await click('key_quota.pool_by_key');
    expect(String(mocks.apiFetch.mock.calls[0][0])).toContain('/quota/pool/estimate?auth_index=a&days=30');
    const chip = (id: string) => container.querySelector(`[data-key-id="${id}"]`)?.textContent;
    // Estimates are marked approximate; measured categories are whole points.
    expect(chip('key-7')).toBe('Alice≈6.0%');
    expect(chip('key-8')).toBe('Bob≈2.0%');
    // 30 measured, 8 estimated: the rest is unexplained, never a share of its own.
    expect(chip('unexplained')).toBe('key_quota.pool_unexplained≈22.0%');
    expect(text()).toContain('key_quota.pool_by_key_since:');
    expect(text()).toContain('"used":"30%"');
    // Remaining splits the measured used area into estimated keys and measured categories.
    const banded = mocks.chartProps.at(-1) as { data: { datasets: { label: string; stack?: string; data: { x: number; y: number | null }[] }[] }; options: { scales: { y: { stacked?: boolean } } } };
    // Chart.js stacks datasets carrying a stack key unless the axis says otherwise.
    expect(banded.options.scales.y.stacked).toBe(false);
    expect(banded.data.datasets.some((dataset) => dataset.stack !== undefined)).toBe(false);
    expect(banded.data.datasets.map((dataset) => dataset.label)).toEqual([
      'band:capacity', 'band:key-7', 'band:key-8', 'band:unexplained', 'band:not_estimated', 'band:pending', 'key_quota.pool_recorded', 'key_quota.pool_projected',
    ]);
    const lastY = (label: string) => banded.data.datasets.find((dataset) => dataset.label === label)!.data.at(-1)!.y;
    expect(['band:key-7', 'band:key-8', 'band:unexplained', 'band:pending'].map(lastY)).toEqual([94, 92, 70, 70]);
    // Drain rate stays the provider measurement: no per-key stack.
    await click('key_quota.pool_mode_drain');
    const drain = mocks.chartProps.at(-1) as { data: { datasets: { label: string; yAxisID?: string }[] } };
    expect(drain.data.datasets.map((dataset) => dataset.label)).toEqual(['key_quota.pool_recorded', 'key_quota.pool_projected']);
    expect(drain.data.datasets.map((dataset) => dataset.yAxisID)).toEqual(['y', 'y']);
    // Five-hour windows are never converted: no estimate read, a measured-only note.
    await click('key_quota.pool_mode_remaining');
    const calls = mocks.apiFetch.mock.calls.length;
    await click('key_quota.window_short');
    expect(mocks.apiFetch.mock.calls.length).toBe(calls);
    expect(text()).toContain('key_quota.pool_weekly_only');
    await click('key_quota.pool_by_key');
    expect(container.querySelector('[data-pool-breakdown]')).toBeNull();
    expect(text()).not.toContain('key_quota.pool_weekly_only');
  });

  it('shows an empty state when no supported credential exists', async () => {
    mocks.fetchUsageIdentities.mockResolvedValue({ identities: [identity('g', 'gemini-cli')] });
    await render();
    expect(mocks.fetchCodexQuotaHistory).not.toHaveBeenCalled();
    expect(text()).toContain('key_quota.pool_empty');
  });
});
