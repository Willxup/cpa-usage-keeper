// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ApiError } from '@/lib/api'
import { useNotificationStore, useUsageStatsStore } from '@/stores'

const api = vi.hoisted(() => ({
  fetchStatus: vi.fn(),
  fetchUsageOverview: vi.fn(),
  fetchUsageActivity: vi.fn(),
  fetchUsageOverviewComparisons: vi.fn(),
}))

vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  ...api,
  fetchVersion: async () => ({ version: 'test' }),
  fetchCpaApiKeyOptions: async () => ({ options: [] }),
}))
vi.mock('@/components/usage', async (original) => ({
  ...await original<typeof import('@/components/usage')>(),
  StatCards: ({ usage }: { usage: { usage: { total_requests: number } } | null }) => <div data-requests>{usage?.usage.total_requests ?? '—'}</div>,
  RecentActivityPanel: () => null,
}))
vi.mock('@/components/usage/UsageComparisonCharts', () => ({
  UsageComparisonCharts: ({ failed }: { failed?: boolean }) => <div data-comparison-failed={String(failed)} />,
}))

import { UsagePage } from '../UsagePage'

const overview = (requests: number) => ({
  timezone: 'UTC', usage: { total_requests: requests, success_count: requests, failure_count: 0, total_tokens: 10 },
})

describe('UsagePage refresh status', () => {
  let container: HTMLDivElement
  let root: Root
  const status = () => container.querySelector('[data-dashboard-status]')?.textContent ?? ''
  const refresh = () => act(async () => container.querySelector<HTMLButtonElement>('[data-dashboard-refresh]')!.click())
  // 页面回到前台会立即执行一次与定时器相同的自动刷新。
  const autoRefresh = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')) })

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    localStorage.clear()
    useUsageStatsStore.getState().clearUsageStats()
    useNotificationStore.getState().clear()
    window.history.replaceState(null, '', '/overview')
    api.fetchStatus.mockReset().mockResolvedValue({ timezone: 'UTC' })
    api.fetchUsageOverview.mockReset().mockResolvedValue(overview(1))
    api.fetchUsageActivity.mockReset().mockResolvedValue({ window: 'day' })
    api.fetchUsageOverviewComparisons.mockReset().mockResolvedValue({ models: [], api_keys: [], credentials: [], ai_providers: [] })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<UsagePage />))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it.each([['automatic', autoRefresh], ['manual', refresh]])('keeps data through a failed %s refresh and clears the status once it recovers', async (_kind, run) => {
    expect(status()).toBe('')
    api.fetchUsageOverview.mockRejectedValueOnce(new ApiError('raw upstream text', 500))
    await run()
    expect(status()).toBe('Refresh failed')
    expect(container.querySelector('[data-requests]')?.textContent).toBe('1')
    expect(container.textContent).not.toContain('raw upstream text')
    expect(useNotificationStore.getState().toasts).toEqual([])

    api.fetchUsageOverview.mockResolvedValueOnce(overview(2))
    await run()
    expect(container.querySelector('[data-requests]')?.textContent).toBe('2')
    expect(status()).toBe('')
    expect(container.textContent).not.toContain('raw upstream text')
  })

  it('notices a collector error and its recovery without reloading the page', async () => {
    await act(async () => root.unmount())
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      root = createRoot(container)
      await act(async () => root.render(<UsagePage />))
      expect(status()).toBe('')
      api.fetchStatus.mockResolvedValue({ timezone: 'UTC', last_error: 'redis: connection refused' })
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(status()).toBe('Data collection issue')
      api.fetchStatus.mockResolvedValue({ timezone: 'UTC' })
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(status()).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('explains the collector error on demand and lets page failures take precedence', async () => {
    api.fetchStatus.mockResolvedValue({ timezone: 'UTC', last_error: 'redis: connection refused' })
    await refresh()
    expect(status()).toBe('Data collection issue')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-dashboard-status] button')!.click())
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('redis: connection refused')

    api.fetchUsageOverview.mockRejectedValueOnce(new ApiError('raw upstream text', 500))
    await refresh()
    expect(status()).toBe('Refresh failed')

    api.fetchStatus.mockResolvedValue({ timezone: 'UTC' })
    await refresh()
    expect(status()).toBe('')
  })

  it('uses one refresh failure label for any source and keeps cost recalculation distinct', async () => {
    api.fetchUsageOverviewComparisons.mockRejectedValueOnce(new ApiError('raw upstream text', 500))
    await refresh()
    expect(status()).toBe('Refresh failed')

    api.fetchUsageOverview.mockRejectedValueOnce(new ApiError('busy', 503, 'costs_busy'))
    await refresh()
    expect(status()).toBe('Costs are updating')
  })
})
