// @vitest-environment happy-dom

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ApiError } from '@/lib/api'
import { triggerHeaderRefresh } from '@/hooks/useHeaderRefresh'
import type { AnalysisLatencyDiagnostics, AnalysisResponse, SubscriptionQuotaAnalysisResponse } from '@/lib/types'

const api = vi.hoisted(() => ({
  fetchAnalysis: vi.fn(),
  fetchAnalysisLatency: vi.fn(),
  fetchAnalysisSubscriptionQuotas: vi.fn(),
  fetchKeyAnalysis: vi.fn(),
  fetchKeyAnalysisLatency: vi.fn(),
  fetchCpaApiKeyOptions: vi.fn(),
  fetchUsageOverview: vi.fn(),
  fetchUsageOverviewComparisons: vi.fn(),
  fetchUsageActivity: vi.fn(),
}))

vi.mock('react-chartjs-2', () => ({
  Bar: () => null,
  Chart: () => null,
  Doughnut: () => null,
  Line: () => null,
  Scatter: () => null,
}))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  ...api,
  fetchStatus: async () => ({ timezone: 'Asia/Shanghai' }),
  fetchVersion: async () => ({ version: 'test' }),
  fetchCpaApiKeySettings: async () => ({ items: [] }),
  fetchAuthSessions: async () => ({ sessions: [] }),
  fetchPricingModels: async () => ({ models: [], config_revision: 0 }),
  fetchPricingModelOptions: async () => ({ models: [] }),
  fetchCurrentPricingRecalculation: async () => null,
}))

import { UsagePage } from '../UsagePage'
import { KeyAnalysisPage } from '../KeyAnalysisPage'

const analysisPayload: AnalysisResponse = {
  granularity: 'hourly',
  timezone: 'Asia/Shanghai',
  token_usage: [],
  api_key_composition: [],
  model_composition: [],
  credentials_composition: [],
  ai_provider_composition: [],
  cost_summary: { total_cost_usd: 10, cost_available: true },
  model_efficiency: [],
  heatmap: { api_keys: [], api_key_labels: {}, models: [], cells: [] },
}

const latencyPayload: AnalysisLatencyDiagnostics = {
  supported: true,
  points: [],
  density: [],
  total_points: 0,
  sampled: false,
  p95_ttft_ms: 0,
  p95_latency_ms: 0,
  max_ttft_ms: 0,
  max_latency_ms: 0,
}

const quotaPayload = (displayName = 'codex-pro-main'): SubscriptionQuotaAnalysisResponse => ({
  generated_at: '2026-12-01T04:00:00Z',
  timezone: 'Asia/Shanghai',
  items: [{
    identity_id: '10',
    display_name: displayName,
    provider: 'codex',
    subscription: { provider: 'codex', plan: 'pro-20x' },
    pools: [{
      group_key: '',
      group_label: '',
      usage_ready: true,
      cost_stale: false,
      cost_incomplete: false,
      settled_points: 50,
      settled_tokens: 40_000_000,
      settled_cost_usd: 660,
      tokens_per_point: 800_000,
      cost_per_point_usd: 13.2,
      avg_used_percent: 62,
      current_used_percent: 15,
      cycles: [],
    }],
  }],
})

describe('UsagePage subscription quota analysis lifecycle', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    localStorage.clear()
    window.history.replaceState(null, '', '/analysis')
    api.fetchAnalysis.mockReset().mockResolvedValue(analysisPayload)
    api.fetchAnalysisLatency.mockReset().mockResolvedValue(latencyPayload)
    api.fetchAnalysisSubscriptionQuotas.mockReset().mockResolvedValue(quotaPayload())
    api.fetchKeyAnalysis.mockReset().mockResolvedValue(analysisPayload)
    api.fetchKeyAnalysisLatency.mockReset().mockResolvedValue(latencyPayload)
    api.fetchCpaApiKeyOptions.mockReset().mockResolvedValue({
      options: [{ id: '11', label: 'Key Alpha' }, { id: '22', label: 'Key Beta' }],
    })
    api.fetchUsageOverview.mockReset().mockReturnValue(new Promise(() => undefined))
    api.fetchUsageOverviewComparisons.mockReset().mockReturnValue(new Promise(() => undefined))
    api.fetchUsageActivity.mockReset().mockReturnValue(new Promise(() => undefined))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  const chooseOption = async (trigger: HTMLElement, label: string) => {
    await act(async () => trigger.click())
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((node) => node.textContent?.trim() === label)
    expect(option, `option "${label}" not found`).toBeDefined()
    await act(async () => option!.click())
  }

  const switchTimeRangeMode = async (mode: 'day' | 'today' | 'yesterday') => {
    const rangeTrigger = container.querySelector<HTMLButtonElement>('[data-time-range-trigger]')!
    await act(async () => rangeTrigger.click())
    const modeButton = document.querySelector<HTMLButtonElement>(`[data-time-range-mode="${mode}"]`)
    expect(modeButton, `time range mode "${mode}" not found`).not.toBeNull()
    await act(async () => modeButton!.click())
  }

  const switchTab = async (tabPath: '/overview' | '/analysis') => {
    const navTrigger = container.querySelector<HTMLButtonElement>('[data-dashboard-page-trigger]')!
    await act(async () => navTrigger.click())
    const tabLink = container.querySelector<HTMLAnchorElement>(`[data-dashboard-page-menu] a[href$="${tabPath}"]`)!
    expect(tabLink, `tab link "${tabPath}" not found`).not.toBeNull()
    await act(async () => tabLink.click())
  }

  it('loads subscription quotas concurrently on Analysis entry, ignores time-range and API Key filter changes, and reloads on manual refresh', async () => {
    await act(async () => root.render(<UsagePage />))

    expect(api.fetchAnalysis).toHaveBeenCalledTimes(1)
    expect(api.fetchAnalysisLatency).toHaveBeenCalledTimes(1)
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-subscription-quota-card="true"]')?.textContent).toContain('codex-pro-main')

    const initialSignal = api.fetchAnalysisSubscriptionQuotas.mock.calls[0][0] as AbortSignal
    expect(initialSignal.aborted).toBe(false)

    // 切换顶栏时间范围：主分析重拉，订阅限额不取消也不重拉
    await switchTimeRangeMode('day')
    expect(api.fetchAnalysis).toHaveBeenCalledTimes(2)
    expect(api.fetchAnalysisLatency).toHaveBeenCalledTimes(2)
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(1)
    expect(initialSignal.aborted).toBe(false)

    // 切换顶栏 API Key 筛选：主分析重拉，订阅限额依然不重拉
    const apiKeyTrigger = container.querySelector<HTMLButtonElement>('[data-dashboard-toolbar] button[aria-label^="API Key: "]')!
    await chooseOption(apiKeyTrigger, 'Key Alpha')
    expect(api.fetchAnalysis).toHaveBeenCalledTimes(3)
    expect(api.fetchAnalysisLatency).toHaveBeenCalledTimes(3)
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(1)

    // 手动刷新按钮：与主分析并发重拉
    api.fetchAnalysisSubscriptionQuotas.mockResolvedValueOnce(quotaPayload('codex-refreshed'))
    let refreshPromise!: Promise<void>
    await act(async () => {
      refreshPromise = triggerHeaderRefresh()
    })
    await act(async () => {
      await refreshPromise
    })
    expect(api.fetchAnalysis).toHaveBeenCalledTimes(4)
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-subscription-quota-card="true"]')?.textContent).toContain('codex-refreshed')
  })

  it('reloads subscription quotas when returning to Analysis after switching tabs, preserving cached rows during background refresh and clearing stale errors', async () => {
    await act(async () => root.render(<UsagePage />))
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-subscription-quota-card="true"]')?.textContent).toContain('codex-pro-main')

    // 先触发一次 503 costs_busy，保留既有数据并展示报错横幅
    api.fetchAnalysisSubscriptionQuotas.mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'))
    let refreshPromise!: Promise<void>
    await act(async () => {
      refreshPromise = triggerHeaderRefresh()
    })
    await act(async () => {
      await refreshPromise
    })
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-subscription-quota-card="true"]')?.textContent).toContain('Cost statistics are being updated')

    // 切到 Overview 再切回 Analysis：应重新请求，在途期间保留旧数据不闪白且先清除旧报错
    await switchTab('/overview')
    const returnRequest = Promise.withResolvers<SubscriptionQuotaAnalysisResponse>()
    api.fetchAnalysisSubscriptionQuotas.mockReturnValueOnce(returnRequest.promise)
    await switchTab('/analysis')

    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(3)
    const cardDuringReload = container.querySelector('[data-subscription-quota-card="true"]')!
    expect(cardDuringReload.textContent).toContain('codex-pro-main')
    expect(cardDuringReload.textContent).not.toContain('Loading...')
    expect(cardDuringReload.textContent).not.toContain('Cost statistics are being updated')

    await act(async () => {
      returnRequest.resolve(quotaPayload('codex-returned'))
      await returnRequest.promise
    })
    const cardAfterReload = container.querySelector('[data-subscription-quota-card="true"]')!
    expect(cardAfterReload.textContent).toContain('codex-returned')
    expect(cardAfterReload.textContent).not.toContain('Cost statistics are being updated')

    // 切回后在 Analysis 内调整顶栏时间范围与 API Key 筛选，仍不触发重拉
    await switchTimeRangeMode('day')
    const apiKeyTrigger = container.querySelector<HTMLButtonElement>('[data-dashboard-toolbar] button[aria-label^="API Key: "]')!
    await chooseOption(apiKeyTrigger, 'Key Alpha')
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(3)
  })

  it('preserves existing subscription quota data on 503 costs_busy during refresh and triggers onAuthRequired on 401', async () => {
    const onAuthRequired = vi.fn()
    await act(async () => root.render(<UsagePage onAuthRequired={onAuthRequired} />))
    expect(container.querySelector('[data-subscription-quota-card="true"]')?.textContent).toContain('codex-pro-main')

    api.fetchAnalysisSubscriptionQuotas.mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'))
    let refreshPromise!: Promise<void>
    await act(async () => {
      refreshPromise = triggerHeaderRefresh()
    })
    await act(async () => {
      await refreshPromise
    })

    const card = container.querySelector('[data-subscription-quota-card="true"]')!
    expect(card.textContent).toContain('codex-pro-main')
    expect(card.textContent).toContain('Cost statistics are being updated')
    expect(onAuthRequired).not.toHaveBeenCalled()

    api.fetchAnalysisSubscriptionQuotas.mockRejectedValueOnce(new ApiError('unauthorized', 401))
    await act(async () => {
      refreshPromise = triggerHeaderRefresh()
    })
    await act(async () => {
      await refreshPromise
    })
    expect(onAuthRequired).toHaveBeenCalledTimes(1)
  })

  it('aborts an in-flight subscription quota request when leaving Analysis or unmounting, without cancelling on filter changes', async () => {
    const pending = Promise.withResolvers<SubscriptionQuotaAnalysisResponse>()
    api.fetchAnalysisSubscriptionQuotas.mockReturnValueOnce(pending.promise)

    await act(async () => root.render(<UsagePage />))
    const signal = api.fetchAnalysisSubscriptionQuotas.mock.calls[0][0] as AbortSignal
    expect(signal.aborted).toBe(false)

    // 在途期间切换时间范围不应取消订阅限额请求
    await switchTimeRangeMode('day')
    expect(signal.aborted).toBe(false)
    expect(api.fetchAnalysisSubscriptionQuotas).toHaveBeenCalledTimes(1)

    // 离开 Analysis Tab 时立即中止在途请求
    await switchTab('/overview')
    expect(signal.aborted).toBe(true)

    // 卸载时也中止在途请求
    window.history.replaceState(null, '', '/analysis')
    const secondPending = Promise.withResolvers<SubscriptionQuotaAnalysisResponse>()
    api.fetchAnalysisSubscriptionQuotas.mockReturnValueOnce(secondPending.promise)
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => root.render(<UsagePage />))
    const secondSignal = api.fetchAnalysisSubscriptionQuotas.mock.calls[1][0] as AbortSignal
    expect(secondSignal.aborted).toBe(false)

    await act(async () => root.unmount())
    expect(secondSignal.aborted).toBe(true)
    root = createRoot(container)
  })

  it('does not request or render subscription quotas on KeyAnalysisPage', async () => {
    await act(async () => root.render(<KeyAnalysisPage onNavigate={() => {}} />))

    expect(api.fetchKeyAnalysis).toHaveBeenCalledTimes(1)
    expect(api.fetchAnalysisSubscriptionQuotas).not.toHaveBeenCalled()
    expect(container.querySelector('[data-subscription-quota-card="true"]')).toBeNull()
  })
})
