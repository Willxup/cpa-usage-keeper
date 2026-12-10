// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { ApiError } from '@/lib/api';
import { triggerHeaderRefresh } from '@/hooks/useHeaderRefresh';
import type { UsageCredentialHealth, UsageIdentity } from '@/lib/types';

const api = vi.hoisted(() => ({
  fetchUsageIdentitiesPage: vi.fn(),
  fetchUsageIdentity: vi.fn(),
  fetchUsageIdentityModels: vi.fn(),
  resetUsageIdentityStats: vi.fn(),
  updateUsageIdentityAlias: vi.fn(),
  setCredentialPriority: vi.fn(),
  setCredentialDisabled: vi.fn(),
  renewUsageIdentitySubscriptionBilling: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  ...api,
  fetchStatus: async () => ({ timezone: 'UTC' }),
  fetchVersion: async () => ({ version: 'test' }),
  fetchCpaApiKeyOptions: async () => ({ options: [] }),
  fetchUsageQuotaCache: async () => ({ results: [] }),
  fetchUsageQuotaInspectionStatus: async () => ({}),
  fetchQuotaAutoRefreshSettings: async () => ({}),
  fetchUsageQuotaResetCredits: async () => ({}),
}));

import { UsagePage } from '../UsagePage';

function health(success = 10, failure = 0, input = 100, cached = 20, end = '2026-09-11T16:00:00+08:00'): UsageCredentialHealth {
  const endMs = Date.parse(end);
  return {
    window_seconds: 18000, bucket_seconds: 600, window_start: new Date(endMs - 18000_000).toISOString(), window_end: end,
    total_success: success, total_failure: failure, success_rate: success + failure ? success / (success + failure) * 100 : 0,
    input_tokens: input, cache_read_tokens: cached,
    buckets: [{ start_time: new Date(endMs - 600_000).toISOString(), end_time: end, success, failure, rate: success + failure ? success / (success + failure) : 0 }],
  };
}

function identity(authType: 1 | 2, count: number, id = '1'): UsageIdentity {
  return {
    id, auth_type: authType, identity: `fixture-${id}`, name: `Fixture ${id}`, displayName: `Fixture ${id}`, type: 'openai', provider: 'OpenAI',
    total_requests: 100 + count, success_count: 100 + count, total_tokens: 1000 + count * 10,
    period_stats: { total_requests: count, success_count: count, failure_count: 0, total_tokens: count * 10, input_tokens: count * 8, cache_read_tokens: count * 2 },
    credential_health: health(),
  } as UsageIdentity;
}

describe('UsagePage credential detail statistics', () => {
  let container: HTMLDivElement;
  let root: Root;
  let unexpectedRequests: string[];

  beforeEach(async () => {
    unexpectedRequests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      unexpectedRequests.push(String(input));
      throw new Error('Unexpected fetch');
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    await i18n.changeLanguage('en');
    localStorage.clear();
    Object.values(api).forEach((mock) => mock.mockReset());
    api.fetchUsageIdentityModels.mockResolvedValue({ models: [], summary: { total_tokens: 0 } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(unexpectedRequests).toEqual([]);
  });

  const button = (label: string) => {
    const found = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label);
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  };
  const metric = () => document.querySelector('[role="tabpanel"] strong')?.textContent;
  const healthPanel = () => document.querySelector<HTMLElement>('[data-credential-overview-section="activity"] [data-credential-health-variant="compact"]')!;
  const activityMetrics = () => [...document.querySelectorAll('[data-credential-overview-section="activity"] [data-credential-activity-metric] strong')].map(node => node.textContent);
  const expectHealth = (score: string) => {
    expect(healthPanel().querySelector('strong')?.textContent).toBe(score);
  };
  const tick = async () => { await act(async () => vi.advanceTimersByTimeAsync(60_000)); };
  const open = async (label = 'Fixture 1') => {
    const trigger = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-credential-detail-trigger]')).find((node) => node.querySelector('span')?.textContent === label);
    expect(trigger).toBeDefined();
    await act(async () => trigger!.click());
  };

  const render = async (authType: 1 | 2) => {
    window.history.replaceState(null, '', authType === 1 ? '/credentials' : '/ai-provider');
    api.fetchUsageIdentitiesPage.mockResolvedValue({ identities: [identity(authType, 10), identity(authType, 20, '2')], total_count: 12, total_pages: 2 });
    api.fetchUsageIdentity.mockImplementation(async (id: string) => identity(authType, id === '1' ? 10 : 20, id));
    await act(async () => root.render(<UsagePage />));
  };

  it('returns focus to Enabled only after a full edit saves and filters out the edited card', async () => {
    let savedIdentity = {
      ...identity(1, 10), type: 'gemini-cli', provider: 'google', alias: 'Gemini Pro 2',
      displayName: 'Gemini Pro 2', priority: 10, disabled: false,
    };
    api.fetchUsageIdentitiesPage.mockImplementation(async (_signal, options) => {
      const identities = options?.activeOnly && savedIdentity.disabled ? [] : [{ ...savedIdentity }];
      return { identities, total_count: identities.length, total_pages: 1 };
    });
    api.updateUsageIdentityAlias.mockImplementation(async (_id, alias: string) => {
      savedIdentity = { ...savedIdentity, alias, displayName: alias };
      return { ...savedIdentity };
    });
    api.setCredentialPriority.mockImplementation(async (_kind, authIndex: string, priority: number) => {
      savedIdentity = { ...savedIdentity, priority };
      return { auth_index: authIndex, priority };
    });
    api.setCredentialDisabled.mockImplementation(async (_kind, authIndex: string, disabled: boolean) => {
      savedIdentity = { ...savedIdentity, disabled };
      return { auth_index: authIndex, disabled };
    });
    window.history.replaceState(null, '', '/credentials');
    await act(async () => root.render(<UsagePage />));

    const enabledOnly = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => enabledOnly.click());
    expect(enabledOnly.checked).toBe(true);
    const card = container.querySelector<HTMLElement>('[data-credential-card="true"][data-credential-identity="1"]')!;
    const edit = card.querySelector<HTMLButtonElement>('[aria-label="Edit credential"]')!;
    await act(async () => edit.click());
    const editor = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const changeField = async (name: 'alias' | 'priority', value: string) => {
      const label = Array.from(editor.querySelectorAll<HTMLLabelElement>('label')).find((node) => node.textContent === i18n.t(`usage_stats.credentials_edit_${name}`))!;
      const input = document.getElementById(label.htmlFor)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await changeField('alias', 'Gemini Pro 2 renamed');
    await changeField('priority', '20');
    await act(async () => editor.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => button('Save').click());
    await act(async () => vi.advanceTimersByTimeAsync(0));

    expect(api.updateUsageIdentityAlias).toHaveBeenCalledWith('1', 'Gemini Pro 2 renamed');
    expect(api.setCredentialPriority).toHaveBeenCalledWith('credential', 'fixture-1', 20);
    expect(api.setCredentialDisabled).toHaveBeenCalledWith('credential', 'fixture-1', true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('[data-credential-card="true"]')).toBeNull();
    expect(edit.isConnected).toBe(false);
    expect(document.activeElement).toBe(enabledOnly);
    expect(enabledOnly.checked).toBe(true);
  });

  it.each([1, 2] as const)('opens the type %s overview from its title and returns focus to the title', async (authType) => {
    await render(authType);
    const card = container.querySelector<HTMLElement>('[data-credential-card="true"][data-credential-identity="1"]')!;
    expect(api.fetchUsageIdentity).not.toHaveBeenCalled();

    const trigger = card.querySelector<HTMLButtonElement>('[data-credential-detail-entry="title"]')!;
    await act(async () => trigger.click());

    const drawer = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(drawer.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Overview');
    expectHealth('100.0%');
    expect(api.fetchUsageIdentity).toHaveBeenLastCalledWith('1', expect.any(AbortSignal));

    await act(async () => button('Close').click());
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it.each([1, 2] as const)('keeps observing type %s after reset moves it off the list page and retains data on failure', async (authType) => {
    await render(authType);
    expect(api.fetchUsageIdentity).not.toHaveBeenCalled();
    api.fetchUsageIdentity.mockResolvedValue({ ...identity(authType, 10), credential_health: health(9, 1, 200, 50) });
    await open();
    expect(metric()).toBe('10');
    expectHealth('90.0%');
    expect(activityMetrics()).toEqual(['10', '1', '25.00%']);
    const initialBuckets = healthPanel().querySelector('[role="list"]')?.textContent;
    const modelRequestsBeforeReset = api.fetchUsageIdentityModels.mock.calls.length;
    const reset = { ...identity(authType, 0), credential_health: undefined, stats_reset_at: '2026-09-10T10:00:00Z' };
    api.resetUsageIdentityStats.mockResolvedValue(reset);
    api.fetchUsageIdentity.mockResolvedValue(reset);
    api.fetchUsageIdentitiesPage.mockResolvedValue({ identities: [identity(authType, 20, '2')], total_count: 12, total_pages: 2 });
    await act(async () => button('Reset statistics').click());
    await act(async () => button('Reset').click());
    expect(metric()).toBe('0');
    expectHealth('90.0%');
    expect(activityMetrics()).toEqual(['10', '1', '25.00%']);
    expect(api.fetchUsageIdentityModels).toHaveBeenCalledTimes(modelRequestsBeforeReset);
    expect(container.textContent).not.toContain('Fixture 1');
    api.fetchUsageIdentity.mockResolvedValue({ ...identity(authType, 5), credential_health: health(4, 1, 200, 100, '2026-09-11T16:10:00+08:00') });
    await tick();
    expect(metric()).toBe('5');
    expectHealth('80.0%');
    expect(activityMetrics()).toEqual(['5', '1', '50.00%']);
    expect(healthPanel().querySelector('[role="list"]')?.textContent).not.toBe(initialBuckets);
    expect(api.fetchUsageIdentity).toHaveBeenLastCalledWith('1', expect.any(AbortSignal));
    api.fetchUsageIdentity.mockRejectedValue(new Error('offline'));
    api.fetchUsageIdentitiesPage.mockRejectedValue(new Error('offline'));
    await tick();
    expect(metric()).toBe('5');
    expectHealth('80.0%');
    api.fetchUsageIdentity.mockResolvedValue({ ...identity(authType, 7), credential_health: health(5, 2, 400, 300) });
    await act(async () => triggerHeaderRefresh());
    expect(metric()).toBe('7');
    expectHealth('71.4%');
    expect(activityMetrics()).toEqual(['7', '2', '75.00%']);
    // 没有新增用量也要推进健康窗口，过期数据不能一直留在图上。
    api.fetchUsageIdentity.mockResolvedValue({ ...identity(authType, 7), credential_health: health(0, 0, 0, 0, '2026-09-11T22:00:00+08:00') });
    await tick();
    expect(metric()).toBe('7');
    expectHealth('0.0%');
    expect(activityMetrics()).toEqual(['0', '0', '—']);
    await act(async () => button('Close').click());
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('input[type="checkbox"]'));
    const calls = api.fetchUsageIdentity.mock.calls.length;
    await tick();
    expect(api.fetchUsageIdentity).toHaveBeenCalledTimes(calls);
  });

  it('ignores a detail response started before reset', async () => {
    await render(2);
    const pending = Promise.withResolvers<UsageIdentity>();
    api.fetchUsageIdentity.mockReturnValueOnce(pending.promise);
    await open();
    const signal = api.fetchUsageIdentity.mock.lastCall?.[1] as AbortSignal;
    api.resetUsageIdentityStats.mockResolvedValue(identity(2, 0));
    await act(async () => button('Reset statistics').click());
    await act(async () => button('Reset').click());
    expect(metric()).toBe('0');
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve(identity(2, 10)));
    expect(metric()).toBe('0');
  });

  it('reloads the drawer after a renewal conflict even when the row left the page', async () => {
    window.history.replaceState(null, '', '/credentials');
    const billing = (end: string) => ({
      auto_renew: false, interval: 'month', interval_count: 1,
      current_period_start: '2026-11-20T12:00:00+08:00', current_period_end: end,
      remind_at: '2026-12-13T12:00:00+08:00', urgent_at: '2026-12-17T12:00:00+08:00', last_renewed_at: null, last_renewed_by: null,
    }) as UsageIdentity['subscription_billing'];
    const stale = { ...identity(1, 10), subscription_billing: billing('2026-12-20T12:00:00+08:00') };
    const updated = { ...stale, subscription_billing: billing('2027-01-20T12:00:00+08:00') };
    api.fetchUsageIdentitiesPage.mockResolvedValue({ identities: [stale, identity(1, 20, '2')], total_count: 2, total_pages: 1 });
    api.fetchUsageIdentity.mockResolvedValue(stale);
    await act(async () => root.render(<UsagePage />));
    await open();
    const subscription = () => document.querySelector('[data-credential-overview-section="subscription"]')!;
    expect(subscription().textContent).toContain('2026-12-20 12:00');

    // 另一位管理员已改过到期时间，凭证也离开了当前页：续订返回冲突后，抽屉按 ID 重新读取详情。
    api.renewUsageIdentitySubscriptionBilling.mockRejectedValue(new ApiError('subscription billing changed', 409, 'subscription_billing_conflict'));
    api.fetchUsageIdentitiesPage.mockResolvedValue({ identities: [identity(1, 20, '2')], total_count: 1, total_pages: 1 });
    api.fetchUsageIdentity.mockResolvedValue(updated);
    await act(async () => subscription().querySelector<HTMLButtonElement>('[data-subscription-renew]')!.click());
    expect(subscription().textContent).toContain('2027-01-20 12:00');
  });

  it('cancels the previous identity request when opening another credential', async () => {
    await render(2);
    const pending = Promise.withResolvers<UsageIdentity>();
    api.fetchUsageIdentity.mockReturnValueOnce(pending.promise);
    await open();
    const signal = api.fetchUsageIdentity.mock.lastCall?.[1] as AbortSignal;
    await act(async () => button('Close').click());
    await open('Fixture 2');
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve(identity(2, 99)));
    expect(metric()).toBe('20');
  });
});
