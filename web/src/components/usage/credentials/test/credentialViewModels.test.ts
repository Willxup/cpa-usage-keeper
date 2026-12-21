import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UsageCredentialHealth, UsageIdentity, UsageQuotaCheckResponse, UsageQuotaRow, UsageSubscriptionInfo } from '@/lib/types'
import {
  buildAiProviderCredentialRows,
  buildCredentialRows,
  paginateCredentials,
  selectQuotaEligibleAuthIndexes,
  splitCredentialIdentities,
  updateCredentialDetailStats,
} from '../credentialViewModels'

function quotaResponse(authIndex: string, quota: UsageQuotaRow[], rateLimitResetCreditsAvailableCount?: number | null, subscription?: UsageSubscriptionInfo): UsageQuotaCheckResponse {
  return {
    id: authIndex,
    quota,
    subscription,
    rateLimitResetCreditsAvailableCount,
  }
}

function identity(overrides: Partial<UsageIdentity> = {}): UsageIdentity {
  return {
    id: '1',
    name: '',
    auth_type: 1,
    auth_type_name: 'Credential',
    identity: 'auth-1',
    type: 'claude',
    provider: 'claude',
    total_requests: 0,
    success_count: 0,
    failure_count: 0,
    input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
    last_aggregated_usage_event_id: '0',
    is_deleted: false,
    created_at: '2026-05-09T00:00:00Z',
    updated_at: '2026-05-09T00:00:00Z',
    ...overrides,
  }
}

function health(overrides: Partial<UsageCredentialHealth> = {}): UsageCredentialHealth {
  return {
    window_seconds: 18_000,
    bucket_seconds: 600,
    window_start: '2026-05-10T05:30:00Z',
    window_end: '2026-05-10T10:30:00Z',
    total_success: 0,
    total_failure: 0,
    success_rate: 0,
    input_tokens: 0,
    cache_read_tokens: 0,
    buckets: [],
    ...overrides,
  }
}

describe('credentialViewModels', () => {
  afterEach(() => vi.useRealTimers())

  it('updates the open detail priority from a fresh identity even if its row left the current page', () => {
    const original = identity({ auth_type: 2, priority: 4 })
    const selection = { kind: 'ai-provider' as const, row: buildAiProviderCredentialRows([original])[0] }
    const updated = updateCredentialDetailStats(selection, identity({ auth_type: 2, priority: -3 }))
    expect(updated.row.priorityLabel).toBe('P-3')
    expect(updated.row.identity.priority).toBe(-3)
    const cleared = updateCredentialDetailStats(updated, identity({ auth_type: 2, priority: 0 }))
    expect(cleared.row.priorityLabel).toBe('P0')
  })

  it('carries subscription billing and period token totals into the open detail', () => {
    const billing = {
      auto_renew: false, interval: 'month', interval_count: 1,
      current_period_start: '2026-11-23T18:20:00+08:00', current_period_end: '2026-12-23T18:20:00+08:00',
      remind_at: '2026-12-16T18:20:00+08:00', urgent_at: '2026-12-20T18:20:00+08:00',
      last_renewed_at: null, last_renewed_by: null,
    } as const
    const selection = { kind: 'credential' as const, row: buildCredentialRows([identity({ subscription_billing: null })])[0] }
    const renewed = updateCredentialDetailStats(selection, identity({ subscription_billing: billing, period_stats: { total_requests: 3, success_count: 3, failure_count: 0, input_tokens: 900, cache_read_tokens: 300, total_tokens: 1500 } }))
    expect(renewed.row.identity.subscription_billing).toEqual(billing)
    expect(renewed.row).toMatchObject({ inputTokens: 900, cacheReadTokens: 300 })
    // 清除订阅后详情也同步清空，而不是保留旧值。
    expect(updateCredentialDetailStats(renewed, identity({ subscription_billing: null })).row.identity.subscription_billing).toBeNull()
  })

  it('uses Muse only for Meta credential brand fields, preserving user names and raw identities', () => {
    const meta = identity({ type: 'meta', provider: 'Meta', displayName: 'My Meta account', alias: 'My Meta account' })
    const [credential] = buildCredentialRows([meta])
    const [provider] = buildAiProviderCredentialRows([{ ...meta, auth_type: 2 }])

    expect(credential).toMatchObject({ displayName: 'My Meta account', providerLabel: 'Muse', typeLabel: 'Muse', identity: meta })
    expect(provider).toMatchObject({ displayName: 'My Meta account', providerLabel: 'Meta', typeLabel: 'meta' })
    expect(buildCredentialRows([{ ...meta, displayName: 'Meta', alias: 'Meta' }])[0].displayName).toBe('Meta')
    expect(buildCredentialRows([{ ...meta, provider: 'My Meta Team' }])[0].providerLabel).toBe('My Meta Team')
    expect(buildCredentialRows([{ ...meta, type: 'claude', provider: 'meta' }])[0].providerLabel).toBe('meta')
    expect(buildCredentialRows([{ ...meta, type: ' META ', provider: '' }])[0]).toMatchObject({ providerLabel: 'Muse', typeLabel: 'Muse' })
  })

  it('splits usage identities by auth type while keeping deleted rows for traffic display', () => {
    const groups = splitCredentialIdentities([
      identity({ id: '1', auth_type: 1, identity: 'credential' }),
      identity({ id: '2', auth_type: 2, identity: 'api-key' }),
      identity({ id: '3', auth_type: 1, identity: 'deleted-credential', is_deleted: true }),
    ])

    expect(groups.credentials.map((item) => item.identity)).toEqual(['credential', 'deleted-credential'])
    expect(groups.aiProviders.map((item) => item.identity)).toEqual(['api-key'])
  })

  it('builds credential subscription badges from canonical Codex identity subscriptions', () => {
    const rows = buildCredentialRows([
      identity({ identity: 'free-auth', subscription: { provider: 'codex', plan: 'free' } }),
      identity({ identity: 'team-auth', subscription: { provider: 'CODEX', plan: 'TEAM' } }),
      identity({ identity: 'plus-auth', subscription: { provider: 'codex', plan: 'Plus' } }),
      identity({ identity: 'pro-lite-auth', subscription: { provider: 'codex', plan: 'pro-5x' } }),
      identity({ identity: 'pro-auth', subscription: { provider: 'codex', plan: 'pro-20x' } }),
      identity({ identity: 'enterprise-auth', subscription: { provider: 'codex', plan: 'ENTERPRISE' } }),
      identity({ identity: 'unknown-pro-auth', subscription: { provider: 'codex', plan: 'ChatGPT-Pro-Monthly' } }),
    ])

    expect(rows.map((row) => row.subscriptionBadge)).toEqual([
      { kind: 'codex-free', labelKey: 'usage_stats.credentials_subscription_codex_free' },
      { kind: 'codex-team', labelKey: 'usage_stats.credentials_subscription_codex_team' },
      { kind: 'codex-plus', labelKey: 'usage_stats.credentials_subscription_codex_plus' },
      { kind: 'codex-pro10x', labelKey: 'usage_stats.credentials_subscription_codex_pro_10x' },
      { kind: 'codex-pro20x', labelKey: 'usage_stats.credentials_subscription_codex_pro_20x' },
      { kind: 'codex-enterprise', labelKey: 'usage_stats.credentials_subscription_codex_enterprise' },
      undefined,
    ])
  })

  it('builds Claude subscription badges from refreshed quota responses', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['free-auth', quotaResponse('free-auth', [], undefined, { provider: 'claude', plan: 'free' })],
      ['pro-auth', quotaResponse('pro-auth', [], undefined, { provider: 'claude', plan: 'pro' })],
      ['max-auth', quotaResponse('max-auth', [], undefined, { provider: 'claude', plan: 'max' })],
      ['max5x-auth', quotaResponse('max5x-auth', [], undefined, { provider: 'claude', plan: 'max-5x' })],
      ['max20x-auth', quotaResponse('max20x-auth', [], undefined, { provider: 'claude', plan: 'max-20x' })],
      ['team-auth', quotaResponse('team-auth', [], undefined, { provider: 'claude', plan: 'team' })],
    ])

    const rows = buildCredentialRows([
      identity({ identity: 'free-auth', provider: 'claude' }),
      identity({ identity: 'pro-auth', provider: 'claude' }),
      identity({ identity: 'max-auth', provider: 'claude' }),
      identity({ identity: 'max5x-auth', provider: 'claude' }),
      identity({ identity: 'max20x-auth', provider: 'claude' }),
      identity({ identity: 'team-auth', provider: 'claude' }),
    ], quotas)

    expect(rows.map((row) => row.subscriptionBadge)).toEqual([
      { kind: 'claude-free', labelKey: 'usage_stats.credentials_subscription_claude_free' },
      { kind: 'claude-pro', labelKey: 'usage_stats.credentials_subscription_claude_pro' },
      { kind: 'claude-max', labelKey: 'usage_stats.credentials_subscription_claude_max' },
      { kind: 'claude-max5x', labelKey: 'usage_stats.credentials_subscription_claude_max_5x' },
      { kind: 'claude-max20x', labelKey: 'usage_stats.credentials_subscription_claude_max_20x' },
      { kind: 'claude-team', labelKey: 'usage_stats.credentials_subscription_claude_team' },
    ])
  })

  it('builds Antigravity subscription badges from refreshed quota responses', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['free-auth', quotaResponse('free-auth', [], undefined, { provider: 'antigravity', plan: 'free' })],
      ['pro-auth', quotaResponse('pro-auth', [], undefined, { provider: 'antigravity', plan: 'pro' })],
      ['lite-auth', quotaResponse('lite-auth', [], undefined, { provider: 'antigravity', plan: 'ultra-lite' })],
      ['ultra-auth', quotaResponse('ultra-auth', [], undefined, { provider: 'antigravity', plan: 'ultra' })],
      ['unknown-auth', quotaResponse('unknown-auth', [], undefined, { provider: 'antigravity', plan: 'unknown', tierId: 'future-tier', tierName: 'Future' })],
    ])

    const rows = buildCredentialRows([
      identity({ identity: 'free-auth', type: 'antigravity', provider: 'antigravity' }),
      identity({ identity: 'pro-auth', type: 'antigravity', provider: 'antigravity' }),
      identity({ identity: 'lite-auth', type: 'antigravity', provider: 'antigravity' }),
      identity({ identity: 'ultra-auth', type: 'antigravity', provider: 'antigravity' }),
      identity({ identity: 'unknown-auth', type: 'antigravity', provider: 'antigravity' }),
    ], quotas)

    expect(rows.map((row) => row.subscriptionBadge)).toEqual([
      { kind: 'antigravity-free', labelKey: 'usage_stats.credentials_subscription_antigravity_free' },
      { kind: 'antigravity-pro', labelKey: 'usage_stats.credentials_subscription_antigravity_pro' },
      { kind: 'antigravity-ultra-lite', labelKey: 'usage_stats.credentials_subscription_antigravity_ultra_lite' },
      { kind: 'antigravity-ultra', labelKey: 'usage_stats.credentials_subscription_antigravity_ultra' },
      undefined,
    ])
  })

  it('displays only Meta windows with known percentages, without invented usage or projections', () => {
    const meta = identity({ identity: 'meta-auth', type: 'meta', provider: 'meta' })
    const quota = quotaResponse('meta-auth', [
      { key: 'meta.window', label: '2h', scope: 'meta_window', usedPercent: 25, window: { seconds: 7200 } },
      { key: 'meta.weekly', label: 'Weekly', scope: 'meta_window', usedPercent: 0 },
    ], undefined, { provider: 'meta', plan: 'High Usage' })
    const [row] = buildCredentialRows([meta], new Map([['meta-auth', quota]]))
    expect(row.subscriptionBadge).toEqual({ kind: 'codex-plus', labelKey: 'usage_stats.credentials_subscription_meta_high' })
    expect(row.displayQuotas.map(({ label, barPercent, windowUsage, windowUsageEstimate }) => ({ label, barPercent, windowUsage, windowUsageEstimate }))).toEqual([
      { label: '2h', barPercent: 75, windowUsage: undefined, windowUsageEstimate: undefined },
      { label: 'Weekly', barPercent: 100, windowUsage: undefined, windowUsageEstimate: undefined },
    ])
    expect(buildCredentialRows([meta], new Map([['meta-auth', quotaResponse('meta-auth', [
      { key: 'meta.window', label: 'Current', scope: 'meta_window' },
    ])]]))[0].displayQuotas).toEqual([])
  })

  it('prefers refreshed quota subscription over usage identity subscription', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window' },
      ], undefined, { provider: 'codex', plan: 'pro-20x' })],
    ])

    const rows = buildCredentialRows([
      identity({ identity: 'auth-1', subscription: { provider: 'codex', plan: 'plus' } }),
    ], quotas)

    expect(rows[0].subscriptionBadge).toEqual({
      kind: 'codex-pro20x',
      labelKey: 'usage_stats.credentials_subscription_codex_pro_20x',
    })
  })

  it('falls back to identity subscription when quota has none', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window' },
      ])],
    ])

    const rows = buildCredentialRows([
      identity({ identity: 'auth-1', subscription: { provider: 'codex', plan: 'enterprise' } }),
    ], quotas)

    expect(rows[0].subscriptionBadge).toEqual({
      kind: 'codex-enterprise',
      labelKey: 'usage_stats.credentials_subscription_codex_enterprise',
    })
  })

  it('builds active-until remaining days badge with zero as the minimum', () => {
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'))
    const rows = buildCredentialRows([
      identity({ identity: 'future-auth', active_until: '2026-06-04T09:59:59Z' }),
      identity({ identity: 'expired-auth', active_until: '2026-05-09T10:00:00Z' }),
    ])

    expect(rows.map((row) => row.remainingDaysLabel)).toEqual(['25d', '0d'])
  })

  it('formats active-until timestamps without converting their project timezone offset', () => {
    const rows = buildCredentialRows([
      identity({ identity: 'offset-auth', active_until: '2026-08-01T00:00:00+08:00' }),
      identity({ identity: 'utc-auth', active_until: '2026-07-31T16:00:00Z' }),
      identity({ identity: 'invalid-auth', active_until: 'not-a-time' }),
    ])

    expect(rows.map((row) => row.expiresAtLabel)).toEqual([
      '2026-08-01 00:00:00 UTC+08:00',
      '2026-07-31 16:00:00 UTC',
      undefined,
    ])
  })

  it('drops stale plugin quota, keeps the saved plan and excludes unsupported requests', () => {
    const zcode = identity({ type: 'zcode', plugin_quota_supported: false, subscription: { provider: 'zcode', plan: 'GLM Coding Lite', tierName: 'Coding Plan' } })
    const cache = new Map([['auth-1', quotaResponse('auth-1', [{ key: 'five_hour', remainingFraction: 0.5 }], null, { provider: 'zcode', plan: 'Coding Pro', tierName: 'Coding Plan' })]])
    const [row] = buildCredentialRows([zcode], cache)
    expect(selectQuotaEligibleAuthIndexes([zcode])).toEqual([])
    expect(row.displayQuotas).toEqual([])
    expect(row.subscriptionBadge?.fallbackLabel).toBe('Lite')
    const [enabled] = buildCredentialRows([{ ...zcode, plugin_quota_supported: true }], cache)
    expect(enabled.subscriptionBadge?.fallbackLabel).toBe('Pro')
    expect(enabled.displayQuotas[0].barPercent).toBe(50)
  })

  it('selects only active current-page credentials for quota requests', () => {
    const rows = [
      identity({ id: '1', auth_type: 1, identity: 'active-credential' }),
      identity({ id: '2', auth_type: 1, identity: 'deleted-credential', is_deleted: true }),
      identity({ id: '3', auth_type: 2, identity: 'api-key' }),
    ]

    expect(selectQuotaEligibleAuthIndexes(rows)).toEqual(['active-credential'])
  })

  it('paginates credentials with a fixed page size of ten', () => {
    const identities = Array.from({ length: 25 }, (_, index) => identity({ id: String(index + 1), identity: `auth-${index + 1}` }))

    const firstPage = paginateCredentials(identities, 1)
    const thirdPage = paginateCredentials(identities, 3)

    expect(firstPage.items).toHaveLength(10)
    expect(firstPage.total).toBe(25)
    expect(firstPage.totalPages).toBe(3)
    expect(thirdPage.items.map((item) => item.identity)).toEqual(['auth-21', 'auth-22', 'auth-23', 'auth-24', 'auth-25'])
  })

  it('builds credential rows with displayable quota bars and ignores quota without progress', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: '5h', remainingFraction: 0.72, remaining: 72, resetAt: '2026-05-09T12:00:00Z', window_usage_tokens: 1_500_000, window_usage_cost: 12.34 },
        { key: 'rate_limit.secondary_window', label: 'Weekly', used: 40, limit: 100 },
        { key: 'rate_limit.gpt_codex_spark_5h', label: 'GPT-5.3-Codex-Spark 5h', usedPercent: 83 },
        { key: 'code_assist.current_tier.GOOGLE_ONE_AI', label: 'Code Assist Credit', remaining: 10 },
      ])],
    ])

    const rows = buildCredentialRows([identity({ identity: 'auth-1', displayName: 'Claude Auth', total_requests: 10, success_count: 9, input_tokens: 1000, cache_read_tokens: 250, total_tokens: 1500 })], quotas)

    expect(rows[0].displayName).toBe('Claude Auth')
    expect(rows[0].typeLabel).toBe('claude')
    expect(rows[0].totalRequests).toBe(10)
    expect(rows[0].successCount).toBe(9)
    expect(rows[0].failureCount).toBe(0)
    expect(rows[0].totalTokens).toBe(1500)
    expect(rows[0].cacheReadRate).toBe(25)
    expect(rows[0].displayQuotas.map((quota) => quota.label)).toEqual(['5h', 'Weekly', 'GPT-5.3-Codex-Spark 5h'])
    expect(rows[0].displayQuotas[0]).toMatchObject({
      percent: 72,
      percentKind: 'remaining',
      barPercent: 72,
      status: 'ok',
      windowUsage: { tokens: '1.50M', cost: '$12.34' },
    })
    expect(rows[0].displayQuotas[1]).toMatchObject({
      percent: 40,
      percentKind: 'used',
      barPercent: 60,
    })
    expect(rows[0].displayQuotas[2]).toMatchObject({
      percent: 83,
      percentKind: 'used',
      barPercent: 17,
      status: 'danger',
    })
  })

  it('preserves Antigravity quota group metadata for provider-specific rendering', () => {
    const groupedQuota: UsageQuotaRow = {
      key: 'bucket.antigravity-gemini-models.gemini-5h',
      label: '5h',
      scope: 'quota_group',
      metric: '5h',
      groupKey: 'antigravity-gemini-models',
      groupLabel: 'Gemini Models',
      groupDescription: 'Models within this group: Gemini Flash, Gemini Pro',
      remainingFraction: 0.72,
      window: { seconds: 18_000 },
      resetAt: '2026-05-09T12:00:00Z',
      window_usage_tokens: 1_000_000,
      window_usage_cost: 2.8,
    }
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['antigravity-auth', quotaResponse('antigravity-auth', [groupedQuota])],
    ])

    const rows = buildCredentialRows([
      identity({ identity: 'antigravity-auth', type: 'antigravity', provider: 'antigravity' }),
    ], quotas)

    expect(rows[0].displayQuotas[0]).toMatchObject({
      label: '5h',
      scope: 'quota_group',
      groupKey: 'antigravity-gemini-models',
      groupLabel: 'Gemini Models',
      groupDescription: 'Models within this group: Gemini Flash, Gemini Pro',
      windowUsage: { tokens: '1.00M', cost: '$2.80' },
      windowUsageEstimate: { tokens: '3.57M', cost: '$10.00' },
    })
  })

  it('uses backend displayName instead of raw usage identity name for credential titles', () => {
    const rows = buildCredentialRows([
      identity({ identity: 'auth-1', name: 'Raw Upstream Name', displayName: 'Helper Display Name' }),
      identity({ identity: 'auth-2', name: 'Raw Only Name' }),
    ])

    expect(rows[0].displayName).toBe('Helper Display Name')
    expect(rows[1].displayName).toBe('auth-2')
  })

  it('formats zero quota window cost with two decimals', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: '5h', remainingFraction: 0.72, window_usage_tokens: 0, window_usage_cost: 0 },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas[0].windowUsage).toEqual({ tokens: '0', cost: '$0.00' })
  })

  it('formats provider quota window usage with fixed compact units and US dollar decimals', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: '5h', usedPercent: 3, window_usage_tokens: 11_368_055, window_usage_cost: 14.83442025 },
        { key: 'additional_rate_limits.GPT-5.3-Codex-Spark.primary_window', label: 'GPT-5.3-Codex-Spark 5h', usedPercent: 0, window_usage_tokens: 393_311, window_usage_cost: 0.458464 },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.windowUsage)).toEqual([
      { tokens: '11.37M', cost: '$14.83' },
      { tokens: '393.31K', cost: '$0.46' },
    ])
  })

  it('formats xai billing quota cents as dollar spend without token window usage', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['xai-auth', quotaResponse('xai-auth', [
        { key: 'billing.monthly', label: 'Monthly Spend', scope: 'billing', metric: 'usd_cents', used: 167, limit: 20000, remaining: 19833, usedPercent: 0.835, window: { seconds: 2592000 }, resetAt: '2026-07-01T00:00:00+00:00' },
      ])],
    ])

    const rows = buildCredentialRows([identity({ identity: 'xai-auth', type: 'xai', provider: 'xAI' })], quotas)

    expect(rows[0].displayQuotas[0]).toMatchObject({
      label: 'Monthly Spend',
      percent: 0.835,
      percentKind: 'used',
      barPercent: 99.165,
      billingUsage: {
        used: '$1.67',
        limit: '$200.00',
        remaining: '$198.33',
      },
      windowUsage: undefined,
      windowUsageEstimate: undefined,
    })
  })

  it('keeps xai billing order with product usage nested in weekly', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['xai-auth', quotaResponse('xai-auth', [
        { key: 'billing.weekly', label: 'Weekly', scope: 'billing', metric: 'weekly', usageBreakdown: [{ product: 'Grok 4', usedPercent: 80 }], usedPercent: 25, window: { seconds: 604800 }, resetAt: '2026-07-13T00:00:00Z' },
        { key: 'billing.monthly', label: 'Monthly Spend', scope: 'billing', metric: 'usd_cents', used: 500, limit: 1000, remaining: 500, usedPercent: 50, window: { seconds: 2592000 }, resetAt: '2026-08-01T00:00:00Z' },
        { key: 'billing.on_demand', label: 'Pay-as-you-go', scope: 'billing', metric: 'usd_cents', used: 100, limit: 500, remaining: 400, usedPercent: 20, window: { seconds: 2592000 }, resetAt: '2026-08-01T00:00:00Z' },
      ])],
    ])

    const rows = buildCredentialRows([identity({ identity: 'xai-auth', type: 'xai', provider: 'xAI' })], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.label)).toEqual([
      'Weekly',
      'Monthly Spend',
      'Pay-as-you-go',
    ])
    expect(rows[0].displayQuotas[0].usageBreakdown).toEqual([{ product: 'Grok 4', usedPercent: 80 }])
    expect(rows[0].displayQuotas.map((quota) => quota.billingUsage)).toEqual([
      undefined,
      { used: '$5.00', limit: '$10.00', remaining: '$5.00' },
      { used: '$1.00', limit: '$5.00', remaining: '$4.00' },
    ])
  })

  it('estimates quota window usage only from positive current usage and a partial used percent', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: '5h', usedPercent: 25, window_usage_tokens: 1_000_000, window_usage_cost: 2.5 },
        { key: 'rate_limit.secondary_window', label: 'Weekly', remainingFraction: 0.75, window_usage_tokens: 500_000, window_usage_cost: 1 },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.windowUsageEstimate)).toEqual([
      { tokens: '4.00M', cost: '$10.00' },
      { tokens: '2.00M', cost: '$4.00' },
    ])
  })

  it('keeps current quota window usage when the used percent or current cost cannot be estimated', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.zero_window', label: 'Zero', usedPercent: 0, window_usage_tokens: 393_311, window_usage_cost: 0.458464 },
        { key: 'rate_limit.full_window', label: 'Full', usedPercent: 100, window_usage_tokens: 1_000, window_usage_cost: 1 },
        { key: 'rate_limit.free_window', label: 'Free', usedPercent: 50, window_usage_tokens: 1_000, window_usage_cost: 0 },
        { key: 'rate_limit.empty_window', label: 'Empty', usedPercent: 50, window_usage_tokens: 0, window_usage_cost: 1 },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.windowUsage)).toEqual([
      { tokens: '393.31K', cost: '$0.46' },
      { tokens: '1.00K', cost: '$1.00' },
      { tokens: '1.00K', cost: '$0.00' },
      { tokens: '0', cost: '$1.00' },
    ])
    expect(rows[0].displayQuotas.map((quota) => quota.windowUsageEstimate)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })

  it('formats quota cost with US grouping and two dollar decimals', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', usedPercent: 3, window_usage_tokens: 11_368_055, window_usage_cost: 1234.567 },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)
    expect(rows[0].displayQuotas[0].windowUsage?.cost).toBe('$1,234.57')
  })

  it('uses normalized input token semantics for credential cache rate', () => {
    const rows = buildCredentialRows([
      identity({ identity: 'auth-claude', type: 'claude', input_tokens: 1000, cache_read_tokens: 600 }),
    ])

    expect(rows[0].cacheReadRate).toBe(60)
  })

  it('classifies quota bar colors at 50 and 20 percent remaining thresholds', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['green-auth', quotaResponse('green-auth', [{ key: 'rate_limit.primary_window', label: '5h', remainingFraction: 0.5 }])],
      ['yellow-auth', quotaResponse('yellow-auth', [{ key: 'rate_limit.primary_window', label: '5h', remainingFraction: 0.49 }])],
      ['red-auth', quotaResponse('red-auth', [{ key: 'rate_limit.primary_window', label: '5h', remainingFraction: 0.19 }])],
    ])

    const rows = buildCredentialRows([
      identity({ identity: 'green-auth' }),
      identity({ identity: 'yellow-auth' }),
      identity({ identity: 'red-auth' }),
    ], quotas)

    expect(rows.map((row) => row.displayQuotas[0]?.status)).toEqual(['ok', 'warning', 'danger'])
  })

  it('uses quota window duration instead of raw key when classifying Codex windows', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: '5h', usedPercent: 10, window: { seconds: 604800 } },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas[0]?.label).toBe('Weekly')
    expect(rows[0].displayQuotas[0]?.barPercent).toBe(90)
  })

  it('uses monthly quota labels for monthly Codex windows', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: '5h', usedPercent: 20, window: { seconds: 2628000 } },
        { key: 'code_review_rate_limit.primary_window', label: 'Code Review Weekly', usedPercent: 40, window: { seconds: 2592000 } },
        { key: 'additional_rate_limits.GPT-5.3-Codex-Spark.primary_window', label: 'GPT-5.3-Codex-Spark 5h', usedPercent: 60, window: { seconds: 2628000 } },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.label)).toEqual(['Monthly', 'Code Review Monthly', 'GPT-5.3-Codex-Spark Monthly'])
    expect(rows[0].displayQuotas.map((quota) => quota.barPercent)).toEqual([80, 60, 40])
  })

  it('displays international Kimi short and monthly quotas without changing its identity type', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['kimi-ai-auth', quotaResponse('kimi-ai-auth', [
        { key: 'limits.0', label: '5h', used: 25, limit: 100, remaining: 75, usedPercent: 25, window: { seconds: 18000 } },
        { key: 'usages.limit_month_total', label: 'Monthly', used: 7.95, limit: 100, remaining: 92.05, usedPercent: 7.95, resetAt: '2026-11-05T00:00:00Z' },
      ])],
    ])

    const rows = buildCredentialRows([identity({ identity: 'kimi-ai-auth', provider: 'kimi-ai', type: 'kimi-ai' })], quotas)

    expect(rows[0].identity.type).toBe('kimi-ai')
    expect(rows[0].displayQuotas.map((quota) => quota.label)).toEqual(['5h', 'Monthly'])
    expect(rows[0].displayQuotas.map((quota) => quota.barPercent)).toEqual([75, 92.05])
  })

  it('keeps unknown Codex windows displayable without showing a generic Window quota', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: 'Window', usedPercent: 10, window: { seconds: 3600 } },
        { key: 'additional_rate_limits.GPT-5.3-Codex-Spark.primary_window', label: 'GPT-5.3-Codex-Spark 5h', usedPercent: 83, window: { seconds: 3600 } },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.label)).toEqual(['Primary', 'GPT-5.3-Codex-Spark Primary'])
    expect(rows[0].displayQuotas.map((quota) => quota.barPercent)).toEqual([90, 17])
  })

  it('maps legacy generic Window quota labels by Codex window role even without seconds', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [
        { key: 'rate_limit.primary_window', label: 'Window', usedPercent: 10 },
        { key: 'code_review_rate_limit.secondary_window', label: 'Code Review Window', usedPercent: 30 },
      ])],
    ])

    const rows = buildCredentialRows([identity()], quotas)

    expect(rows[0].displayQuotas.map((quota) => quota.label)).toEqual(['Primary', 'Code Review Secondary'])
    expect(rows[0].displayQuotas.map((quota) => quota.barPercent)).toEqual([90, 70])
  })

  it('derives credential quota rows and reset credits from full quota responses', () => {
    const quotas = new Map<string, UsageQuotaCheckResponse>([
      ['auth-1', quotaResponse('auth-1', [{ key: 'rate_limit.primary_window', label: '5h', usedPercent: 20 }], 2)],
      ['auth-2', quotaResponse('auth-2', [{ key: 'rate_limit.primary_window', label: '5h', usedPercent: 20 }], 0)],
    ])

    const rows = buildCredentialRows([
      identity(),
      identity({ identity: 'auth-2' }),
    ], quotas)

    expect(rows.map((row) => row.quotaResetCreditsAvailableCount)).toEqual([2, 0])
    expect(rows[0].quota).toEqual(quotas.get('auth-1')?.quota)
  })

  it('builds compact priority labels for credentials and AI providers', () => {
    const credentialRows = buildCredentialRows([
      identity({ identity: 'priority-auth', priority: 5 }),
      identity({ identity: 'zero-priority-auth', priority: 0 }),
      identity({ identity: 'default-auth' }),
    ])
    const aiProviderRows = buildAiProviderCredentialRows([
      identity({ auth_type: 2, identity: 'priority-provider', priority: 7 }),
    ])

    expect(credentialRows.map((row) => row.priorityLabel)).toEqual(['P5', 'P0', undefined])
    expect(aiProviderRows[0].priorityLabel).toBe('P7')
  })

  it('keeps credential health snapshots on Credentials and AI Provider rows', () => {
    const credentialHealth = health({ total_success: 2, total_failure: 1, success_rate: 66.6667 })

    const credentialRows = buildCredentialRows([
      identity({ identity: 'auth-1', credential_health: credentialHealth }),
    ])
    const aiProviderRows = buildAiProviderCredentialRows([
      identity({ auth_type: 2, identity: 'provider-1', credential_health: credentialHealth }),
    ])

    expect(credentialRows[0].credentialHealth).toBe(credentialHealth)
    expect(aiProviderRows[0].credentialHealth).toBe(credentialHealth)
  })

  it('derives the AI Provider 5h cache rate from the health window totals', () => {
    const rows = buildAiProviderCredentialRows([
      identity({
        auth_type: 2,
        identity: 'provider-window',
        // 终身累计与 5h 窗口刻意背离，确认两个字段各自独立取数。
        input_tokens: 1_000,
        cache_read_tokens: 100,
        credential_health: health({ total_success: 8, success_rate: 100, input_tokens: 400, cache_read_tokens: 250 }),
      }),
    ])

    expect(rows[0].cacheReadRate).toBe(10)
    expect(rows[0].windowCacheReadRate).toBe(62.5)
  })

  it('derives the Credential 5h cache rate from the health window totals', () => {
    const rows = buildCredentialRows([
      identity({
        auth_type: 1,
        identity: 'auth-window',
        credential_health: health({ total_success: 8, success_rate: 100, input_tokens: 800, cache_read_tokens: 300 }),
      }),
    ])

    expect(rows[0].windowCacheReadRate).toBe(37.5)
  })

  it('reports a null AI Provider 5h cache rate when the window has no input tokens', () => {
    const quietHealth = health()

    const withQuietWindow = buildAiProviderCredentialRows([
      identity({ auth_type: 2, identity: 'quiet-provider', input_tokens: 1_000, cache_read_tokens: 500, credential_health: quietHealth }),
    ])
    const withoutHealth = buildAiProviderCredentialRows([
      identity({ auth_type: 2, identity: 'no-health-provider', input_tokens: 1_000, cache_read_tokens: 500 }),
    ])

    // 窗口内无流量时只有窗口值为 null，终身累计仍照常展示。
    expect(withQuietWindow[0].windowCacheReadRate).toBeNull()
    expect(withQuietWindow[0].cacheReadRate).toBe(50)
    expect(withoutHealth[0].windowCacheReadRate).toBeNull()
    expect(withoutHealth[0].cacheReadRate).toBe(50)
  })

  it('builds AI provider rows without quota data', () => {
    const rows = buildAiProviderCredentialRows([
      identity({ auth_type: 2, identity: 'sk-a***1234', displayName: 'Claude API', total_requests: 4, success_count: 3, failure_count: 1 }),
    ])

    expect(rows[0].displayName).toBe('Claude API')
    expect(rows[0].maskedIdentity).toBe('sk-a***1234')
    expect(rows[0].totalRequests).toBe(4)
    expect(rows[0].successCount).toBe(3)
    expect(rows[0].failureCount).toBe(1)
    expect(rows[0].successRate).toBe(75)
    expect(rows[0].totalTokens).toBe(0)
    expect(rows[0].cacheReadRate).toBeNull()
    expect(rows[0].windowCacheReadRate).toBeNull()
    expect('displayQuotas' in rows[0]).toBe(false)
  })
})
