// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import i18n from '@/i18n'
import type { UsageQuotaRow } from '@/lib/types'
import { CredentialQuotaPanel } from '../quota/CredentialQuotaPanel'
import { CredentialsSection } from '../CredentialsSection'
import { buildCredentialRows } from '../credentialViewModels'
import { createCredentialSectionProps, createSectionIdentity } from './credentialSectionFixtures'

const quota = (key: string, seconds: number, overrides: Partial<UsageQuotaRow> = {}): UsageQuotaRow => ({
  key,
  label: '5h',
  window: { seconds },
  usedPercent: 25,
  window_usage_tokens: 1_000_000,
  window_usage_cost: 2.5,
  ...overrides,
})

const codexRow = (plan: string, quotas: UsageQuotaRow[]) => {
  const identity = createSectionIdentity({
    id: plan,
    identity: `auth-${plan}`,
    displayName: `Codex ${plan}`,
    subscription: { provider: 'codex', plan },
  })
  return buildCredentialRows([identity], new Map([[identity.identity, { id: identity.identity, quota: quotas }]]))[0]
}

describe('credential compact card data', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it.each(['cards', 'list'] as const)('only shows refresh for supported credentials in %s', async viewMode => {
    const rows = buildCredentialRows([
      createSectionIdentity({ id: '1', identity: 'a', displayName: 'Supported', quota_refresh_supported: true }),
      createSectionIdentity({ id: '2', identity: 'b', displayName: 'Unsupported', type: 'devin', quota_refresh_supported: false }),
    ])
    await act(async () => root.render(<CredentialsSection {...createCredentialSectionProps({ rows, total: 2, viewMode })} />))
    expect(container.textContent).toContain('Unsupported')
    expect(container.querySelector('[aria-label="Refresh quota for Supported"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Refresh quota for Unsupported"]')).toBeNull()
  })

  it('never puts plugin error bodies in the message or hover title', async () => {
    const identity = createSectionIdentity({ type: 'zcode', plugin_quota_supported: true })
    const [row] = buildCredentialRows([identity])
    for (const [error, text] of [
      ['HTTP 403: CPA management access temporarily restricted', 'CPA management access temporarily restricted'],
      ['HTTP 502: Credential sign-in expired', 'Sign-in expired. Please sign in again.'],
      ['HTTP 502: {"error":"private https://example.test/?token=secret"}', 'Quota refresh failed. Please try again later.'],
    ]) {
      await act(async () => root.render(<CredentialQuotaPanel row={{ ...row, quotaError: error }} quotaUsageMode="current" />))
      expect(container.textContent).toContain(text)
      expect(container.querySelector('[title]')?.getAttribute('title')).toBe(text)
      expect(container.innerHTML).not.toContain('secret')
    }
  })

  async function renderBalances(type: string, facts: UsageQuotaRow[], variant: 'compact' | 'full' | 'detail' = 'compact') {
    const identity = createSectionIdentity({ type, plugin_quota_supported: true })
    const quota = facts.map((fact) => ({ scope: 'balance', metric: 'credits', ...fact }))
    const [row] = buildCredentialRows([identity], new Map([[identity.identity, { id: identity.identity, quota }]]))
    await act(async () => root.render(<CredentialQuotaPanel row={row} variant={variant} quotaUsageMode="current" />))
    return Array.from(container.querySelectorAll('dl > div'), (item) => [item.querySelector('dt')?.textContent, item.querySelector('dd')?.textContent])
  }

  it('keeps card names and unknown counts in Doubao Work details without burying credits', async () => {
    const facts = [
      { key: 'doubaowork.subscription', remaining: 4000, displayLimit: '4,800' },
      { key: 'doubaowork.bonus', remaining: 80 },
      { key: 'doubaowork.card', label: 'Event card', remaining: 5, metric: 'times' },
      { key: 'doubaowork.card_2', label: 'Invite card', metric: 'unknown' },
    ]
    const details = await renderBalances('doubaowork', facts, 'detail')
    expect(details.slice(2)).toEqual([['Event card', '5 uses'], ['Invite card', 'Unknown']])
    expect(await renderBalances('doubaowork', facts)).toEqual(details.slice(0, 2))
    facts[1].remaining = 0
    expect(await renderBalances('doubaowork', facts, 'full')).toEqual(details.slice(0, 1))
    expect(await renderBalances('doubaowork', facts.slice(2))).toEqual(details.slice(2))
    expect(await renderBalances('doubaowork', [facts[2]])).toEqual([['Card remaining', '5 uses']])
  })

  it('renders unknown Trae credits separately from zero dollars and unlimited credits', async () => {
    expect((await renderBalances('trae', [{ key: 'trae.credits', metric: 'unknown' }]))[0][1]).toBe('Unknown')
    expect((await renderBalances('trae', [{ key: 'trae.usd', metric: 'usd', remaining: 0 }]))[0][1]).toBe('$0.00 USD')
    expect((await renderBalances('trae', [{ key: 'trae.credits', metric: 'unlimited' }]))[0][1]).toBe('Unlimited')
  })

  it('keeps Qoder pool names in details and shows usable alternatives when personal balances run out', async () => {
    const facts = [
      { key: 'qoder.credits', remaining: 0 },
      { key: 'qoder.addon_credits', remaining: 400 },
      { key: 'qoder.shared_credits', remaining: 8 },
      { key: 'qoder.dedicated_credits_1', label: 'Dedicated A', remaining: 9, metric: 'requests' },
      { key: 'qoder.dedicated_credits_2', label: 'Dedicated credits 2', remaining: 20 },
    ]
    const details = await renderBalances('qoder', facts, 'detail')
    expect(details.slice(3)).toEqual([['Dedicated A', '9 requests'], ['Dedicated 2', '20 credits']])
    expect(await renderBalances('qoder', facts)).toEqual(details.slice(0, 2))
    facts[1].remaining = 0
    expect(await renderBalances('qoder', facts, 'full')).toEqual([details[2], ['Dedicated 1', '9 requests'], details[4]])
  })

  it('shows only the WorkBuddy total unless prepaid is the remaining option', async () => {
    const facts = [
      { key: 'workbuddy.total_credits', remaining: 415, displayLimit: '540.5' },
      { key: 'workbuddy.credits', remaining: 400 },
      { key: 'workbuddy.extra_credits', remaining: 15 },
      { key: 'workbuddy.prepaid', metric: 'present' },
    ]
    const details = await renderBalances('workbuddy', facts, 'detail')
    expect(details.map(([, value]) => value)).toEqual(['415 / 540.5 credits', '400 credits', '15 credits', 'Available'])
    expect(await renderBalances('workbuddy', facts)).toEqual(details.slice(0, 1))
    expect(await renderBalances('workbuddy', facts, 'full')).toEqual(details.slice(0, 1))
    expect(await renderBalances('workbuddy', [{ key: 'workbuddy.total_credits', remaining: 0 }, facts[3]])).toContainEqual(details[3])
  })

  it('shows ZCode windows and active gifts in summaries, with supplemental balances only in details', async () => {
    const identity = createSectionIdentity({ type: 'zcode', plugin_quota_supported: true })
    const facts = ['gift', 'mcp', 'pending_claims', 'five_hour_resets'].map((key) => ({ key: `zcode.${key}`, scope: 'balance', metric: 'tokens', remaining: 100 }))
    const [row] = buildCredentialRows([identity], new Map([[identity.identity, { id: identity.identity, quota: [quota('five_hour', 18000, { scope: 'window' }), ...facts] }]]))
    for (const variant of ['compact', 'full', 'detail'] as const) {
      await act(async () => root.render(<CredentialQuotaPanel row={row} variant={variant} quotaUsageMode="current" />))
      expect(container.querySelectorAll('[data-quota-key]')).toHaveLength(1)
      expect(container.querySelectorAll('[data-quota-fact]')).toHaveLength(variant === 'detail' ? 4 : 1)
      expect(container.querySelector('[data-quota-fact="zcode.gift"]')).not.toBeNull()
    }
  })

  it('renders Plus with two real windows and each Pro with one Weekly, independently of the health strip', async () => {
    const rows = [
      codexRow('plus', [quota('rate_limit.primary_window', 18_000), quota('rate_limit.secondary_window', 604_800)]),
      codexRow('pro-5x', [quota('rate_limit.primary_window', 604_800)]),
      codexRow('pro-20x', [quota('rate_limit.primary_window', 604_800)]),
    ]
    await act(async () => root.render(<CredentialsSection {...createCredentialSectionProps({ rows, total: rows.length })} />))

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-credential-card="true"]'))
    expect(cards.map((card) => card.getAttribute('data-credential-identity'))).toEqual(['plus', 'pro-5x', 'pro-20x'])
    for (const [index, card] of cards.entries()) {
      const health = card.querySelector('[data-credential-health-variant="compact"]')!
      const quotaPanel = card.querySelector('[data-credential-quota-variant="compact"]')!
      const windows = Array.from(quotaPanel.querySelectorAll('[data-quota-key]'))
      expect(health.querySelectorAll('[role="listitem"]')).toHaveLength(30)
      expect(health.textContent).toContain('66.7%')
      expect(card.textContent).toContain('97.24%')
      expect(windows).toHaveLength(index === 0 ? 2 : 1)
      expect(windows.map((window) => window.getAttribute('data-quota-key'))).toEqual(rows[index].displayQuotas.map((item) => item.key))
      expect(windows.at(-1)?.textContent).toContain('Weekly')
      if (index === 0) expect(windows[0].textContent).toContain('5h')
      else expect(quotaPanel.textContent).not.toContain('5h')
    }
  })

  it('switches the same icon usage line between Current and Estimated without changing metrics or quota count', async () => {
    const row = codexRow('plus', [quota('rate_limit.primary_window', 18_000)])
    await act(async () => root.render(<CredentialsSection {...createCredentialSectionProps({ rows: [row], total: 1 })} />))

    const card = container.querySelector<HTMLElement>('[data-credential-card="true"]')!
    const quotaPanel = () => card.querySelector<HTMLElement>('[data-credential-quota-variant="compact"]')!
    expect(quotaPanel().textContent).toContain('1.00M')
    expect(quotaPanel().textContent).toContain('$2.50')
    expect(quotaPanel().textContent).not.toContain('4.00M')
    const estimated = container.querySelector<HTMLButtonElement>('button[aria-label="Estimated usage"]')!
    await act(async () => estimated.click())

    expect(quotaPanel().textContent).toContain('4.00M')
    expect(quotaPanel().textContent).toContain('$10.00')
    expect(quotaPanel().textContent).not.toContain('1.00M')
    expect(quotaPanel().textContent).not.toContain('$2.50')
    expect(quotaPanel().querySelectorAll('[data-quota-key]')).toHaveLength(1)
    expect(card.textContent).toContain('1.23K')
    expect(card.textContent).toContain('97.24%')
    expect(card.textContent).toContain('456.79K')
    expect(card.textContent).toContain('41.50%')
  })

  it('keeps additional and unknown-plan quotas, real zero usage, and missing usage distinct in compact mode', async () => {
    const row = codexRow('unknown-plan', [
      quota('rate_limit.primary_window', 604_800, { window_usage_tokens: 0, window_usage_cost: 0 }),
      quota('additional_rate_limits.Spark.primary_window', 18_000, { label: 'Spark 5h' }),
      quota('code_review_rate_limit.primary_window', 604_800, { label: 'Code Review 5h', window_usage_tokens: undefined, window_usage_cost: 1 }),
    ])
    await act(async () => root.render(<CredentialQuotaPanel row={row} quotaUsageMode="estimated" variant="compact" />))

    const windows = Array.from(container.querySelectorAll('[data-quota-key]'))
    expect(windows.map((window) => window.getAttribute('data-quota-key'))).toEqual(row.displayQuotas.map((item) => item.key))
    expect(windows).toHaveLength(3)
    expect(windows[0].textContent).toContain('$0.00')
    expect(windows[0].querySelector('[aria-label]')?.getAttribute('aria-label')).toContain('0')
    expect(windows[1].textContent).toContain('4.00M')
    expect(windows[2].textContent).toContain('Code Review Weekly')
    expect(windows[2].textContent).not.toContain('$0.00')
    expect(windows[2].querySelector('img')).toBeNull()
  })

  it('keeps the existing Antigravity canonical groups and flat fallback in the same order', async () => {
    const identity = createSectionIdentity({ type: 'antigravity', provider: 'antigravity' })
    const groupQuota = (key: string, label: string, groupKey: string, groupLabel: string) => quota(key, 18_000, {
      label, scope: 'quota_group', groupKey, groupLabel, groupDescription: `${groupLabel} explanation`,
    })
    const rawQuotas = [
      groupQuota('bucket.gemini.5h', '5h', 'antigravity-gemini-models', 'Gemini Models'),
      groupQuota('bucket.gemini.weekly', 'Weekly', 'antigravity-gemini-models', 'Gemini Models'),
      groupQuota('bucket.claude.5h', '5h', 'antigravity-claude-and-gpt-models', 'Claude and GPT models'),
      groupQuota('bucket.other.5h', 'Other 5h', 'other-provider-group', 'Other Provider Group'),
    ]
    const row = buildCredentialRows([identity], new Map([[identity.identity, { id: identity.identity, quota: rawQuotas }]]))[0]
    await act(async () => root.render(<CredentialQuotaPanel row={row} quotaUsageMode="current" variant="compact" />))

    expect(Array.from(container.querySelectorAll('[data-quota-key]'), (window) => window.getAttribute('data-quota-key'))).toEqual(rawQuotas.map((item) => item.key))
    expect(Array.from(container.querySelectorAll('[data-quota-group]'), (group) => group.getAttribute('data-quota-group'))).toEqual([
      'antigravity-gemini-models', 'antigravity-claude-and-gpt-models',
    ])
    expect(container.querySelector('[data-quota-group="antigravity-gemini-models"]')?.querySelectorAll('[data-quota-key]')).toHaveLength(2)
    const flatQuota = container.querySelector('[data-quota-key="bucket.other.5h"]')!
    expect(flatQuota.closest('[data-quota-group]')).toBeNull()
    expect(flatQuota.textContent).toContain('Other Provider Group')
    expect(container.textContent).toContain('Gemini Models explanation')
    expect(container.textContent).toContain('Claude and GPT models explanation')
  })

  it('renders only Gemini and Claude & GPT as canonical Antigravity groups while unknown groups fall back flat', async () => {
    const identity = createSectionIdentity({ type: 'antigravity', provider: 'antigravity' })
    const rawQuotas = [
      quota('bucket.antigravity-gemini-models.gemini-weekly', 604_800, {
        label: 'Weekly', scope: 'quota_group', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models', groupDescription: 'Gemini explanation',
        usedPercent: undefined, remainingFraction: 0.5, window_usage_tokens: 200, window_usage_cost: 1,
      }),
      quota('bucket.antigravity-gemini-4-argon.gemini-argon-wtu-weekly', 604_800, {
        label: 'Weekly', scope: 'quota_group', groupKey: 'antigravity-gemini-4-argon', groupLabel: 'Gemini 4 Argon',
        groupDescription: 'Legacy Argon explanation', usedPercent: undefined, remainingFraction: 0.44,
        resetAt: '2099-10-30T09:33:19Z', window_usage_tokens: 100, window_usage_cost: 0.5,
      }),
      quota('bucket.antigravity-other-models.other-weekly', 604_800, {
        label: 'Other Weekly', scope: 'quota_group', groupKey: 'antigravity-other-models', groupLabel: 'Other Models', groupDescription: 'Other group explanation',
      }),
    ]
    const row = buildCredentialRows([identity], new Map([[identity.identity, { id: identity.identity, quota: rawQuotas }]]))[0]
    const render = async (quotaUsageMode: 'current' | 'estimated') => act(async () => root.render(<CredentialQuotaPanel row={row} quotaUsageMode={quotaUsageMode} variant="compact" timeZone="UTC" />))
    await render('current')

    expect(Array.from(container.querySelectorAll('[data-quota-group]'), (group) => group.getAttribute('data-quota-group'))).toEqual([
      'antigravity-gemini-models',
    ])
    expect(Array.from(container.querySelectorAll('[data-quota-key]'), (bar) => bar.getAttribute('data-quota-key'))).toEqual(rawQuotas.map((item) => item.key))
    const legacyArgon = container.querySelector<HTMLElement>('[data-quota-key="bucket.antigravity-gemini-4-argon.gemini-argon-wtu-weekly"]')!
    const other = container.querySelector<HTMLElement>('[data-quota-key="bucket.antigravity-other-models.other-weekly"]')!
    expect(legacyArgon.closest('[data-quota-group]')).toBeNull()
    expect(other.closest('[data-quota-group]')).toBeNull()
    expect(other.className).toContain('credentialQuotaBarTooltipRight')
    expect(container.textContent).toContain('Gemini explanation')
    expect(container.textContent).toContain('Other group explanation')
    const gemini = container.querySelector<HTMLElement>('[data-quota-group="antigravity-gemini-models"]')!
    expect(gemini.textContent).toContain('200')
    expect(gemini.textContent).toContain('$1.00')
    await render('estimated')
    expect(gemini.textContent).toContain('400')
    expect(gemini.textContent).toContain('$2.00')
  })

  it('preserves canonical grouping without provider or row-key restrictions', async () => {
    const identity = createSectionIdentity({ type: 'codex', provider: 'codex' })
    const row = buildCredentialRows([identity], new Map([[identity.identity, { id: identity.identity, quota: [
      quota('legacy.gemini', 604_800, { scope: 'quota_group', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models' }),
      quota('legacy.claude', 604_800, { scope: 'quota_group', groupKey: 'antigravity-claude-and-gpt-models', groupLabel: 'Claude and GPT models' }),
    ] }]]))[0]
    await act(async () => root.render(<CredentialQuotaPanel row={row} quotaUsageMode="current" variant="compact" />))
    expect(Array.from(container.querySelectorAll('[data-quota-group]'), (group) => group.getAttribute('data-quota-group'))).toEqual([
      'antigravity-gemini-models', 'antigravity-claude-and-gpt-models',
    ])
    expect(container.querySelectorAll('[data-quota-key]')).toHaveLength(2)
    expect(container.textContent).not.toContain('Argon')
  })

  it('refreshes the compact reset tooltip from the current snapshot in the project timezone', async () => {
    const renderReset = async (resetAt: string, timeZone: string | undefined = 'Asia/Shanghai') => {
      const row = codexRow('plus', [quota('rate_limit.primary_window', 18_000, { resetAt })])
      await act(async () => root.render(<CredentialQuotaPanel row={row} quotaUsageMode="current" variant="compact" timeZone={timeZone} />))
    }
    await renderReset('2026-05-12T03:15:00-07:00')
    const countdown = container.querySelector<HTMLButtonElement>('[data-quota-reset-countdown="true"]')!
    expect(countdown.getAttribute('aria-label')).toBe('Resets at 05-12 18:15')
    await act(async () => countdown.focus())
    const tooltip = () => document.getElementById(countdown.getAttribute('aria-describedby')!)
    expect(tooltip()?.textContent).toBe('Resets at 05-12 18:15')

    await renderReset('2026-05-13T03:15:00-07:00')

    expect(container.querySelector('[data-quota-reset-countdown="true"]')).toBe(countdown)
    expect(countdown.getAttribute('aria-label')).toBe('Resets at 05-13 18:15')
    expect(tooltip()?.textContent).toBe('Resets at 05-13 18:15')
    expect(tooltip()?.textContent).not.toContain('05-12')

    await renderReset('2026-05-13T03:15:00-07:00', 'Local')

    expect(container.querySelector('[data-quota-reset-countdown="true"]')).toBeNull()
    expect(container.textContent).not.toContain('05-13 18:15')
  })
})
