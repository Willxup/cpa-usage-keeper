import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CredentialsSection } from '../CredentialsSection'
import { CredentialQuotaPanel } from '../quota/CredentialQuotaPanel'
import { formatQuotaErrorDisplay, formatQuotaResetDuration, formatQuotaResetLabel, formatQuotaWindowUsageAriaLabel } from '../quota/quotaPresentation'
import { QuotaInspectionModal } from '../inspection/QuotaInspectionModal'
import { INSPECTION_RESULT_PAGE_SIZE_OPTIONS, buildInspectionResultsPage, buildInvalidInspectionAccountFileNames, formatInspectionCompletedAt, formatInspectionProgressPercent, inspectionIndicatorTone, invertInvalidInspectionAccountFileNames, isInspectionStartDisabled, isQuotaInspectionCloseDisabled, isSelectableInspectionStatusFilter, nextInspectionResultStatusFilter, selectAllInvalidInspectionAccountFileNames } from '../inspection/quotaInspectionModel'
import { QuotaAutoRefreshSettingsForm, buildQuotaAutoRefreshSettings, isAutoRefreshSettingsControlDisabled, isAutoRefreshSettingsSaveDisabled, resolveQuotaAutoRefreshSettingsLoadFailure } from '../inspection/QuotaAutoRefreshSettingsModal'
import { createCredentialSectionProps } from './credentialSectionFixtures'
import type { CredentialRow, DisplayQuota } from '../credentialViewModels'
import type { UsageQuotaInspectionResult, UsageQuotaInspectionResultStatus } from '@/lib/types'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) => `${key}:${params?.tokens ?? ''}:${params?.cost ?? ''}`,
  }),
}))

type RowFixture = Omit<Partial<CredentialRow>, 'identity'> & { identity?: Partial<CredentialRow['identity']> }
const createRow = (overrides: RowFixture = {}): CredentialRow => ({
  identity: { id: '1', identity: 'auth-1', is_deleted: false },
  displayName: 'Codex Account', maskedIdentity: 'auth-1',
  providerLabel: 'Codex', typeLabel: 'codex', authTypeLabel: 'oauth',
  totalRequests: 0, successCount: 0, failureCount: 0, successRate: null,
  totalTokens: 0, cacheReadRate: null, windowCacheReadRate: null,
  quota: [], quotaLoading: false, displayQuotas: [],
  ...overrides,
} as CredentialRow)

const renderSettings = (props: Partial<Parameters<typeof QuotaAutoRefreshSettingsForm>[0]> = {}) => renderToStaticMarkup(
  createElement(QuotaAutoRefreshSettingsForm, {
    open: true, enabled: true, unit: 'hour', value: '6',
    loading: false, saving: false, loaded: true, error: '',
    onClose: () => undefined, onEnabledChange: () => undefined,
    onUnitChange: () => undefined, onValueChange: () => undefined,
    onSave: async () => undefined,
    ...props,
  }),
)

describe('CredentialsSection quota reset formatting', () => {
  it.each([undefined, 'Local'])('does not guess a browser timezone for %s', (timeZone) => {
    expect(formatQuotaResetLabel('2026-05-12T03:15:00-07:00', timeZone)).toBe('')
  })

  it.each([
    ['2026-05-12T03:15:00-07:00', '05-12 18:15', '2d0h15m'],
    ['2026-05-10T07:15:00-07:00', '05-10 22:15', '4h15m'],
  ])('formats reset %s in the Keeper timezone', (resetAt, label, duration) => {
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'))
    try {
      expect(formatQuotaResetLabel(resetAt, 'Asia/Shanghai')).toBe(label)
      expect(formatQuotaResetDuration(resetAt)).toBe(duration)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('CredentialsSection account details and metrics', () => {
  it.each([
    ['kimi', 'china', 'usage_stats.credentials_kimi_site_china'],
    ['kimi-ai', 'international', 'usage_stats.credentials_kimi_site_international'],
    ['kimi.ai', 'international', 'usage_stats.credentials_kimi_site_international'],
    ['kimi.com', 'china', 'usage_stats.credentials_kimi_site_china'],
  ])('shows the %s site beside expiry and priority below the credential name', (type, site, labelKey) => {
    const row = createRow({
      identity: { id: '1', identity: 'auth-1', type, is_deleted: false, priority: 1 },
      displayName: 'Kimi Account',
      remainingDaysLabel: '28d',
      priorityLabel: 'P1',
    })
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(html).toContain(`data-kimi-site="${site}"`)
    expect(html).toContain(labelKey)
    expect(html.indexOf('Kimi Account')).toBeLessThan(html.indexOf(`data-kimi-site="${site}"`))
    expect(html).toContain('28d')
    expect(html).toContain('P1')
  })

  it('uses the Credential type for the site and does not infer it from provider or base URL', () => {
    const rows = [
      createRow({ identity: { id: '1', identity: 'domestic', type: 'kimi', provider: 'kimi-ai', base_url: 'https://api.kimi.ai/coding', is_deleted: false } }),
      createRow({ identity: { id: '2', identity: 'generic', type: 'generic', provider: 'kimi-ai', is_deleted: false } }),
      createRow({ identity: { id: '3', identity: 'claude', type: 'claude', provider: 'claude', is_deleted: false } }),
    ]
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows, total: 3 })))

    expect(html.match(/data-kimi-site=/g)).toHaveLength(1)
    expect(html).toContain('data-kimi-site="china"')
    expect(html).not.toContain('data-kimi-site="international"')
  })

  it('shows health and quota together despite the legacy health-only preference', () => {
    const storage = new Map<string, string>([['cpa.credentials.displayMode', 'health']])
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    })
    try {
      const row = createRow({
        identity: { id: '1', identity: 'auth-1', is_deleted: false, last_used_at: '2026-05-10T10:00:00Z', stats_updated_at: '2026-05-10T10:02:00Z' },
        displayName: 'Credential',
        totalRequests: 2,
        successCount: 2,
        successRate: 100,
        totalTokens: 800,
        cacheReadRate: 12.5,
        windowCacheReadRate: 37.5,
        credentialHealth: {
          window_seconds: 18_000,
          bucket_seconds: 600,
          window_start: '2026-05-10T05:30:00Z',
          window_end: '2026-05-10T10:30:00Z',
          total_success: 2,
          total_failure: 0,
          success_rate: 100,
          input_tokens: 800,
          cache_read_tokens: 300,
          buckets: [],
        },
        displayQuotas: [{
          key: 'rate_limit.primary_window', label: '5h', percent: 25, barPercent: 75,
          percentKind: 'used', status: 'ok', windowUsage: { tokens: '1.00M', cost: '$2.50' },
        }],
      })

      const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

      expect(html).toContain('1.00M')
      expect(html).toContain('$2.50')
      expect(html).toContain('usage_stats.credentials_health_cache_short')
      expect(html).toContain('37.50%')
      expect(html).toContain('usage_stats.credentials_last_used')
      expect(html).toContain('usage_stats.credentials_quota_usage_mode_aria')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([false, true])('shows the Muse brand for a Meta credential with disabled=%s', (disabled) => {
    const row = createRow({
      identity: { id: 'meta-1', identity: 'meta-auth', type: 'meta', provider: 'meta', is_deleted: false, disabled },
      displayName: 'My Meta account',
    })
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(html).toContain('data-provider-brand-icon="muse"')
    expect(html).not.toContain('data-provider-brand-icon="meta"')
    expect(html).toContain('My Meta account')
    expect(html).toContain(`data-credential-status-disabled="${disabled}"`)
  })

  it('renders credential metrics and status controls', () => {
    const row = createRow({
      identity: { id: '1', identity: 'auth-1', type: 'codex', is_deleted: false },
      displayName: 'Very Long Credential Name For Wrapping',
      priorityLabel: 'P1',
      totalRequests: 1234,
      successCount: 1200,
      failureCount: 34,
      successRate: 97.24,
      totalTokens: 456789,
      cacheReadRate: 41.5,
    })

    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(html).toContain('data-credential-card="true"')
    expect(html).toContain('data-credential-health-variant="compact"')
    expect(html).toContain('usage_stats.credentials_quota_usage_mode_aria')
    expect(html).toContain('1.23K')
    expect(html).toContain('97.24%')
    expect(html).toContain('data-provider-brand-icon="codex"')
    // 凭证与 AI 供应商共用同一个开关组件，语义必须一致。
    expect(html).toContain('data-credential-status-toggle="true"')
    expect(html).toMatch(/aria-label="[^"]+Credential[^"]*"/)
  })
})

describe('CredentialsSection subscription billing', () => {
  const DAY = 24 * 60 * 60 * 1000
  const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()
  // 剩 2 天的月周期：已进入紧急期，续订按钮应露出。
  const billedRow = () => createRow({
    displayName: 'Billed Account',
    identity: {
      id: '1', identity: 'auth-1', is_deleted: false, auth_type: 1, type: 'codex', siwc_bind_supported: true, siwc_bound: true, use_siwc: true, siwc_status: 'valid',
      subscription_billing: {
        auto_renew: false, interval: 'month', interval_count: 1,
        current_period_start: iso(-28 * DAY), current_period_end: iso(2 * DAY),
        remind_at: iso(-5 * DAY), urgent_at: iso(-DAY),
        last_renewed_at: null, last_renewed_by: null,
      },
    },
  })

  it.each(['cards', 'list'] as const)('shows the subscription timer beside SIWC in %s view', (viewMode) => {
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({
      rows: [billedRow()], total: 1, viewMode, onRenewSubscription: async () => null,
    })))

    expect(html).toContain('data-subscription-tone="urgent"')
    expect(html).toContain('data-subscription-renew=""')
    expect(html.indexOf('data-siwc-state')).toBeLessThan(html.indexOf('data-subscription-tone'))
  })

  it.each(['cards', 'list'] as const)('keeps the page-level undo offer in %s view', (viewMode) => {
    const row = billedRow()
    const renewal = { expectedPeriodEnd: row.identity.subscription_billing!.current_period_end, previous: { current_period_end: iso(-DAY), anchor_day: 23, last_renewed_at: null, last_renewed_by: null } }
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({
      rows: [row], total: 1, viewMode, subscriptionRenewals: { [row.identity.id]: renewal }, onRenewSubscription: async () => null, onUndoSubscriptionRenewal: async () => undefined,
    })))

    // 卡片与列表读取同一份页面层撤销状态，切换视图不会丢失撤销入口。
    expect(html).toContain('data-subscription-undo=""')
    expect(html).not.toContain('data-subscription-renew=""')
  })

  it('omits the timer for credentials without subscription billing', () => {
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [createRow()], total: 1 })))

    expect(html).not.toContain('data-subscription-tone')
  })
})

describe('CredentialsSection sort options', () => {
  it('offers subscription expiry sorting for credentials', () => {
    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [createRow()], total: 1, sort: 'subscription_period_end' })))

    expect(html).toContain('usage_stats.credentials_sort_subscription_period_end')
  })
})

describe('CredentialsSection quota reset action', () => {
  const baseRow = createRow({ totalRequests: 12, successCount: 12, successRate: 100, totalTokens: 1200, cacheReadRate: 0 })
  const resetButton = (html: string) => html.match(/<button\b[^>]*aria-label="usage_stats.credentials_quota_reset_button[^>]*>/)![0]

  it('renders the quota reset action when reset credits are available', () => {
    const row = {
      ...baseRow,
      quotaResetCreditsAvailableCount: 2,
    }

    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(resetButton(html)).toContain('aria-haspopup="dialog"')
    expect(html).toContain('usage_stats.credentials_quota_reset_button')
  })

  it('renders quota reset tooltip copy with an emphasized reset credit count', () => {
    const row = {
      ...baseRow,
      quotaResetCreditsAvailableCount: 3,
    }

    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(html).toContain('role="tooltip"')
    expect(html).toContain('>3</span>')
    expect(html).toContain('usage_stats.credentials_quota_reset_tooltip_suffix')
  })

  it('hides the quota reset action when no reset credits are available', () => {
    const row = {
      ...baseRow,
      quotaResetCreditsAvailableCount: 0,
    }

    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(html).not.toContain('usage_stats.credentials_quota_reset_button')
  })

  it('shows reset loading state without replacing the refresh action', () => {
    const row = {
      ...baseRow,
      quotaResetCreditsAvailableCount: 2,
      quotaResetting: true,
    }

    const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

    expect(resetButton(html)).toContain('aria-haspopup="dialog"')
    expect(resetButton(html)).toContain('aria-busy="true"')
    expect(resetButton(html)).toContain('disabled=""')
    expect(html).toContain('aria-label="usage_stats.credentials_refresh_single::"')
  })

  it('disables reset for deleted or refreshing rows', () => {
    for (const row of [
      { ...baseRow, identity: { id: '1', identity: 'auth-1', is_deleted: true }, quotaResetCreditsAvailableCount: 2 },
      { ...baseRow, refreshStatus: 'running', quotaResetCreditsAvailableCount: 2 },
      { ...baseRow, quotaResetting: true, quotaResetCreditsAvailableCount: 2 },
    ] as CredentialRow[]) {
      const html = renderToStaticMarkup(createElement(CredentialsSection, createCredentialSectionProps({ rows: [row], total: 1 })))

      expect(resetButton(html)).toContain('aria-haspopup="dialog"')
      expect(resetButton(html)).toContain('disabled=""')
    }
  })
})

describe('CredentialsSection quota window usage accessibility', () => {
  it('labels token and cost metrics for assistive technology', () => {
    const t = (key: string, options?: Record<string, string>) => `${key}:${options?.tokens}:${options?.cost}`

    expect(formatQuotaWindowUsageAriaLabel(t, { tokens: '1.2M', cost: '$0.42' })).toBe('usage_stats.credentials_quota_window_usage_aria:1.2M:$0.42')
  })
})

describe('CredentialsSection quota usage mode rendering', () => {
  const quota: DisplayQuota = {
    key: 'rate_limit.primary_window',
    label: '5h',
    percent: 25,
    barPercent: 75,
    percentKind: 'used',
    windowUsage: { tokens: '1.00M', cost: '$2.50' },
    windowUsageEstimate: { tokens: '4.00M', cost: '$10.00' },
    status: 'ok',
  }
  const row = {
    identity: { identity: 'auth-1', is_deleted: false },
    windowCacheReadRate: null,
    displayQuotas: [quota],
    quota: [],
    quotaLoading: false,
  } as CredentialRow

  it.each([undefined, 'Local', 'Invalid/Timezone'])('keeps a known reset countdown when the timezone is %s', (timeZone) => {
    const now = Date.parse('2026-10-15T12:00:00Z')
    const resetAt = new Date(now + 3000).toISOString()
    const resetRow = { ...row, displayQuotas: [{ ...quota, resetText: resetAt }] }
    const render = (clock: number) => {
      vi.setSystemTime(clock)
      return renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: resetRow, quotaUsageMode: 'current', timeZone }))
    }

    try {
      const html = render(now)
      expect(html).toContain('3s')
      expect(html).not.toContain('key_quota.reset_passed_short')

      const expired = render(now + 3000)
      expect(expired).toContain('key_quota.reset_passed_short')
      expect(expired).not.toContain('3s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders current quota usage by default and estimated usage when requested', () => {
    const currentHtml = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row, quotaUsageMode: 'current' }))
    const estimatedHtml = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row, quotaUsageMode: 'estimated' }))

    expect(currentHtml).toContain('1.00M')
    expect(currentHtml).toContain('$2.50')
    expect(currentHtml).not.toContain('4.00M')
    expect(currentHtml).not.toContain('$10.00')
    expect(estimatedHtml).toContain('4.00M')
    expect(estimatedHtml).toContain('$10.00')
  })

  it('falls back to current quota usage when estimated usage is unavailable', () => {
    const currentOnlyRow = {
      ...row,
      displayQuotas: [{ ...quota, windowUsageEstimate: undefined }],
    } as CredentialRow
    const estimatedHtml = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: currentOnlyRow, quotaUsageMode: 'estimated' }))

    expect(estimatedHtml).toContain('1.00M')
    expect(estimatedHtml).toContain('$2.50')
  })

  it('keeps Meta quota identical in current and estimated modes without fabricated metrics', () => {
    const metaRow = createRow({
      identity: { id: 'meta', identity: 'meta-auth', type: 'meta', provider: 'meta', is_deleted: false },
      displayQuotas: [{ key: 'meta.window', label: 'Current', scope: 'meta_window', percent: 25, barPercent: 75, percentKind: 'used', status: 'ok' }],
    })
    const current = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: metaRow, quotaUsageMode: 'current' }))
    const estimated = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: metaRow, quotaUsageMode: 'estimated' }))
    expect(current).toBe(estimated)
    expect(current).toContain('Current')
    expect(current).toContain('75%')
    expect(current).not.toContain('credentials_quota_window_usage_aria')

    const renderState = (overrides: Partial<CredentialRow>) => renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: { ...metaRow, ...overrides }, quotaUsageMode: 'current' }))
    expect(renderState({ displayQuotas: [] })).toContain('usage_stats.credentials_quota_unavailable')
    expect(renderState({ quotaLoading: true })).toContain('usage_stats.credentials_quota_loading')
    expect(renderState({ quotaError: 'HTTP 401' })).toContain('401')
  })

  it('renders each canonical Antigravity group once above its window bars', () => {
    const groupedRow = {
      ...row,
      displayQuotas: [
        {
          ...quota,
          key: 'bucket.antigravity-gemini-models.gemini-5h',
          label: '5h',
          scope: 'quota_group',
          groupKey: 'antigravity-gemini-models',
          groupLabel: 'Gemini Models',
          groupDescription: 'Models within this group: Gemini Flash, Gemini Pro',
          resetText: '2026-05-09T12:00:00Z',
        },
        {
          ...quota,
          key: 'bucket.antigravity-gemini-models.gemini-weekly',
          label: 'Weekly',
          scope: 'quota_group',
          groupKey: 'antigravity-gemini-models',
          groupLabel: 'Gemini Models',
          groupDescription: 'Models within this group: Gemini Flash, Gemini Pro',
          resetText: '2026-05-10T12:00:00Z',
        },
        {
          ...quota,
          key: 'bucket.antigravity-claude-and-gpt-models.third-party-5h',
          label: '5h',
          scope: 'quota_group',
          groupKey: 'antigravity-claude-and-gpt-models',
          groupLabel: 'Claude and GPT models',
          groupDescription: 'Claude and GPT share this quota.',
          resetText: '2026-05-09T12:00:00Z',
        },
      ],
    } as CredentialRow

    const html = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: groupedRow, quotaUsageMode: 'current' }))

    expect(html).toContain('>5h<')
    expect(html).toContain('>Weekly<')
    expect(html.match(/Gemini Models/g)).toHaveLength(1)
    expect(html.match(/Claude and GPT models/g)).toHaveLength(1)
    expect(html.match(/credentialQuotaGroupBlock/g)).toHaveLength(2)
    expect(html).toContain('role="tooltip"')
    expect(html).toContain('aria-describedby=')
    expect(html).toContain('Models within this group: Gemini Flash, Gemini Pro')
    expect(html).not.toContain('title="Models within this group: Gemini Flash, Gemini Pro"')
    expect(html.indexOf('Gemini Models')).toBeLessThan(html.indexOf('credentialQuotaTrack'))
    expect(html).toContain('1.00M')
    expect(html).toContain('$2.50')
  })

  it('keeps ordinary and non-canonical quota rows on the existing flat bar path', () => {
    const ordinaryRow = {
      ...row,
      displayQuotas: [
        quota,
        {
          ...quota,
          key: 'other.bucket',
          scope: 'quota_group',
          groupKey: 'other-provider-group',
          groupLabel: 'Other Provider Group',
        },
      ],
    } as CredentialRow

    const html = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: ordinaryRow, quotaUsageMode: 'current' }))

    expect(html).not.toContain('credentialQuotaGroupBlock')
    expect(html).toContain('Other Provider Group')
    expect(html.match(/credentialQuotaBarBlock/g)).toHaveLength(2)
  })

  it('preserves non-adjacent canonical group segments and resets flat tooltip columns after a group', () => {
    const mixedRow = {
      ...row,
      displayQuotas: [
        {
          ...quota,
          key: 'bucket.antigravity-gemini-models.gemini-5h',
          label: '5h',
          scope: 'quota_group',
          groupKey: 'antigravity-gemini-models',
          groupLabel: 'Gemini Models',
        },
        {
          ...quota,
          key: 'other.5h',
          label: 'Other 5h',
          scope: 'quota_group',
          groupKey: 'other-provider-group',
          groupLabel: 'Other Provider Group',
        },
        {
          ...quota,
          key: 'other.weekly',
          label: 'Other Weekly',
          scope: 'quota_group',
          groupKey: 'other-provider-group',
          groupLabel: 'Other Provider Group',
        },
        {
          ...quota,
          key: 'bucket.antigravity-gemini-models.gemini-weekly',
          label: 'Weekly',
          scope: 'quota_group',
          groupKey: 'antigravity-gemini-models',
          groupLabel: 'Gemini Models',
        },
      ],
    } as CredentialRow

    const html = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: mixedRow, quotaUsageMode: 'current' }))

    expect(html.match(/Gemini Models/g)).toHaveLength(2)
    expect(html.indexOf('Other 5h')).toBeLessThan(html.lastIndexOf('Gemini Models'))
    expect(html.match(/credentialQuotaBarTooltipRight/g)).toHaveLength(1)
  })

  it('keeps the reset countdown available when Codex has no token or cost usage', () => {
    const noUsageRow = {
      ...row,
      displayQuotas: [{
        ...quota,
        windowUsage: undefined,
        windowUsageEstimate: undefined,
        resetText: '2026-05-09T12:00:00Z',
      }],
    } as CredentialRow

    const html = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: noUsageRow, quotaUsageMode: 'current', timeZone: 'Asia/Shanghai' }))

    expect(html).toContain('data-quota-reset-countdown="true"')
    expect(html).not.toContain('05-09 20:00')
  })

  it('renders xai billing spend without token usage metrics', () => {
    const billingRow = {
      ...row,
      displayQuotas: [{
        key: 'billing.monthly',
        label: 'Monthly Spend',
        percent: 0.835,
        barPercent: 99.165,
        percentKind: 'used',
        billingUsage: { used: '$1.67', limit: '$200.00', remaining: '$198.33' },
        status: 'ok',
      }],
    } as CredentialRow

    const html = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: billingRow, quotaUsageMode: 'current' }))

    expect(html).toContain('Monthly Spend')
    expect(html).toContain('$1.67')
    expect(html).toContain('$200.00')
    expect(html).not.toContain('1.00M')
  })

  it('renders xai weekly before monthly in the existing quota grid', () => {
    const xaiRow = {
      ...row,
      displayQuotas: [
        { ...quota, key: 'billing.weekly', label: 'Weekly', percent: 25, barPercent: 75, usageBreakdown: [{ product: 'Grok 4', usedPercent: 80 }] },
        { ...quota, key: 'billing.monthly', label: 'Monthly Spend', percent: 50, barPercent: 50, billingUsage: { used: '$5.00', limit: '$10.00', remaining: '$5.00' }, windowUsage: undefined },
        { ...quota, key: 'billing.on_demand', label: 'Pay-as-you-go', percent: 20, barPercent: 80, billingUsage: { used: '$1.00', limit: '$5.00', remaining: '$4.00' }, windowUsage: undefined },
      ],
    } as CredentialRow

    const html = renderToStaticMarkup(createElement(CredentialQuotaPanel, { row: xaiRow, quotaUsageMode: 'current' }))

    expect(html.indexOf('Weekly')).toBeLessThan(html.indexOf('Monthly Spend'))
    expect(html.indexOf('Monthly Spend')).toBeLessThan(html.indexOf('Pay-as-you-go'))
    expect(html).toContain('credentials_quota_shared_usage')
    expect(html).not.toContain('Grok 4 Usage')
  })
})

describe('CredentialsSection quota error display', () => {
  it('summarizes HTTP quota errors without exposing the full backend string inline', () => {
    expect(formatQuotaErrorDisplay('HTTP 401: expired token for account user@example.com')).toEqual({
      code: '401',
      message: 'expired token for account user@example.com',
      title: 'HTTP 401: expired token for account user@example.com',
    })
  })

  it('extracts message fields from structured HTTP error bodies', () => {
    expect(formatQuotaErrorDisplay('HTTP 402: {"error":{"message":"Payment required. Please upgrade billing."}}')).toEqual({
      code: '402',
      message: 'Payment required. Please upgrade billing.',
      title: 'HTTP 402: {"error":{"message":"Payment required. Please upgrade billing."}}',
    })
  })

  it('extracts message fields from real cached HTTP JSON errors', () => {
    const rawError = `HTTP 401: {
  "error": {
    "message": "Provided authentication token is expired. Please try signing in again.",
    "type": null,
    "code": "token_expired",
    "param": null
  },
  "status": 401
}`

    expect(formatQuotaErrorDisplay(rawError)).toEqual({
      code: '401',
      message: 'Provided authentication token is expired. Please try signing in again.',
      title: rawError,
    })
  })

  it('extracts HTTP code and message when the cached error is a JSON string', () => {
    expect(formatQuotaErrorDisplay('{"statusCode":401,"body":"{\\"error\\":{\\"message\\":\\"Session expired. Please sign in again.\\"}}" }')).toEqual({
      code: '401',
      message: 'Session expired. Please sign in again.',
      title: '{"statusCode":401,"body":"{\\"error\\":{\\"message\\":\\"Session expired. Please sign in again.\\"}}" }',
    })
  })

  it('prefers nested upstream error messages over generic wrapper messages', () => {
    expect(formatQuotaErrorDisplay('HTTP 401: {"message":"Request failed","body":"{\\"error\\":{\\"message\\":\\"Token expired\\"}}","status":401}')).toEqual({
      code: '401',
      message: 'Token expired',
      title: 'HTTP 401: {"message":"Request failed","body":"{\\"error\\":{\\"message\\":\\"Token expired\\"}}","status":401}',
    })
    expect(formatQuotaErrorDisplay('{"statusCode":402,"message":"fetch failed","error":{"message":"Payment required"}}')).toEqual({
      code: '402',
      message: 'Payment required',
      title: '{"statusCode":402,"message":"fetch failed","error":{"message":"Payment required"}}',
    })
  })

  it('truncates long quota error messages for stable row layout', () => {
    const display = formatQuotaErrorDisplay(`HTTP 401: ${'token '.repeat(30)}`)

    expect(display.code).toBe('401')
    expect(display.message.length).toBeLessThanOrEqual(99)
    expect(display.message.endsWith('...')).toBe(true)
  })

  it('does not treat larger leading numbers as HTTP status codes', () => {
    const display = formatQuotaErrorDisplay('123456')

    expect(display.code).toBeUndefined()
    expect(display.message).toBe('123456')
    expect(display.title).toBe('123456')
  })
})

describe('CredentialsSection inspection controls', () => {
  it('labels the auto refresh settings gear with an accessible title', () => {
    const html = renderToStaticMarkup(createElement(QuotaInspectionModal, {
      open: true,
      status: null,
      loading: false,
      starting: false,
      error: '',
      onClose: () => undefined,
      onStart: async () => undefined,
      onRefreshStatus: async () => undefined,
    }))

    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="0"[^>]*aria-valuemin="0"[^>]*aria-valuemax="100"/)
    expect(html).toContain('aria-label="usage_stats.credentials_auto_refresh_settings')
    expect(html).toContain('title="usage_stats.credentials_auto_refresh_settings')
  })

  it('calculates progress from cached quota results and inspectable credentials', () => {
    expect(formatInspectionProgressPercent({ total: 5, cached: 2, unknown: 1 })).toBe(50)
    expect(formatInspectionProgressPercent({ total: 5, cached: 2, unknown: 3 })).toBe(100)
    expect(formatInspectionProgressPercent({ total: 0, cached: 2, unknown: 0 })).toBe(0)
    expect(formatInspectionProgressPercent({ total: 5, cached: 9, unknown: 1 })).toBe(100)
  })

  it('disables manual inspection only while starting, running, or empty', () => {
    expect(isInspectionStartDisabled({ starting: true, total: 5, running: false })).toBe(true)
    expect(isInspectionStartDisabled({ starting: false, total: 5, running: true })).toBe(true)
    expect(isInspectionStartDisabled({ starting: false, total: 0, running: false })).toBe(true)
    expect(isInspectionStartDisabled({ starting: false, total: 5, running: false })).toBe(false)
  })

  it('builds typed auto refresh settings from the friendly frequency form', () => {
    expect(buildQuotaAutoRefreshSettings({ enabled: false, unit: 'hour', value: '6' })).toEqual({
      settings: { enabled: false, schedule: null },
    })
    expect(buildQuotaAutoRefreshSettings({ enabled: true, unit: 'week', value: '2' })).toEqual({
      settings: { enabled: true, schedule: { unit: 'week', value: 2 } },
    })
    expect(buildQuotaAutoRefreshSettings({ enabled: true, unit: 'minute', value: '61' })).toEqual({
      errorKey: 'usage_stats.credentials_auto_refresh_validation_range',
    })
  })

  it('keeps auto refresh settings save disabled until settings are loaded', () => {
    expect(isAutoRefreshSettingsSaveDisabled({ loading: true, saving: false, loaded: false })).toBe(true)
    expect(isAutoRefreshSettingsSaveDisabled({ loading: false, saving: true, loaded: true })).toBe(true)
    expect(isAutoRefreshSettingsSaveDisabled({ loading: false, saving: false, loaded: false })).toBe(true)
    expect(isAutoRefreshSettingsSaveDisabled({ loading: false, saving: false, loaded: true })).toBe(false)
  })

  it('keeps auto refresh settings controls disabled until settings are loaded', () => {
    expect(isAutoRefreshSettingsControlDisabled({ loading: true, saving: false, loaded: false })).toBe(true)
    expect(isAutoRefreshSettingsControlDisabled({ loading: false, saving: true, loaded: true })).toBe(true)
    expect(isAutoRefreshSettingsControlDisabled({ loading: false, saving: false, loaded: false })).toBe(true)
    expect(isAutoRefreshSettingsControlDisabled({ loading: false, saving: false, loaded: true })).toBe(false)
  })

  it('allows fallback auto refresh settings to be saved after a load failure', () => {
    const fallback = resolveQuotaAutoRefreshSettingsLoadFailure(new Error('settings table missing'), 'load failed')

    expect(fallback.settings).toEqual({ enabled: false, schedule: null })
    expect(fallback.error).toBe('settings table missing')
    expect(isAutoRefreshSettingsControlDisabled({ loading: false, saving: false, loaded: fallback.loaded })).toBe(false)
    expect(isAutoRefreshSettingsSaveDisabled({ loading: false, saving: false, loaded: fallback.loaded })).toBe(false)
  })

  it('renders the enabled auto refresh frequency form', () => {
    const html = renderSettings()

    expect(html).toContain('credentialAutoRefreshScheduleAreaActive')
    expect(html).toContain('usage_stats.credentials_auto_refresh_settings')
    expect(html).toContain('usage_stats.credentials_auto_refresh_value')
    expect(html).toContain('usage_stats.credentials_auto_refresh_unit_hour')
    expect(html).toContain('usage_stats.credentials_auto_refresh_tip_hour')
    expect(html).toContain('usage_stats.credentials_auto_refresh_save')
  })

  it('renders frequency-specific scheduled refresh tips', () => {
    for (const unit of ['minute', 'hour', 'day', 'week'] as const) {
      const html = renderSettings({ unit, value: unit === 'week' ? '1' : '6' })

      expect(html).toContain(`usage_stats.credentials_auto_refresh_tip_${unit}`)
    }
  })

  it('does not repeat the weekly unit after the weekday selector', () => {
    const html = renderSettings({ unit: 'week', value: '1' })

    expect(html.match(/usage_stats\.credentials_auto_refresh_unit_week/g)).toHaveLength(1)
    expect(html).toContain('usage_stats.credentials_auto_refresh_weekday')
  })

  it('keeps the schedule area mounted but collapsed when auto refresh is off', () => {
    const html = renderSettings({ enabled: false, unit: 'minute', value: '' })

    expect(html).not.toContain('credentialAutoRefreshScheduleAreaActive')
    expect(html).toMatch(/credentialAutoRefreshScheduleArea[^>]*aria-hidden="true"/)
    expect(html).toMatch(/<input[^>]*type="number"[^>]*disabled=""/)
  })

  it('blocks inspection close while either child session is open', () => {
    expect(isQuotaInspectionCloseDisabled({ invalidAccountActionOpen: true, settingsModalOpen: false })).toBe(true)
    expect(isQuotaInspectionCloseDisabled({ invalidAccountActionOpen: false, settingsModalOpen: true })).toBe(true)
    expect(isQuotaInspectionCloseDisabled({ invalidAccountActionOpen: false, settingsModalOpen: false })).toBe(false)
  })

  it('uses running and completed status dots for the Credentials inspection button', () => {
    expect(inspectionIndicatorTone({ running: true, completed: false })).toBe('running')
    expect(inspectionIndicatorTone({ running: false, completed: true, completed_at: '2026-06-03T10:30:00Z' })).toBe('completed')
    expect(inspectionIndicatorTone({ running: false, completed: true })).toBe('idle')
    expect(inspectionIndicatorTone(null)).toBe('idle')
  })

  it('formats the cached inspection completion time', () => {
    expect(formatInspectionCompletedAt(undefined)).toBe('')
    expect(formatInspectionCompletedAt('invalid')).toBe('')
    expect(formatInspectionCompletedAt('2026-06-03T10:30:00Z')).toContain('2026')
  })
})

describe('CredentialsSection inspection results', () => {
  const makeInspectionResult = (index: number, status: UsageQuotaInspectionResultStatus = 'normal'): UsageQuotaInspectionResult => ({
    auth_index: `auth-${String(index).padStart(2, '0')}`,
    name: `Account ${index}`,
    type: 'codex',
    status,
    refreshed_at: `2026-06-03T10:${String(index).padStart(2, '0')}:00Z`,
  })

  it('uses the Muse icon for Meta authentication-file inspection results without changing their names', () => {
    const result = { ...makeInspectionResult(1), type: 'meta', name: 'My Meta account' }
    const html = renderToStaticMarkup(createElement(QuotaInspectionModal, {
      open: true,
      status: { total: 1, cached: 1, running: false, completed: true, normal: 1, limit_reached: 0, unauthorized_401: 0, payment_required_402: 0, unauthorized_401_402: 0, other_failed: 0, unknown: 0, results: [result] },
      loading: false, starting: false, error: '',
      onClose: () => undefined, onStart: async () => undefined, onRefreshStatus: async () => undefined,
    }))
    expect(html).toContain('data-provider-brand-icon="muse"')
    expect(html).not.toContain('data-provider-brand-icon="meta"')
    expect(html).toContain('My Meta account')
  })

  it('paginates inspection results with the selectable page sizes instead of a fixed eight rows', () => {
    const results = Array.from({ length: 12 }, (_, index) => makeInspectionResult(index + 1))

    expect(INSPECTION_RESULT_PAGE_SIZE_OPTIONS).toEqual([10, 20, 50])

    const firstPage = buildInspectionResultsPage(results, null, 1, 10)
    expect(firstPage.total).toBe(12)
    expect(firstPage.totalPages).toBe(2)
    expect(firstPage.page).toBe(1)
    expect(firstPage.results).toEqual(results.slice(0, 10))

    const secondPage = buildInspectionResultsPage(results, null, 2, 10)
    expect(secondPage.results.map((result) => result.auth_index)).toEqual(['auth-11', 'auth-12'])

    const expandedPage = buildInspectionResultsPage(results, null, 1, 20)
    expect(expandedPage.totalPages).toBe(1)
    expect(expandedPage.results).toHaveLength(12)
  })

  it('filters inspection results by one selected result card at a time', () => {
    const results = [
      makeInspectionResult(1, 'normal'),
      makeInspectionResult(2, 'limit_reached'),
      makeInspectionResult(3, 'unauthorized_401'),
      makeInspectionResult(4, 'payment_required_402'),
      makeInspectionResult(5, 'other_failed'),
      makeInspectionResult(6, 'unauthorized_401'),
    ]

    expect(nextInspectionResultStatusFilter(null, 'unauthorized_401_402')).toBe('unauthorized_401_402')
    expect(nextInspectionResultStatusFilter('unauthorized_401_402', 'unauthorized_401_402')).toBeNull()
    expect(nextInspectionResultStatusFilter('unauthorized_401_402', 'normal')).toBe('normal')

    const filteredPage = buildInspectionResultsPage(results, 'unauthorized_401_402', 1, 10)
    expect(filteredPage.total).toBe(3)
    expect(filteredPage.results.map((result) => result.auth_index)).toEqual(['auth-03', 'auth-04', 'auth-06'])
  })

  it('keeps unknown out of selectable inspection result filters', () => {
    expect(isSelectableInspectionStatusFilter('normal')).toBe(true)
    expect(isSelectableInspectionStatusFilter('limit_reached')).toBe(true)
    expect(isSelectableInspectionStatusFilter('unauthorized_401_402')).toBe(true)
    expect(isSelectableInspectionStatusFilter('unauthorized_401')).toBe(false)
    expect(isSelectableInspectionStatusFilter('payment_required_402')).toBe(false)
    expect(isSelectableInspectionStatusFilter('other_failed')).toBe(true)
    expect(isSelectableInspectionStatusFilter('unknown')).toBe(false)
    expect(isSelectableInspectionStatusFilter(undefined)).toBe(false)
  })

  it('builds invalid account actions only from cached 401 and 402 file names', () => {
    const results: UsageQuotaInspectionResult[] = [
      { ...makeInspectionResult(1, 'unauthorized_401'), file_name: 'a.json' },
      { ...makeInspectionResult(2, 'payment_required_402'), file_name: 'b.json' },
      { ...makeInspectionResult(3, 'unauthorized_401'), file_name: ' a.json ' },
      { ...makeInspectionResult(4, 'other_failed'), file_name: 'c.json' },
      { ...makeInspectionResult(5, 'normal'), file_name: 'd.json' },
      { ...makeInspectionResult(6, 'payment_required_402'), file_name: ' ' },
    ]

    expect(buildInvalidInspectionAccountFileNames(results)).toEqual(['a.json', 'b.json'])
  })

  it('supports selecting all and inverting invalid account selections', () => {
    const fileNames = ['a.json', 'b.json', 'c.json']

    expect(selectAllInvalidInspectionAccountFileNames(fileNames)).toEqual(fileNames)
    expect(invertInvalidInspectionAccountFileNames(fileNames, ['a.json', 'c.json'])).toEqual(['b.json'])
    expect(invertInvalidInspectionAccountFileNames(fileNames, [])).toEqual(fileNames)
  })
})
