// @vitest-environment happy-dom

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionsResponseFixture } from '@/components/usage/test/requestSessionsFixture'
import i18n from '@/i18n'
import type { UsageEventsImportResponse, UsageEventsResponse } from '@/lib/types'
import { requestEventsBaselinePage, requestEventsLiveReady } from './requestEventsLiveFixture'

const api = vi.hoisted(() => ({
  fetchCpaApiKeyOptions: vi.fn(),
  fetchCpaApiKeys: vi.fn(),
  fetchUsageIdentities: vi.fn(),
  fetchUsageEvents: vi.fn(),
  fetchUsageSessions: vi.fn(),
  fetchUsageEventModelFilterOptions: vi.fn(),
  fetchUsageEventSourceFilterOptions: vi.fn(),
  openUsageEventsLive: vi.fn(),
  importUsageEvents: vi.fn(),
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
  fetchStatus: async () => ({ timezone: 'UTC' }),
  fetchVersion: async () => ({ version: 'test', updateCheckEnabled: false }),
}))

import { useNotificationStore } from '@/stores/useNotificationStore'
import { UsagePage } from '../UsagePage'

const makeEventsPage = (totalCount: number, model: string, id: string): UsageEventsResponse => ({
  events: [{
    id,
    timestamp: '2026-09-07T01:00:00Z',
    model,
    source: 'Team source',
    failed: false,
    latency_ms: 100,
    tokens: {
      input_tokens: 10,
      output_tokens: 20,
      reasoning_tokens: 0,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      total_tokens: 30,
    },
  }],
  total_count: totalCount,
  page: 1,
  page_size: 50,
  total_pages: 1,
  has_more: true,
  next_cursor: `cursor-${id}`,
})

// 导入必须选择凭证与 API 密钥，这里选择夹具里唯一的选项。
async function selectImportTarget(): Promise<void> {
  for (const selector of ['[data-import-identity]', '[data-import-api-key]']) {
    await act(async () => document.querySelector<HTMLElement>(selector)!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click())
  }
}

function selectInputFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file],
  })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('UsagePage request events import flow', () => {
  let container: HTMLDivElement
  let root: Root

  async function switchView(name: 'Sessions' | 'Details') {
    const buttons = container.querySelectorAll<HTMLButtonElement>('[data-request-events-view-switch] button')
    const button = Array.from(buttons).find((item) => item.textContent === name)!
    await act(async () => button.click())
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    localStorage.clear()
    window.history.replaceState(null, '', '/request-events')
    localStorage.setItem('cli-proxy-usage-time-range-v1', '24h')

    api.fetchCpaApiKeyOptions.mockReset().mockResolvedValue({ options: [{ id: '11', label: 'Prod Key' }] })
    api.fetchCpaApiKeys.mockReset().mockResolvedValue({ items: [{
      id: '11', label: 'Prod Key', sourceType: 'native', accessProvider: '', keyAlias: 'Prod Key', displayKey: 'sk-*********000011', lastSyncedAt: null,
    }] })
    api.fetchUsageIdentities.mockReset().mockResolvedValue({ identities: [{ id: '7', name: 'Team source', identity: 'team-7', auth_type: 1 }] })
    api.fetchUsageEventModelFilterOptions.mockReset().mockResolvedValue({ models: ['gpt-5'] })
    api.fetchUsageEventSourceFilterOptions.mockReset().mockResolvedValue({ sources: [{ value: 'source-1', label: 'Team source' }] })
    api.fetchUsageEvents.mockReset().mockResolvedValue(requestEventsBaselinePage(makeEventsPage(2, 'gpt-5', '101'), 'live-1'))
    api.fetchUsageSessions.mockReset().mockResolvedValue(sessionsResponseFixture(0, 1, 2))
    api.openUsageEventsLive.mockReset().mockImplementation(async (_range, _options, signal) => requestEventsLiveReady(signal))
    api.importUsageEvents.mockReset()

    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('refreshes details on import and reloads sessions from the first page only when reopened', async () => {
    await act(async () => root.render(<UsagePage />))
    await switchView('Sessions')
    await switchView('Details')

    // 模拟用户向下滚动进入阅读模式。
    const scroller = container.querySelector<HTMLDivElement>('[data-loaded-row-count]')!
    await act(async () => {
      scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 200 }))
      scroller.scrollTop = 240
      scroller.dispatchEvent(new Event('scroll'))
    })
    expect(scroller.scrollTop).toBe(240)

    const eventsCallsBefore = api.fetchUsageEvents.mock.calls.length
    const modelFilterCallsBefore = api.fetchUsageEventModelFilterOptions.mock.calls.length
    const sourceFilterCallsBefore = api.fetchUsageEventSourceFilterOptions.mock.calls.length
    const liveCallsBefore = api.openUsageEventsLive.mock.calls.length

    api.importUsageEvents.mockResolvedValueOnce({
      total_rows: 5,
      imported_count: 5,
      skipped_count: 0,
      skipped_rows: [],
    } satisfies UsageEventsImportResponse)
    api.fetchUsageEventModelFilterOptions.mockResolvedValueOnce({ models: ['gpt-5', 'claude-opus'] })
    api.fetchUsageEvents.mockResolvedValueOnce(requestEventsBaselinePage(makeEventsPage(7, 'claude-opus', '205'), 'live-2'))

    await act(async () => container.querySelector<HTMLButtonElement>('[data-request-events-import-trigger]')!.click())
    await selectImportTarget()
    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'events.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())
    expect(document.querySelector('[data-import-sync-notice]')).toBeNull()
    expect(useNotificationStore.getState().toasts[0]?.message).toBe('Import complete. Stats will update shortly')

    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-close]')!.click())

    const resetScroller = container.querySelector<HTMLDivElement>('[data-loaded-row-count]')!
    expect(resetScroller.scrollTop).toBe(0)
    expect(api.fetchUsageEventModelFilterOptions).toHaveBeenCalledTimes(modelFilterCallsBefore + 1)
    expect(api.fetchUsageEventSourceFilterOptions).toHaveBeenCalledTimes(sourceFilterCallsBefore + 1)
    expect(api.fetchUsageEvents).toHaveBeenCalledTimes(eventsCallsBefore + 1)
    expect(api.fetchUsageEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: '24h' }),
      expect.any(AbortSignal),
      expect.objectContaining({ includeLive: true, cursor: undefined }),
    )
    expect(api.openUsageEventsLive).toHaveBeenCalledTimes(liveCallsBefore + 1)
    expect(api.openUsageEventsLive).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: '24h' }),
      expect.objectContaining({ liveCursor: 'live-2', cursor: undefined }),
      expect.any(AbortSignal),
    )
    expect(container.textContent).toContain('7 total events')
    expect(api.fetchUsageSessions).toHaveBeenCalledTimes(1)
    api.fetchUsageSessions.mockResolvedValueOnce(sessionsResponseFixture(0, 2, 2))
    await switchView('Sessions')
    expect(api.fetchUsageSessions).toHaveBeenCalledTimes(2)
    expect(api.fetchUsageSessions.mock.lastCall![1].cursor).toBeUndefined()
    expect(container.querySelectorAll('[data-request-sessions-card] tbody tr')).toHaveLength(2)
  })

  it('keeps details and cached sessions when an import adds no rows', async () => {
    await act(async () => root.render(<UsagePage />))
    await switchView('Sessions')
    await switchView('Details')

    const eventsCallsBefore = api.fetchUsageEvents.mock.calls.length
    const modelFilterCallsBefore = api.fetchUsageEventModelFilterOptions.mock.calls.length

    api.importUsageEvents.mockResolvedValueOnce({
      total_rows: 2,
      imported_count: 0,
      skipped_count: 2,
      skipped_rows: [{ row: 2, reason: 'duplicate' }, { row: 3, reason: 'duplicate' }],
    })

    await act(async () => container.querySelector<HTMLButtonElement>('[data-request-events-import-trigger]')!.click())
    await selectImportTarget()
    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'dups.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())
    expect(document.querySelector('[data-import-sync-notice]')).toBeNull()

    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-close]')!.click())

    expect(api.fetchUsageEvents).toHaveBeenCalledTimes(eventsCallsBefore)
    expect(api.fetchUsageEventModelFilterOptions).toHaveBeenCalledTimes(modelFilterCallsBefore)
    await switchView('Sessions')
    expect(api.fetchUsageSessions).toHaveBeenCalledTimes(1)
  })
})
