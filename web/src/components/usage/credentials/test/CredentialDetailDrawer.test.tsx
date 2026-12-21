// @vitest-environment happy-dom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type { UsageCredentialHealth } from '@/lib/types'
import { buildAiProviderCredentialRows, buildCredentialRows, type AiProviderCredentialRow, type CredentialRow, type CredentialDetailSelection } from '../credentialViewModels'
import { CredentialDetailDrawer } from '../CredentialDetailDrawer'
import { CredentialEditModal } from '../CredentialEditModal'
import { CredentialHealthPanel } from '../CredentialHealthPanel'

const fetchUsageEvents = vi.fn()
const fetchErrorEvents = vi.fn()
const fetchCodexQuotaHistory = vi.fn()
const fetchUsageIdentityModels = vi.fn()

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchCodexQuotaHistory: (...args: unknown[]) => fetchCodexQuotaHistory(...args),
    fetchUsageIdentityModels: (...args: unknown[]) => fetchUsageIdentityModels(...args),
    fetchErrorEvents: (...args: unknown[]) => fetchErrorEvents(...args),
    fetchUsageEvents: (...args: unknown[]) => fetchUsageEvents(...args),
  }
})

vi.mock('react-chartjs-2', () => ({
  Bar: () => <div data-testid="quota-efficiency-chart" />,
}))

vi.mock('react-i18next', () => {
  const t = (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key
  return {
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({ t, i18n: { language: 'en' } }),
  }
})

const credentialHealth: UsageCredentialHealth = {
  window_seconds: 18_000,
  bucket_seconds: 600,
  window_start: '2026-08-17T05:00:00Z',
  window_end: '2026-08-17T10:00:00Z',
  total_success: 9,
  total_failure: 1,
  success_rate: 90,
  input_tokens: 400,
  cache_read_tokens: 170,
  buckets: [],
}

const row = {
  identity: {
    id: 'provider-1',
    name: 'Provider One',
    auth_type: 2,
    auth_type_name: 'apikey',
    identity: 'auth-provider-1',
    type: 'openai',
    provider: 'OpenAI',
    total_requests: 10,
    success_count: 9,
    failure_count: 1,
    input_tokens: 100,
    output_tokens: 20,
    reasoning_tokens: 5,
    cache_read_tokens: 10,
    total_tokens: 135,
    last_aggregated_usage_event_id: '10',
    is_deleted: false,
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-17T00:00:00Z',
    credential_health: credentialHealth,
  },
  displayName: 'Provider One',
  maskedIdentity: 'auth-provider-1',
  providerLabel: 'OpenAI',
  typeLabel: 'openai',
  authTypeLabel: 'apikey',
  priorityLabel: 'P1',
  totalRequests: 10,
  successCount: 9,
  failureCount: 1,
  successRate: 90,
  totalTokens: 135,
  cacheReadRate: 10,
  windowCacheReadRate: 42.5,
  credentialHealth,
} as AiProviderCredentialRow

const selection: CredentialDetailSelection = { kind: 'ai-provider', row }

function withHealth(base: AiProviderCredentialRow, health: UsageCredentialHealth | undefined): AiProviderCredentialRow {
  const identity = { ...base.identity, credential_health: health }
  const derived = buildAiProviderCredentialRows([identity])[0]
  return { ...base, identity, credentialHealth: derived.credentialHealth, windowCacheReadRate: derived.windowCacheReadRate }
}

function healthSnapshot(success: number, failure: number, input: number, cached: number): UsageCredentialHealth {
  const total = success + failure
  return {
    ...credentialHealth,
    total_success: success, total_failure: failure, success_rate: total ? success / total * 100 : 0,
    input_tokens: input, cache_read_tokens: cached,
    buckets: [{ start_time: '2026-08-17T09:50:00Z', end_time: '2026-08-17T10:00:00Z', success, failure, rate: total ? success / total : 0 }],
  }
}

const secondSelection: CredentialDetailSelection = {
  kind: 'ai-provider',
  row: {
    ...row,
    identity: {
      ...row.identity,
      id: 'provider-2',
      identity: 'auth-provider-2',
    },
    displayName: 'Provider Two',
    maskedIdentity: 'auth-provider-2',
  },
}

const credentialRow = {
  ...row,
  identity: {
    ...row.identity,
    id: 'credential-1',
    name: 'Credential Alias',
    identity: 'credential-identity-1',
    file_name: 'user106@edu.sso.monsterx.it.com.json',
    auth_type: 1,
    auth_type_name: 'oauth',
    type: 'codex',
    provider: 'codex',
  },
  displayName: 'Credential Alias',
  maskedIdentity: 'credential-identity-1',
  providerLabel: 'codex',
  typeLabel: 'codex',
  authTypeLabel: 'oauth',
  quota: [],
  quotaLoading: false,
  displayQuotas: [],
} as CredentialRow

const credentialSelection: CredentialDetailSelection = { kind: 'credential', row: credentialRow }

const claudeCredentialSelection: CredentialDetailSelection = {
  kind: 'credential',
  row: {
    ...credentialRow,
    identity: { ...credentialRow.identity, id: 'claude-credential', identity: 'claude-auth', type: 'claude', provider: 'claude' },
    displayName: 'Claude Credential',
    typeLabel: 'claude',
    providerLabel: 'claude',
  },
}

const unsupportedCredentialSelection: CredentialDetailSelection = {
  kind: 'credential',
  row: {
    ...credentialRow,
    identity: { ...credentialRow.identity, id: 'gemini-credential', identity: 'gemini-auth', type: 'gemini', provider: 'gemini' },
    typeLabel: 'gemini',
    providerLabel: 'gemini',
  },
}

const quotaHistoryResponse = {
  generated_at: '2026-08-21T12:00:00Z',
  range_start: '2026-07-22T12:00:00Z',
  windows: [{
    window_role: 'primary' as const,
    window_kind: 'weekly' as const,
    window_seconds: 604800,
    has_current_cycle: true,
    last_observed_at: '2026-08-21T11:50:00Z',
  }],
  selected_window: {
    window_role: 'primary' as const,
    window_kind: 'weekly' as const,
    window_seconds: 604800,
    has_current_cycle: true,
    last_observed_at: '2026-08-21T11:50:00Z',
  },
  cycles: [],
}

const response = (id: string, cursor?: string) => ({
  events: [{
    id,
    timestamp: '2026-08-17T10:00:00Z',
    model: `model-${id}`,
    source: 'Provider One',
    auth_index: 'auth-provider-1',
    failed: false,
    latency_ms: 100,
    tokens: {
      input_tokens: 10,
      output_tokens: 5,
      reasoning_tokens: 0,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      total_tokens: 15,
    },
  }],
  total_count: 2,
  page: 1,
  page_size: 50,
  total_pages: 1,
  next_cursor: cursor,
  has_more: Boolean(cursor),
})

const errorResponse = (id: string, cursor?: string) => ({
  events: [{
    id,
    timestamp: '2026-08-17T10:00:00Z',
    provider: 'codex',
    model: `error-model-${id}`,
    status_code: 429,
    body_summary: `quota exceeded ${id}`,
    body_truncated: false,
    code: 'rate_limit',
    retryable: true,
    credential_retry_after: '2026-08-17T10:05:00Z',
    model_retry_after: '2026-08-17T10:03:00Z',
  }],
  next_cursor: cursor,
  has_more: Boolean(cursor),
})

describe('CredentialDetailDrawer', () => {
  let container: HTMLDivElement
  let root: Root
  let unexpectedRequests: string[]

  beforeEach(() => {
    unexpectedRequests = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      unexpectedRequests.push(String(input))
      throw new Error('Unexpected fetch')
    })
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    fetchUsageEvents.mockReset()
    fetchUsageEvents.mockResolvedValueOnce(response('1', 'cursor-1')).mockResolvedValueOnce(response('2'))
    fetchErrorEvents.mockReset()
    fetchErrorEvents.mockResolvedValueOnce(errorResponse('error-1', 'error-cursor-1')).mockResolvedValueOnce(errorResponse('error-2'))
    fetchCodexQuotaHistory.mockReset()
    fetchCodexQuotaHistory.mockResolvedValue(quotaHistoryResponse)
    fetchUsageIdentityModels.mockReset().mockResolvedValue({ identity_id: 'provider-1', range: 'today', timezone: 'UTC', models: [], summary: { total_tokens: 0 } })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    // 完成虚拟列表的滚动结束更新再销毁抽屉。
    await act(async () => vi.advanceTimersByTimeAsync(200))
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
    expect(unexpectedRequests).toEqual([])
  })

  const renderDrawer = async (props: Partial<Parameters<typeof CredentialDetailDrawer>[0]> = {}) => {
    await act(async () => root.render(
      <CredentialDetailDrawer open selection={selection} onClose={() => undefined} {...props} />,
    ))
  }

  it.each([
    ['kimi', 'china'],
    ['kimi-ai', 'international'],
    ['kimi.ai', 'international'],
    ['kimi.com', 'china'],
  ])('shows the %s site in the Credential detail badges', async (type, site) => {
    await renderDrawer({ selection: {
      kind: 'credential',
      row: { ...credentialRow, identity: { ...credentialRow.identity, type }, typeLabel: type },
    } })

    const badge = document.body.querySelector(`[data-kimi-site="${site}"]`)
    expect(badge?.textContent).toBe(`usage_stats.credentials_kimi_site_${site}`)
    expect(badge?.parentElement?.textContent).toContain('P1')
  })

  it('keeps site badges restricted to Kimi Credentials', async () => {
    await renderDrawer({ selection: { kind: 'ai-provider', row: { ...row, identity: { ...row.identity, type: 'kimi-ai' } } } })
    expect(document.body.querySelector('[data-kimi-site]')).toBeNull()
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity: { ...credentialRow.identity, type: 'generic', provider: 'kimi-ai' } } } })
    expect(document.body.querySelector('[data-kimi-site]')).toBeNull()
  })

  it('shows Muse brand details only for authentication files and preserves account names', async () => {
    const metaIdentity = { ...credentialRow.identity, type: 'meta', provider: 'Meta', displayName: 'My Meta account' }
    const [metaCredential] = buildCredentialRows([metaIdentity])
    await renderDrawer({ selection: { kind: 'credential', row: metaCredential } })
    expect(document.body.querySelector('[data-provider-brand-icon="muse"]')?.getAttribute('aria-label')).toBe('Muse')
    expect(document.body.querySelector('[data-credential-detail-subtitle]')?.textContent).toBe(metaIdentity.file_name)
    expect(document.body.textContent).toContain('My Meta account')
    expect(document.body.querySelector('[data-provider-brand-icon="meta"]')).toBeNull()

    const [metaProvider] = buildAiProviderCredentialRows([{ ...metaIdentity, auth_type: 2 }])
    await renderDrawer({ selection: { kind: 'ai-provider', row: metaProvider } })
    expect(document.body.querySelector('[data-provider-brand-icon="meta"]')?.getAttribute('aria-label')).toBe('meta')
    expect(document.body.querySelector('[data-provider-brand-icon="muse"]')).toBeNull()
    expect(document.body.querySelector('[data-credential-detail-subtitle]')?.textContent).toContain('Meta · meta')
    expect(document.body.textContent).toContain('My Meta account')
  })

  it('shows the concrete Credential filename as the subtitle', async () => {
    await renderDrawer({ selection: credentialSelection })

    expect(document.body.querySelector('[data-credential-detail-account]')).toBeNull()
    expect(document.body.querySelector('[data-credential-detail-subtitle]')?.textContent)
      .toBe('user106@edu.sso.monsterx.it.com.json')
  })

  it('ticks quota countdowns with the server clock while the drawer is open', async () => {
    const setInterval = vi.spyOn(window, 'setInterval')
    const clearInterval = vi.spyOn(window, 'clearInterval')
    const now = Date.parse('2026-10-15T12:00:00Z')
    vi.setSystemTime(now + 60_000)
    const quotaRow: CredentialRow = {
      ...credentialRow,
      quotaCache: { status: 'cached', updated_at: new Date(now).toISOString() },
      displayQuotas: [{ key: 'five_hour', label: '5-hour', percent: 50, barPercent: 50, percentKind: 'remaining', status: 'ok', resetText: new Date(now + 3000).toISOString() }],
    }
    const props = { selection: { kind: 'credential', row: quotaRow } as const, timeZone: 'UTC', quotaClockOffset: -60_000 }
    await renderDrawer({ ...props, open: false })
    expect(setInterval).not.toHaveBeenCalled()
    await renderDrawer(props)
    expect(setInterval).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 1000)
    const interval = setInterval.mock.results[0].value
    const countdown = () => document.body.querySelector('[data-quota-reset-countdown]')?.textContent
    expect(countdown()).toContain('3s')
    await act(async () => vi.advanceTimersByTime(1000))
    expect(countdown()).toContain('2s')
    await act(async () => vi.advanceTimersByTime(2000))
    expect(countdown()).toBe('key_quota.reset_passed_short')
    expect(document.body.querySelector('[data-quota-freshness]')?.getAttribute('data-status')).toBe('stale')
    expect(fetchCodexQuotaHistory).not.toHaveBeenCalled()
    expect(fetchUsageEvents).not.toHaveBeenCalled()
    expect(fetchErrorEvents).not.toHaveBeenCalled()

    await renderDrawer({ ...props, open: false })
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(clearInterval).toHaveBeenCalledWith(interval)
  })

  it('shows the original account email beside the alias for aliased Credentials without native title tooltips', async () => {
    const aliasedIdentity = {
      ...credentialRow.identity,
      name: 'user@example.com',
      alias: 'ChatGPT Plus',
      displayName: 'ChatGPT Plus',
      file_name: 'codex-1234abcd-user@example.com-plus.json',
    }
    const [aliasedRow] = buildCredentialRows([aliasedIdentity])
    await renderDrawer({ selection: { kind: 'credential', row: aliasedRow } })

    const title = document.body.querySelector<HTMLElement>('.modal-title strong')
    const account = document.body.querySelector<HTMLElement>('[data-credential-detail-account]')
    const subtitle = document.body.querySelector<HTMLElement>('[data-credential-detail-subtitle]')

    expect(title?.textContent).toBe('ChatGPT Plus')
    expect(account?.textContent).toBe('user@example.com')
    expect(subtitle?.textContent).toBe('codex-1234abcd-user@example.com-plus.json')
    // 不使用浏览器原生 title 气泡，改由自定义 PortalTooltip 按截断状态按需展示。
    expect(title?.getAttribute('title')).toBeNull()
    expect(account?.getAttribute('title')).toBeNull()
    expect(subtitle?.getAttribute('title')).toBeNull()

    // 无文件名时仍保留原邮箱展示，占位符不触发截断提示。
    const [noFileRow] = buildCredentialRows([{ ...aliasedIdentity, file_name: '' }])
    await renderDrawer({ selection: { kind: 'credential', row: noFileRow } })
    expect(document.body.querySelector<HTMLElement>('[data-credential-detail-account]')?.textContent).toBe('user@example.com')
    const fallbackSubtitle = document.body.querySelector<HTMLElement>('[data-credential-detail-subtitle]')!
    expect(fallbackSubtitle.textContent).toBe('-')
    Object.defineProperties(fallbackSubtitle, {
      scrollWidth: { configurable: true, value: 300 },
      clientWidth: { configurable: true, value: 100 },
    })
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(fallbackSubtitle.getAttribute('tabindex')).toBeNull()
    await act(async () => { fallbackSubtitle.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })) })
    expect(document.body.querySelector(':scope > [role="tooltip"]')).toBeNull()
  })

  it('shows the custom PortalTooltip only when header text overflows and supports hover, keyboard Escape, touch, resize, and close cleanup', async () => {
    const portalTooltip = () => document.body.querySelector(':scope > [role="tooltip"]')
    const setWidths = (target: Element, scrollWidth: number, clientWidth: number) => {
      Object.defineProperties(target, {
        scrollWidth: { configurable: true, value: scrollWidth },
        clientWidth: { configurable: true, value: clientWidth },
      })
    }
    const pointer = (target: Element, type: string, pointerType: string) => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }))
    }

    const aliasedIdentity = {
      ...credentialRow.identity,
      name: 'user@example.com',
      alias: 'ChatGPT Plus',
      displayName: 'ChatGPT Plus',
      file_name: 'codex-1234abcd-user@example.com-plus.json',
    }
    const [aliasedRow] = buildCredentialRows([aliasedIdentity])
    const onClose = vi.fn()
    await renderDrawer({ onClose, selection: { kind: 'credential', row: aliasedRow } })

    const title = document.body.querySelector<HTMLElement>('.modal-title strong')!
    const account = document.body.querySelector<HTMLElement>('[data-credential-detail-account]')!
    const subtitle = document.body.querySelector<HTMLElement>('[data-credential-detail-subtitle]')!

    // 1) 未截断时：三项均无 tabIndex，悬停与点击均不弹自定义 Tooltip。
    setWidths(title, 90, 120)
    setWidths(account, 150, 180)
    setWidths(subtitle, 220, 260)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    for (const el of [title, account, subtitle]) {
      expect(el.getAttribute('tabindex')).toBeNull()
      await act(async () => pointer(el, 'pointerover', 'mouse'))
      expect(portalTooltip()).toBeNull()
      await act(async () => { pointer(el, 'pointerdown', 'touch'); el.click() })
      expect(portalTooltip()).toBeNull()
    }

    // 2) 文件名超长截断时：悬停展示 PortalTooltip，移出消失，鼠标点击后移出不残留。
    setWidths(subtitle, 340, 220)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(subtitle.getAttribute('tabindex')).toBe('0')
    expect(title.getAttribute('tabindex')).toBeNull()
    expect(account.getAttribute('tabindex')).toBeNull()
    await act(async () => pointer(subtitle, 'pointerover', 'mouse'))
    const hoverTip = portalTooltip()
    expect(hoverTip?.parentElement).toBe(document.body)
    expect(hoverTip?.textContent).toBe('codex-1234abcd-user@example.com-plus.json')
    expect(subtitle.getAttribute('aria-describedby')).toBe(hoverTip?.id)
    await act(async () => { pointer(subtitle, 'pointerdown', 'mouse'); subtitle.focus(); subtitle.click(); pointer(subtitle, 'pointerout', 'mouse') })
    expect(portalTooltip()).toBeNull()

    // 3) 移动端触控点击切换 Tooltip，点外部收起。
    await act(async () => { subtitle.blur(); pointer(subtitle, 'pointerdown', 'touch'); subtitle.click() })
    expect(portalTooltip()?.textContent).toBe('codex-1234abcd-user@example.com-plus.json')
    await act(async () => { pointer(subtitle, 'pointerdown', 'touch'); subtitle.click() })
    expect(portalTooltip()).toBeNull()
    await act(async () => { pointer(subtitle, 'pointerdown', 'touch'); subtitle.click() })
    expect(portalTooltip()).not.toBeNull()
    await act(async () => pointer(document.body, 'pointerdown', 'touch'))
    expect(portalTooltip()).toBeNull()

    // 4) 键盘聚焦展示，第一次 Escape 仅关 Tooltip 不关抽屉，第二次 Escape 才关抽屉。
    await act(async () => { subtitle.blur(); subtitle.focus() })
    expect(portalTooltip()?.textContent).toBe('codex-1234abcd-user@example.com-plus.json')
    await act(async () => subtitle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(portalTooltip()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => subtitle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(onClose).toHaveBeenCalledOnce()

    // 5) 窗口变宽恢复不截断后自动收起并撤掉 tabIndex；邮箱截断同样生效，抽屉关闭时立即清理。
    await act(async () => { subtitle.blur(); subtitle.focus() })
    expect(portalTooltip()).not.toBeNull()
    setWidths(subtitle, 200, 260)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(portalTooltip()).toBeNull()
    expect(subtitle.getAttribute('tabindex')).toBeNull()

    setWidths(account, 220, 120)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    // 6) 两项同时截断时，鼠标点第一项保持悬停再切焦点到第二项，blur 立即收起第一项提示，不同时出现两个气泡。
    setWidths(subtitle, 340, 220)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    await act(async () => {
      pointer(subtitle, 'pointerover', 'mouse')
      pointer(subtitle, 'pointerdown', 'mouse')
      subtitle.focus()
      subtitle.click()
    })
    expect(document.body.querySelectorAll(':scope > [role="tooltip"]')).toHaveLength(1)
    await act(async () => {
      subtitle.blur()
      account.focus()
    })
    const visibleTips = [...document.body.querySelectorAll(':scope > [role="tooltip"]')]
    expect(visibleTips).toHaveLength(1)
    expect(visibleTips[0]?.textContent).toBe('user@example.com')

    await act(async () => pointer(account, 'pointerover', 'mouse'))
    expect(portalTooltip()?.textContent).toBe('user@example.com')
    await renderDrawer({ onClose, selection: { kind: 'credential', row: aliasedRow }, open: false })
    expect(portalTooltip()).toBeNull()
  })

  it('omits the extra account label when no alias is set, for AI providers, or when it duplicates displayName, filename, or auth_index', async () => {
    // 1) 未设别名，即便夹具里 displayName 与 name 不同也不额外展示账号标签。
    const [unaliased] = buildCredentialRows([{
      ...credentialRow.identity,
      alias: '   ',
      name: 'user@example.com',
      displayName: 'Custom Display',
      file_name: 'codex-plus.json',
    }])
    await renderDrawer({ selection: { kind: 'credential', row: unaliased } })
    expect(document.body.querySelector('[data-credential-detail-account]')).toBeNull()

    // 2) 别名与原邮箱相同，不重复展示。
    const [sameAsAlias] = buildCredentialRows([{
      ...credentialRow.identity,
      alias: 'user@example.com',
      name: 'user@example.com',
      displayName: 'user@example.com',
      file_name: 'codex-plus.json',
    }])
    await renderDrawer({ selection: { kind: 'credential', row: sameAsAlias } })
    expect(document.body.querySelector('[data-credential-detail-account]')).toBeNull()

    // 3) 上游缺邮箱导致 name 退化为 file_name，不与副标题文件名重复。
    const [sameAsFile] = buildCredentialRows([{
      ...credentialRow.identity,
      alias: 'ChatGPT Plus',
      name: 'codex-plus.json',
      displayName: 'ChatGPT Plus',
      file_name: 'codex-plus.json',
    }])
    await renderDrawer({ selection: { kind: 'credential', row: sameAsFile } })
    expect(document.body.querySelector('[data-credential-detail-account]')).toBeNull()

    // 4) 极端缺元数据导致 name 退化为 auth_index，不把内部索引当作邮箱展示。
    const [sameAsAuthIndex] = buildCredentialRows([{
      ...credentialRow.identity,
      alias: 'ChatGPT Plus',
      name: 'credential-identity-1',
      displayName: 'ChatGPT Plus',
      file_name: '',
    }])
    await renderDrawer({ selection: { kind: 'credential', row: sameAsAuthIndex } })
    expect(document.body.querySelector('[data-credential-detail-account]')).toBeNull()

    // 5) AI Provider 设了别名也不渲染认证文件的账号标签。
    const [aliasedProvider] = buildAiProviderCredentialRows([{
      ...row.identity,
      alias: 'Primary OpenAI',
      name: 'upstream-openai',
      displayName: 'Primary OpenAI',
    }])
    await renderDrawer({ selection: { kind: 'ai-provider', row: aliasedProvider } })
    expect(document.body.querySelector('[data-credential-detail-account]')).toBeNull()
  })

  it('shows the shared quota history for Codex and Claude Credentials', async () => {
    await renderDrawer({ selection: credentialSelection })

    const quotaTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!
    expect(fetchCodexQuotaHistory).not.toHaveBeenCalled()
    await act(async () => {
      quotaTab.click()
    })
    expect(fetchCodexQuotaHistory).toHaveBeenCalledWith('credential-identity-1', {}, expect.any(AbortSignal))
    expect(document.body.querySelector('[data-codex-quota-history-panel="true"]')).not.toBeNull()
    expect(document.body.textContent).toContain('usage_stats.credentials_quota_history_empty')
    expect(document.body.textContent).not.toContain('usage_stats.credentials_quota_history_window_selector')

    await renderDrawer({ selection: claudeCredentialSelection })
    const claudeTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!
    expect(claudeTab).not.toBeNull()
    await act(async () => { claudeTab.click() })
    expect(fetchCodexQuotaHistory).toHaveBeenCalledWith('claude-auth', {}, expect.any(AbortSignal))
    expect(document.body.querySelector('[data-codex-quota-history-panel="true"]')).not.toBeNull()

    await renderDrawer({ selection: unsupportedCredentialSelection })
    expect(document.body.querySelector('[data-credential-detail-tab="quota-history"]')).toBeNull()
    expect(document.body.querySelector('[data-credential-detail-tab="overview"]')?.getAttribute('aria-selected')).toBe('true')

    const callsBeforeMeta = fetchCodexQuotaHistory.mock.calls.length
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity: { ...credentialRow.identity, type: 'meta', provider: 'meta' } } } })
    expect(document.body.querySelector('[data-credential-detail-tab="quota-history"]')).toBeNull()
    expect(fetchCodexQuotaHistory).toHaveBeenCalledTimes(callsBeforeMeta)
  })

  it('keeps ZCode history accessible without a cached window or current refresh capability', async () => {
    const row = { ...credentialRow, identity: { ...credentialRow.identity, type: 'zcode', identity: 'zcode-auth', plugin_quota_supported: true }, quota: [], displayQuotas: [] }
    await renderDrawer({ selection: { kind: 'credential', row } })
    const tab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!
    await act(async () => { tab.click() })
    expect(fetchCodexQuotaHistory).toHaveBeenCalledWith('zcode-auth', {}, expect.any(AbortSignal))
    await renderDrawer({ selection: { kind: 'credential', row: { ...row, quotaError: 'HTTP 502: CPA plugin quota request failed' } } })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    await renderDrawer({ selection: { kind: 'credential', row: { ...row, identity: { ...row.identity, plugin_quota_supported: false } } } })
    expect(document.body.querySelector('[data-codex-quota-history-panel="true"]')).not.toBeNull()
  })

  it('loads stored cycle cost again when the Codex history tab is reopened', async () => {
    const historyWithCost = (cost: number) => ({
      ...quotaHistoryResponse,
      cycles: [{
        id: 1,
        status: 'current',
        window_seconds: 604800,
        window_started_at: '2026-08-17T00:00:00Z',
        reset_at: '2026-08-24T00:00:00Z',
        effective_started_at: '2026-08-17T00:00:00Z',
        effective_ended_at: '2026-08-24T00:00:00Z',
        first_observed_at: '2026-08-17T02:00:00Z',
        last_observed_at: '2026-08-21T11:50:00Z',
        first_remaining_percent: 90,
        last_remaining_percent: 86,
        observation_count: 2,
        usage: {
          requests: 1, successful_requests: 1, failed_requests: 0,
          input_tokens: 100, output_tokens: 0, reasoning_tokens: 0,
          cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 100,
          total_cost_usd: cost, cost_available: true,
        },
        transitions: [],
      }],
    })
    fetchCodexQuotaHistory.mockReset()
      .mockResolvedValueOnce(historyWithCost(1.25))
      .mockResolvedValueOnce(historyWithCost(2.75))
    await renderDrawer({ selection: credentialSelection })
    const costText = () => document.body.querySelector(
      '[data-codex-quota-cycle-id="1"] [data-codex-quota-summary="used"] [data-codex-quota-summary-metric="cost"]',
    )?.textContent
    expect(fetchCodexQuotaHistory).not.toHaveBeenCalled()

    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!.click())
    expect(fetchCodexQuotaHistory).toHaveBeenCalledTimes(1)
    expect(costText()).toBe('$1.25')

    // 离开再进入沿原标签挂载流程发起新请求，展示服务端最新的已存费用。
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="overview"]')!.click())
    expect(document.body.querySelector('[data-codex-quota-history-panel]')).toBeNull()
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!.click())
    expect(fetchCodexQuotaHistory).toHaveBeenCalledTimes(2)
    expect(costText()).toBe('$2.75')
  })

  it('reloads quota history when the same Credential changes provider type', async () => {
    await renderDrawer({ selection: credentialSelection })
    await act(async () => { document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!.click() })
    expect(fetchCodexQuotaHistory).toHaveBeenCalledTimes(1)

    const changedType: CredentialDetailSelection = {
      kind: 'credential',
      row: {
        ...credentialRow,
        identity: { ...credentialRow.identity, type: 'claude', provider: 'claude' },
        typeLabel: 'claude',
        providerLabel: 'claude',
      },
    }
    await renderDrawer({ selection: changedType })
    expect(document.body.querySelector('[data-credential-detail-tab="quota-history"]')?.getAttribute('aria-selected')).toBe('true')
    expect(fetchCodexQuotaHistory).toHaveBeenCalledTimes(2)
    expect(fetchCodexQuotaHistory).toHaveBeenLastCalledWith('credential-identity-1', {}, expect.any(AbortSignal))
  })

  it('includes the Codex quota history tab in roving keyboard order', async () => {
    await renderDrawer({ selection: credentialSelection })
    const overviewTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="overview"]')!
    const quotaTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!
    const requestsTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!
    overviewTab.focus()
    await act(async () => {
      overviewTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(quotaTab)
    await act(async () => {
      quotaTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(requestsTab)
  })

  it('renders Overview metrics with the list thresholds and recent cache rate', async () => {
    await renderDrawer()

    const overviewMetrics = [...document.body.querySelectorAll<HTMLElement>('[class*="summaryMetric"]')]
    const tonedMetrics = overviewMetrics.filter((metric) => metric.hasAttribute('data-credential-detail-metric-tone'))
    const tones = tonedMetrics.map((metric) => metric.dataset.credentialDetailMetricTone)

    expect(overviewMetrics).toHaveLength(4)
    expect(overviewMetrics.map((metric) => metric.querySelector('strong')?.textContent)).toEqual(['10', '90.00%', '135', '10.00%'])
    expect(tones).toEqual(['warning', 'danger'])
    expect(document.body.textContent).toContain('usage_stats.success 9')
    expect(document.body.textContent).toContain('usage_stats.failure 1')
    expect(document.body.querySelector('[data-credential-health-variant="compact"]')).not.toBeNull()
  })

  it('renders the provider overview in order without identity or quota placeholders', async () => {
    await renderDrawer()
    const sections = [...document.body.querySelectorAll('[role="tabpanel"] > section, [role="tabpanel"] > [data-credential-overview-row] > section')]
    expect(sections.map(section => section.getAttribute('data-credential-overview-section') ?? (section.hasAttribute('data-credential-model-usage') ? 'models' : null))).toEqual(['cumulative', 'activity', 'models'])
    expect(document.body.textContent).not.toContain('usage_stats.credentials_detail_identity')
    expect(document.body.querySelector('[data-credential-overview-section="quota"]')).toBeNull()
    expect(fetchUsageIdentityModels).toHaveBeenCalledWith('provider-1', 'today', expect.any(AbortSignal))
  })

  it('gives every cumulative metric a second line', async () => {
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, inputTokens: 120_000, cacheReadTokens: 45_000 } } })
    const cumulative = document.body.querySelector('[data-credential-overview-section="cumulative"]')!
    const details = [...cumulative.querySelectorAll('small')]
    // 请求总数、成功率、总 Token、缓存率四格都有第二行。
    expect(details).toHaveLength(4)
    expect(cumulative.querySelector<HTMLElement>('[data-credential-detail-success-bar] > span')!.style.width).toBe('90%')
    expect(details[2].textContent).toContain('usage_stats.input_tokens')
    expect(details[2].textContent).toContain('120.00K')
    expect(details[3].textContent).toContain('usage_stats.cache_read_tokens')
    expect(details[3].textContent).toContain('45.00K')
  })

  const billedIdentity = (overrides: Record<string, unknown> = {}) => {
    const now = Date.now()
    const iso = (offsetDays: number) => new Date(now + offsetDays * 86_400_000).toISOString()
    return {
      ...credentialRow.identity,
      subscription_billing: {
        auto_renew: false, interval: 'month', interval_count: 1,
        current_period_start: iso(-15), current_period_end: iso(15),
        remind_at: iso(8), urgent_at: iso(12), last_renewed_at: null, last_renewed_by: null,
      },
      ...overrides,
    } as CredentialRow['identity']
  }

  it('places the subscription beside recent activity and keeps renew available in the drawer', async () => {
    const identity = billedIdentity()
    const onEditSubscription = vi.fn()
    const onRenewSubscription = vi.fn(async () => null)
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity } }, onEditSubscription, onRenewSubscription })

    const overviewRow = document.body.querySelector('[data-credential-overview-row]')!
    expect([...overviewRow.children].map((child) => child.getAttribute('data-credential-overview-section'))).toEqual(['subscription', 'activity'])
    const subscription = overviewRow.querySelector('[data-credential-overview-section="subscription"]')!
    // 提醒期之前卡片上不出续订按钮，但抽屉里手动续订始终可用。
    expect(subscription.getAttribute('data-subscription-tone')).toBe('ok')
    await act(async () => subscription.querySelector<HTMLButtonElement>('[data-subscription-renew]')!.click())
    expect(onRenewSubscription).toHaveBeenCalledWith(identity)
    await act(async () => subscription.querySelector<HTMLButtonElement>('[data-credential-subscription-edit]')!.click())
    expect(onEditSubscription).toHaveBeenCalledTimes(1)
  })

  it('shows the last day in whole hours like the cards', async () => {
    const identity = billedIdentity()
    identity.subscription_billing = { ...identity.subscription_billing!, current_period_end: new Date(Date.now() + 25 * 60_000).toISOString() }
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity } } })

    // 剩 25 分钟时显示“剩余 1 小时”，不拆成“0 天 0 小时”。
    const remaining = document.body.querySelector('[data-subscription-remaining]')!
    expect(remaining.textContent).toBe('usage_stats.credentials_subscription_billing_remaining_hours:{"count":1}')
    expect(remaining.parentElement!.textContent).toContain('usage_stats.credentials_subscription_billing_remaining_label')
  })

  it('does not repeat the renewal wording for auto-renew in the last day', async () => {
    const identity = billedIdentity()
    identity.subscription_billing = { ...identity.subscription_billing!, auto_renew: true, current_period_end: new Date(Date.now() + 5 * 3_600_000).toISOString() }
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity } } })

    // 标签已是“距下次续订”，读数只写“5 小时”，不再是“5 小时后续订”。
    const remaining = document.body.querySelector('[data-subscription-remaining]')!
    expect(remaining.textContent).toBe('usage_stats.credentials_subscription_billing_remaining_hours:{"count":5}')
    expect(remaining.parentElement!.textContent).toContain('usage_stats.credentials_subscription_billing_renews_in_label')
  })

  it('shows the last renewal to the minute with the full time on hover', async () => {
    const identity = billedIdentity()
    identity.subscription_billing = { ...identity.subscription_billing!, last_renewed_at: '2026-11-23T18:20:05+08:00', last_renewed_by: 'manual' }
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity } } })

    const last = document.body.querySelector<HTMLElement>('[data-subscription-last-renewed]')!
    expect(last.textContent).toContain('2026-11-23 18:20')
    expect(last.textContent).not.toContain('18:20:05')
    expect(last.title).toContain('2026-11-23 18:20:05')
  })

  it('stacks the editor over the drawer, closes only the editor on Escape, and restores focus', async () => {
    const identity = billedIdentity()
    const drawerClose = vi.fn()
    function Harness() {
      const [editing, setEditing] = useState(false)
      const drawerSelection: CredentialDetailSelection = { kind: 'credential', row: { ...credentialRow, identity } }
      return <>
        {editing && <CredentialEditModal selection={drawerSelection} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} onSaveField={async () => undefined} />}
        <CredentialDetailDrawer open selection={drawerSelection} onClose={drawerClose} onEditSubscription={() => setEditing(true)} />
      </>
    }
    await act(async () => root.render(<Harness />))
    await act(async () => { vi.runOnlyPendingTimers() })
    const edit = document.body.querySelector<HTMLButtonElement>('[data-credential-subscription-edit]')!
    edit.focus()
    await act(async () => edit.click())
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(document.body.querySelector('[data-credential-subscription-editor]')).not.toBeNull()

    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(document.body.querySelector('[data-credential-subscription-editor]')).toBeNull()
    expect(drawerClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(edit)
  })

  it('keeps focus in the drawer when saving the editor removes its entry button', async () => {
    // 页面层的备用焦点在抽屉背后。
    const fallback = document.createElement('button')
    document.body.appendChild(fallback)
    const fallbackRef = { current: fallback }
    function Harness() {
      const [identity, setIdentity] = useState(billedIdentity())
      const [editing, setEditing] = useState(false)
      const drawerSelection: CredentialDetailSelection = { kind: 'credential', row: { ...credentialRow, identity } }
      // 清除订阅后订阅区块和“编辑”入口一起卸载。
      return <>
        {editing && <CredentialEditModal selection={drawerSelection} fallbackFocusRef={fallbackRef} onClose={() => setEditing(false)} onSaved={() => setEditing(false)}
          onSaveField={async () => setIdentity((current) => ({ ...current, subscription_billing: null }))} />}
        <CredentialDetailDrawer open selection={drawerSelection} onClose={vi.fn()} onEditSubscription={() => setEditing(true)} />
      </>
    }
    await act(async () => root.render(<Harness />))
    await act(async () => { vi.runOnlyPendingTimers() })
    const edit = document.body.querySelector<HTMLButtonElement>('[data-credential-subscription-edit]')!
    const drawer = edit.closest<HTMLElement>('[role="dialog"]')!
    edit.focus()
    await act(async () => edit.click())
    await act(async () => { vi.runOnlyPendingTimers() })
    await act(async () => document.querySelector<HTMLButtonElement>('[data-credential-subscription-clear]')!.click())
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'common.save')!.click())
    await act(async () => { vi.runOnlyPendingTimers() })

    expect(document.body.querySelector('[data-credential-subscription-editor]')).toBeNull()
    expect(document.body.querySelector('[data-credential-subscription-edit]')).toBeNull()
    expect(document.activeElement).toBe(drawer)
    fallback.remove()
  })

  it('omits the subscription for AI providers and actions for deleted credentials', async () => {
    await renderDrawer({ selection: { ...selection, row: { ...selection.row, identity: billedIdentity({ auth_type: 2 }) } } as CredentialDetailSelection, onRenewSubscription: vi.fn(), onEditSubscription: vi.fn() })
    expect(document.body.querySelector('[data-credential-overview-section="subscription"]')).toBeNull()

    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, identity: billedIdentity({ is_deleted: true }) } }, onRenewSubscription: vi.fn(), onEditSubscription: vi.fn() })
    const subscription = document.body.querySelector('[data-credential-overview-section="subscription"]')!
    expect(subscription.querySelector('[data-subscription-renew]')).toBeNull()
    expect(subscription.querySelector('[data-credential-subscription-edit]')).toBeNull()
  })

  it('keeps native quota window data and independently shows cached recent activity', async () => {
    const quotas = [
      { key: 'primary', label: '5h', percent: 25, barPercent: 75, percentKind: 'used' as const, status: 'ok' as const, windowUsage: { tokens: '1.00M', cost: '$2.50' } },
      { key: 'weekly', label: 'Weekly', percent: 50, barPercent: 50, percentKind: 'used' as const, status: 'warning' as const },
    ]
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, displayQuotas: quotas } } })
    const sections = [...document.body.querySelectorAll('[role="tabpanel"] > section, [role="tabpanel"] > [data-credential-overview-row] > section')]
    expect(sections.map(section => section.getAttribute('data-credential-overview-section') ?? (section.hasAttribute('data-credential-model-usage') ? 'models' : null))).toEqual(['cumulative', 'activity', 'quota', 'models'])
    const activity = document.body.querySelector('[data-credential-overview-section="activity"]')!
    expect(activity.textContent).toContain('usage_stats.credentials_health_summary_healthy')
    expect(activity.querySelector('[data-credential-activity-metric="requests"] strong')?.textContent).toBe('10')
    expect(activity.querySelector('[data-credential-activity-metric="failures"] strong')?.textContent).toBe('1')
    expect(activity.querySelector('[data-credential-activity-metric="cache-rate"] strong')?.textContent).toBe('42.50%')
    expect(activity.textContent).not.toContain('quota exhausted')
    expect(activity.querySelector('[data-credential-health-variant="compact"]')).not.toBeNull()
    const quota = document.body.querySelector('[data-credential-overview-section="quota"]')!
    expect(quota.querySelectorAll('[data-quota-key]')).toHaveLength(2)
    expect(quota.textContent).toContain('1.00M')
    expect(quota.textContent).toContain('$2.50')
    expect(quota.textContent).not.toContain('Gemini Models')
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-model-range="7d"]')!.click())
    expect(fetchUsageIdentityModels).toHaveBeenLastCalledWith('credential-1', '7d', expect.any(AbortSignal))
    expect(quota.textContent).toContain('1.00M')
    expect(quota.textContent).toContain('$2.50')
  })

  it.each([
    [95, 5, 'healthy'],
    [90, 10, 'degraded'],
    [1, 2, 'unhealthy'],
    [0, 0, 'quiet'],
  ] as const)('matches the external card health with %i successes and %i failures', async (success, failure, tone) => {
    const health = healthSnapshot(success, failure, success + failure ? 400 : 0, success + failure ? 170 : 0)
    await renderDrawer({ selection: { kind: 'ai-provider', row: withHealth(row, health) } })

    const card = document.createElement('div')
    card.innerHTML = renderToStaticMarkup(<CredentialHealthPanel variant="compact" showCompactMeta displayName={row.displayName} health={health} />)
    const cardState = card.querySelector('[class*="credentialHealthMetaStatus"]')!
    const activityState = document.querySelector<HTMLElement>('[data-credential-overview-section="activity"] [class*="activityState"]')!
    expect(activityState.textContent).toBe(cardState.textContent)
    expect(activityState.dataset.tone).toBe(tone)
    const cardBuckets = [...card.querySelectorAll('[role="listitem"]')]
    const detailBuckets = [...document.querySelectorAll('[data-credential-overview-section="activity"] [role="listitem"]')]
    expect(detailBuckets).toHaveLength(30)
    expect(detailBuckets.map(bucket => bucket.getAttribute('aria-label'))).toEqual(cardBuckets.map(bucket => bucket.getAttribute('aria-label')))
    expect(detailBuckets.map(bucket => bucket.querySelector('[role="tooltip"]')?.textContent)).toEqual(cardBuckets.map(bucket => bucket.querySelector('[role="tooltip"]')?.textContent))
  })

  it('shows unavailable metrics without a snapshot and zeros for a valid empty snapshot', async () => {
    await renderDrawer({ selection: { kind: 'ai-provider', row: withHealth(row, undefined) } })
    const activity = document.querySelector('[data-credential-overview-section="activity"]')!
    expect(activity.querySelector('[class*="activityState"]')).toBeNull()
    expect([...activity.querySelectorAll('[data-credential-activity-metric] strong')].map(node => node.textContent)).toEqual(['—', '—', '—'])
    expect(activity.querySelectorAll('[role="listitem"]')).toHaveLength(30)
    expect(activity.querySelector('[role="listitem"]')?.getAttribute('aria-label')).toContain('usage_stats.no_data')
    expect(activity.querySelector('[role="tooltip"]')?.textContent).toContain('usage_stats.no_data')
    expect(activity.querySelector('[data-credential-health-variant="compact"] strong')?.textContent).toBe('—')
    expect(activity.textContent).not.toContain('0.0%')
    const emptyHealth = healthSnapshot(0, 0, 0, 0)
    await renderDrawer({ selection: { kind: 'ai-provider', row: withHealth(row, emptyHealth) } })
    expect(activity.querySelector('[data-tone="quiet"]')?.textContent).toBe('usage_stats.credentials_health_summary_quiet')
    expect([...activity.querySelectorAll('[data-credential-activity-metric] strong')].map(node => node.textContent)).toEqual(['0', '0', '—'])
    expect(activity.querySelector('[data-credential-health-variant="compact"] strong')?.textContent).toBe('0.0%')
  })

  it.each(['flat', 'group'] as const)('shows the project-timezone reset tooltip for %s quotas without closing the drawer on Escape', async (kind) => {
    const quota = {
      key: 'quota-5h', label: '5h', percent: 25, barPercent: 75, percentKind: 'used' as const, status: 'ok' as const,
      resetText: '2026-05-12T03:15:00-07:00',
      ...(kind === 'group' ? { scope: 'quota_group', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models' } : {}),
    }
    const onClose = vi.fn()
    await renderDrawer({ timeZone: 'Asia/Shanghai', onClose, selection: { kind: 'credential', row: { ...credentialRow, displayQuotas: [quota] } } })
    const quotaRow = document.querySelector('[data-credential-overview-section="quota"] [data-quota-key]')!
    const countdown = quotaRow.querySelector<HTMLButtonElement>('[data-quota-reset-countdown]')!
    expect(countdown.getAttribute('aria-label')).toBe('usage_stats.credentials_quota_resets_at:{"time":"05-12 18:15"}')
    expect(quotaRow.textContent).not.toContain('05-12 18:15')
    const tooltip = () => document.getElementById(countdown.getAttribute('aria-describedby') ?? '')

    await act(async () => countdown.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(tooltip()?.textContent).toBe('usage_stats.credentials_quota_resets_at:{"time":"05-12 18:15"}')
    await act(async () => countdown.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
    expect(tooltip()).toBeNull()
    await act(async () => countdown.click())
    expect(tooltip()).not.toBeNull()
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })))
    expect(tooltip()).toBeNull()
    await act(async () => countdown.focus())
    expect(tooltip()).not.toBeNull()
    await act(async () => countdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(tooltip()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => countdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('cleans the reset tooltip on tab, identity and drawer changes', async () => {
    const quota = { key: 'shared-window', label: '5h', percent: 25, barPercent: 75, percentKind: 'used' as const, status: 'ok' as const, resetText: '2026-05-12T03:15:00-07:00' }
    const first: CredentialDetailSelection = { kind: 'credential', row: { ...credentialRow, displayQuotas: [quota] } }
    const second: CredentialDetailSelection = {
      kind: 'credential',
      row: { ...credentialRow, identity: { ...credentialRow.identity, id: 'other', identity: 'other-auth' }, displayQuotas: [{ ...quota, resetText: '2026-05-13T03:15:00-07:00' }] },
    }
    const countdown = () => document.querySelector<HTMLButtonElement>('[data-credential-overview-section="quota"] [data-quota-reset-countdown]')!
    const focusTooltip = async () => {
      const target = countdown()
      await act(async () => target.focus())
      const id = target.getAttribute('aria-describedby')!
      expect(document.getElementById(id)).not.toBeNull()
      return id
    }

    await renderDrawer({ selection: first, timeZone: 'Asia/Shanghai' })
    const firstId = await focusTooltip()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click())
    expect(document.getElementById(firstId)).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-credential-detail-tab="overview"]')!.click())
    const secondId = await focusTooltip()
    await renderDrawer({ selection: second, timeZone: 'Asia/Shanghai' })
    expect(document.getElementById(secondId)).toBeNull()
    expect(countdown().getAttribute('aria-label')).toBe('usage_stats.credentials_quota_resets_at:{"time":"05-13 18:15"}')
    const thirdId = await focusTooltip()
    await renderDrawer({ selection: second, timeZone: 'Asia/Shanghai', open: false })
    expect(document.getElementById(thirdId)).toBeNull()
  })

  it('closes the shared quota breakdown tooltip on Escape without closing the drawer and clears it on close', async () => {
    const quota = {
      key: 'billing.weekly', label: 'Weekly', scope: 'billing', percent: 16, barPercent: 84, percentKind: 'used' as const, status: 'ok' as const,
      usageBreakdown: [{ product: 'GrokBuild', usedPercent: 14 }, { product: 'GrokChat', usedPercent: 2 }],
    }
    const onClose = vi.fn()
    const selection: CredentialDetailSelection = { kind: 'credential', row: { ...credentialRow, displayQuotas: [quota] } }
    await renderDrawer({ onClose, selection })
    const infoButton = document.querySelector<HTMLButtonElement>('[data-credential-overview-section="quota"] [data-quota-key] button')!
    const tooltip = () => document.getElementById(infoButton.getAttribute('aria-describedby') ?? '')

    await act(async () => infoButton.focus())
    expect(tooltip()?.textContent).toContain('GrokBuild: 14%')
    await act(async () => infoButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(tooltip()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => infoButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(onClose).toHaveBeenCalledOnce()

    await act(async () => infoButton.click())
    const openedId = infoButton.getAttribute('aria-describedby')!
    expect(document.getElementById(openedId)).not.toBeNull()
    await renderDrawer({ onClose, selection, open: false })
    expect(document.getElementById(openedId)).toBeNull()
    expect(document.body.querySelector('[data-credential-overview-section="quota"]')).not.toBeNull()
  })

  it('retains the displayed model list inside a scrolled drawer while the next range loads', async () => {
    const pending = Promise.withResolvers<unknown>()
    const totals = { request_count: 1, input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 15, cost_usd: 1, unavailable_cost_count: 0, cost_available: true }
    fetchUsageIdentityModels.mockReset().mockResolvedValueOnce({ identity_id: 'credential-1', range: 'today', models: [{ ...totals, model: 'upstream' }], summary: totals }).mockReturnValueOnce(pending.promise)
    await renderDrawer({ selection: credentialSelection })
    const panel = document.body.querySelector<HTMLElement>('[data-credential-model-usage]')!
    const scroller = panel.closest<HTMLElement>('.modal-body')!
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 900))
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1900 },
      scrollTop: { configurable: true, writable: true, value: 900 },
    })
    const table = panel.querySelector('table')
    const quota = document.body.querySelector('[data-credential-overview-section="quota"]')!
    await act(async () => panel.querySelector<HTMLButtonElement>('[data-model-range="7d"]')!.click())
    expect(scroller.scrollTop).toBe(900)
    expect(panel.querySelector('table')).toBe(table)
    expect(panel.querySelector('tbody th')?.textContent).toBe('upstream')
    expect(panel.querySelector('[data-model-range="today"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(panel.querySelector('[data-model-range="7d"]')?.getAttribute('aria-busy')).toBe('true')
    expect(document.body.querySelector('[data-credential-overview-section="quota"]')).toBe(quota)
    await act(async () => pending.resolve({ identity_id: 'credential-1', range: '7d', models: [], summary: totals }))
    expect(panel.querySelector('[data-model-range="7d"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(panel.textContent).toContain('usage_stats.credentials_models_empty')
    expect(panel.style.minHeight).toBe('300px')
    expect(scroller.scrollTop).toBe(900)
  })

  it('retains only the native Antigravity quota group headings and their window usage', async () => {
    const base = { label: '5h', percent: 25, barPercent: 75, percentKind: 'used' as const, status: 'ok' as const, scope: 'quota_group', windowUsage: { tokens: '1.00M', cost: '$2.80' } }
    const displayQuotas = [
      { ...base, key: 'gemini-5h', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models' },
      { ...base, key: 'gemini-weekly', label: 'Weekly', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models' },
      { ...base, key: 'claude-5h', groupKey: 'antigravity-claude-and-gpt-models', groupLabel: 'Claude and GPT models' },
    ]
    await renderDrawer({ selection: { kind: 'credential', row: { ...credentialRow, displayQuotas } } })
    const quota = document.body.querySelector('[data-credential-overview-section="quota"]')!
    expect([...quota.querySelectorAll('[data-quota-group]')].map(group => group.getAttribute('data-quota-group'))).toEqual(['antigravity-gemini-models', 'antigravity-claude-and-gpt-models'])
    expect(quota.querySelectorAll('[data-quota-key]')).toHaveLength(3)
    expect(quota.textContent?.match(/Gemini Models/g)).toHaveLength(1)
    expect(quota.textContent?.match(/Claude and GPT models/g)).toHaveLength(1)
    expect(quota.textContent).toContain('1.00M')
    expect(quota.textContent).toContain('$2.80')
  })

  it('updates cached activity when the selected identity or its snapshot changes', async () => {
    await renderDrawer()
    const values = () => [...document.querySelectorAll('[data-credential-overview-section="activity"] [data-credential-activity-metric] strong')].map(node => node.textContent)
    expect(values()).toEqual(['10', '1', '42.50%'])
    const secondHealth = healthSnapshot(31, 4, 1_000, 661)
    const second: CredentialDetailSelection = { kind: 'ai-provider', row: withHealth(secondSelection.row, secondHealth) }
    await renderDrawer({ selection: second })
    expect(values()).toEqual(['35', '4', '66.10%'])
    const updatedHealth = healthSnapshot(50, 2, 400, 300)
    const updated: CredentialDetailSelection = { kind: 'ai-provider', row: withHealth(second.row, updatedHealth) }
    await renderDrawer({ selection: updated })
    expect(values()).toEqual(['52', '2', '75.00%'])
  })

  it('aborts model requests on identity change and close and discards late authorization errors', async () => {
    const old = Promise.withResolvers<unknown>()
    const next = Promise.withResolvers<unknown>()
    fetchUsageIdentityModels.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    const onAuthRequired = vi.fn()
    await renderDrawer({ onAuthRequired })
    const firstModelsSignal = fetchUsageIdentityModels.mock.calls[0][2] as AbortSignal
    await renderDrawer({ selection: secondSelection, onAuthRequired })
    expect(firstModelsSignal.aborted).toBe(true)
    const secondModelsSignal = fetchUsageIdentityModels.mock.calls[1][2] as AbortSignal
    await act(async () => old.reject(new ApiError('expired', 401)))
    expect(onAuthRequired).not.toHaveBeenCalled()
    await renderDrawer({ selection: secondSelection, open: false, onAuthRequired })
    expect(secondModelsSignal.aborted).toBe(true)
    await act(async () => next.reject(new ApiError('expired', 401)))
    expect(onAuthRequired).not.toHaveBeenCalled()
  })

  it('cancels a pending model range and cleans its tooltip when leaving the Overview tab', async () => {
    const pending = Promise.withResolvers<unknown>()
    const totals = { request_count: 1, input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 15, cost_usd: 1, unavailable_cost_count: 0, cost_available: true }
    const initial = { identity_id: 'provider-1', range: 'today', models: [{ ...totals, model: 'upstream' }], summary: totals }
    fetchUsageIdentityModels.mockReset().mockResolvedValueOnce(initial).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(initial)
    await renderDrawer()
    const target = document.body.querySelector<HTMLElement>('[data-token-breakdown]')!
    await act(async () => target.focus())
    expect(document.body.querySelector('[role="tooltip"]:not([aria-hidden])')).not.toBeNull()
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-model-range="7d"]')!.click())
    expect(document.body.querySelector('[role="tooltip"]:not([aria-hidden])')).toBeNull()
    const signal = fetchUsageIdentityModels.mock.calls[1][2] as AbortSignal
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click())
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve({ ...initial, range: '7d', models: [] }))
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="overview"]')!.click())
    expect(fetchUsageIdentityModels).toHaveBeenLastCalledWith('provider-1', 'today', expect.any(AbortSignal))
    expect(document.body.querySelector('[data-model-range="today"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.querySelector('[data-credential-model-usage] tbody th')?.textContent).toBe('upstream')
  })

  it('cleans an open model tooltip on close while preserving the drawer animation snapshot', async () => {
    const totals = { request_count: 1, input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 15, cost_usd: 1, unavailable_cost_count: 0, cost_available: true }
    fetchUsageIdentityModels.mockResolvedValue({ identity_id: 'provider-1', models: [{ ...totals, model: 'upstream' }], summary: totals })
    await renderDrawer()
    await act(async () => document.body.querySelector<HTMLElement>('[data-token-breakdown]')!.focus())
    expect(document.body.querySelector('[role="tooltip"]:not([aria-hidden])')).not.toBeNull()
    await renderDrawer({ open: false })
    expect(document.body.querySelector('[role="tooltip"]:not([aria-hidden])')).toBeNull()
    expect(document.body.querySelector('[data-credential-overview-section="cumulative"]')).not.toBeNull()
  })

  it.each([
    { label: 'success boundaries', successRate: 95, cacheReadRate: 90, expectedTones: ['success', 'success'] },
    { label: 'warning boundaries', successRate: 80, cacheReadRate: 80, expectedTones: ['warning', 'warning'] },
    { label: 'below warning boundaries', successRate: 79.99, cacheReadRate: 79.99, expectedTones: ['danger', 'danger'] },
    { label: 'missing rates', successRate: null, cacheReadRate: null, expectedTones: ['neutral', 'neutral'] },
  ])('uses the shared list thresholds for $label', async ({ successRate, cacheReadRate, expectedTones }) => {
    await renderDrawer({ selection: { kind: 'ai-provider', row: { ...row, successRate, cacheReadRate } } })

    const tones = [...document.body.querySelectorAll<HTMLElement>('[data-credential-detail-metric-tone]')]
      .map((metric) => metric.dataset.credentialDetailMetricTone)

    expect(tones).toEqual(expectedTones)
  })

  it('loads the dedicated latest-event list lazily and appends the next cursor page on scroll', async () => {
    await renderDrawer()

    expect(fetchUsageEvents).not.toHaveBeenCalled()
    const requestTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!
    await act(async () => {
      requestTab.click()
    })

    expect(fetchUsageEvents).toHaveBeenCalledWith(
      undefined,
      expect.any(AbortSignal),
      {
        authType: 2,
        cursorMode: true,
        pageSize: 50,
        source: 'auth-provider-1',
      },
    )
    expect(document.body.textContent).toContain('model-1')
    expect(document.body.querySelector('[data-credential-request-events-list="true"]')).not.toBeNull()

    const scroller = document.body.querySelector<HTMLElement>('[class*="scroller"]')!
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 1800 },
    })
    scroller.scrollTop = 1_300
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    })

    expect(fetchUsageEvents).toHaveBeenLastCalledWith(
      undefined,
      expect.any(AbortSignal),
      {
        authType: 2,
        cursor: 'cursor-1',
        cursorMode: true,
        pageSize: 50,
        source: 'auth-provider-1',
      },
    )
    expect(document.body.textContent).toContain('model-2')
  })

  it('keeps the same credential request rows visible while stored costs are busy', async () => {
    fetchUsageEvents.mockReset()
      .mockResolvedValueOnce(response('1'))
      .mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'))
    await renderDrawer()
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click())
    expect(document.body.textContent).toContain('model-1')
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="overview"]')!.click())
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click())
    expect(fetchUsageEvents).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('model-1')
    expect(document.body.textContent).toContain('usage_stats.costs_busy')
  })

  it('clears the previous credential request state before the drawer reopens', async () => {
    fetchUsageEvents.mockReset()
    fetchUsageEvents.mockResolvedValue(response('1'))
    await renderDrawer()
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click()
    })
    expect(document.body.textContent).toContain('model-1')

    await renderDrawer({ open: false })
    await renderDrawer({ selection: secondSelection })

    expect(document.body.textContent).toContain('Provider Two')
    expect(document.body.textContent).not.toContain('model-1')
    expect(document.body.querySelector('[data-credential-detail-tab="overview"]')?.getAttribute('aria-selected')).toBe('true')
    expect(fetchUsageEvents).toHaveBeenCalledTimes(1)
  })

  it('loads credential errors lazily by Keeper identity id', async () => {
    await renderDrawer()

    expect(fetchErrorEvents).not.toHaveBeenCalled()
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="errors"]')!.click()
    })

    expect(fetchErrorEvents).toHaveBeenCalledWith('provider-1', expect.any(AbortSignal), undefined, 50)
    expect(document.body.querySelector('[data-credential-error-event-id="error-1"]')).not.toBeNull()
    expect(document.body.textContent).toContain('error-model-error-1')
    expect(document.body.textContent).toContain('quota exceeded error-1')
    expect(document.body.textContent).toContain('usage_stats.credentials_error_next_retry')
    expect(document.body.textContent).toContain('usage_stats.credentials_error_model_next_retry')
    expect(document.body.textContent).not.toContain('usage_stats.credentials_error_auth_state')
    expect(document.body.textContent).not.toContain('usage_stats.credentials_error_quota')

    const scroller = document.body.querySelector<HTMLElement>('[data-credential-error-events-scroller="true"]')!
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 1800 },
    })
    scroller.scrollTop = 1_300
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    })

    expect(fetchErrorEvents).toHaveBeenLastCalledWith('provider-1', expect.any(AbortSignal), 'error-cursor-1', 50)
    expect(document.body.querySelector('[data-credential-error-event-id="error-2"]')).not.toBeNull()
  })

  it('uses roving focus and arrow keys for the detail tabs', async () => {
    fetchUsageEvents.mockReset()
    fetchUsageEvents.mockResolvedValue(response('1'))
    await renderDrawer()

    const overviewTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="overview"]')!
    const requestsTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!
    const errorsTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="errors"]')!
    expect(overviewTab.tabIndex).toBe(0)
    expect(requestsTab.tabIndex).toBe(-1)
    expect(errorsTab.tabIndex).toBe(-1)

    overviewTab.focus()
    await act(async () => {
      overviewTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(requestsTab)
    expect(requestsTab.getAttribute('aria-selected')).toBe('true')
    expect(overviewTab.tabIndex).toBe(-1)
    expect(requestsTab.tabIndex).toBe(0)

    await act(async () => {
      requestsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(errorsTab)
    expect(errorsTab.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      errorsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(document.activeElement).toBe(overviewTab)
    expect(overviewTab.getAttribute('aria-selected')).toBe('true')
  })

  it('pauses automatic cursor retries after a load-more failure', async () => {
    fetchUsageEvents.mockReset()
    fetchUsageEvents.mockResolvedValueOnce(response('1', 'cursor-1')).mockRejectedValueOnce(new Error('load more failed'))
    await renderDrawer()
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click()
    })

    const scroller = document.body.querySelector<HTMLElement>('[class*="scroller"]')!
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 1800 },
    })
    scroller.scrollTop = 1_300
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    })

    expect(fetchUsageEvents).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('load more failed')
  })

  it('offers an initial-load retry at the right side of the tab row', async () => {
    fetchUsageEvents.mockReset()
    fetchUsageEvents.mockRejectedValueOnce(new Error('initial load failed')).mockResolvedValueOnce(response('1'))
    await renderDrawer()
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click()
    })

    const tabBar = document.body.querySelector('[data-credential-detail-tab-bar]')
    const tabList = document.body.querySelector('[role="tablist"]')
    const retryButton = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-retry]')!
    expect(tabBar?.contains(retryButton)).toBe(true)
    expect(tabList?.contains(retryButton)).toBe(false)
    expect(retryButton.getAttribute('aria-label')).toBe('common.retry')
    expect(document.body.textContent).toContain('initial load failed')
    expect(document.body.textContent).not.toContain('usage_stats.request_events_empty_title')

    await act(async () => {
      retryButton.click()
    })

    expect(fetchUsageEvents).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('model-1')
    expect(document.body.querySelector('[data-credential-detail-retry]')).toBeNull()
  })

  it('does not keep the request-log modal mounted after the drawer closes', async () => {
    await renderDrawer({
      open: false,
      requestLogResponse: {
        event_id: '1',
        available: true,
        previewable: true,
        sections: [{ title: 'RAW LOG', content: 'request log content' }],
      },
    })

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.textContent).not.toContain('request log content')
  })

  it('enables quota history tab for Antigravity and xAI Credentials based on authoritative identity.type', async () => {
    const antigravitySelection: CredentialDetailSelection = {
      kind: 'credential',
      row: {
        ...credentialRow,
        identity: { ...credentialRow.identity, id: 'ag-cred', identity: 'ag-auth', type: 'antigravity', provider: 'antigravity' },
        displayName: 'Antigravity Credential',
        typeLabel: 'antigravity',
        providerLabel: 'antigravity',
      },
    }
    const xaiSelection: CredentialDetailSelection = {
      kind: 'credential',
      row: {
        ...credentialRow,
        identity: { ...credentialRow.identity, id: 'xai-cred', identity: 'xai-auth', type: 'xai', provider: 'xai' },
        displayName: 'xAI Credential',
        typeLabel: 'xai',
        providerLabel: 'xai',
      },
    }
    await renderDrawer({ selection: antigravitySelection })
    const agTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!
    expect(agTab).not.toBeNull()
    await act(async () => { agTab.click() })
    expect(fetchCodexQuotaHistory).toHaveBeenCalledWith('ag-auth', {}, expect.any(AbortSignal))

    await renderDrawer({ selection: xaiSelection })
    const xaiTab = document.body.querySelector<HTMLButtonElement>('[data-credential-detail-tab="quota-history"]')!
    expect(xaiTab).not.toBeNull()
    await act(async () => { xaiTab.click() })
    expect(fetchCodexQuotaHistory).toHaveBeenCalledWith('xai-auth', {}, expect.any(AbortSignal))

    // provider 为 antigravity 但 type 非支持渠道，或 AI Provider 身份均不得开启限额历史标签。
    await renderDrawer({
      selection: {
        kind: 'credential',
        row: { ...credentialRow, identity: { ...credentialRow.identity, id: 'mismatch', identity: 'mismatch-auth', type: 'gemini-cli', provider: 'antigravity' } },
      },
    })
    expect(document.body.querySelector('[data-credential-detail-tab="quota-history"]')).toBeNull()

    await renderDrawer({
      selection: {
        kind: 'ai-provider',
        row: { ...row, identity: { ...row.identity, id: 'ag-provider', type: 'antigravity', provider: 'antigravity' } },
      },
    })
    expect(document.body.querySelector('[data-credential-detail-tab="quota-history"]')).toBeNull()
  })
})
