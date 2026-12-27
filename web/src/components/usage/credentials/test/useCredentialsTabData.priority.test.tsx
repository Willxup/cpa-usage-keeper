// @vitest-environment happy-dom

import { act, useEffect } from 'react'
import { useNotificationStore } from '@/stores'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCredentialsTabData } from '../useCredentialsTabData'
import i18n from '@/i18n'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

type TabData = ReturnType<typeof useCredentialsTabData>
let latest: TabData | null = null

function Harness({ onPrioritySaved }: { onPrioritySaved: () => void }) {
  const data = useCredentialsTabData({ enabledCredentials: true, enabledAiProviders: true, onPrioritySaved })
  useEffect(() => { latest = data }, [data])
  return null
}

describe('credential priority save data flow', () => {
  let container: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.spyOn>
  const toasts = () => useNotificationStore.getState().toasts
  const onPrioritySaved = vi.fn()

  beforeEach(() => {
    window.localStorage.clear()
    useNotificationStore.getState().clear()
    onPrioritySaved.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/priority')) return Response.json({ auth_index: 'idx/one', priority: -2 })
      return Response.json({ identities: [], total_count: 0, total_pages: 1, type_counts: [] })
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    latest = null
    fetchMock.mockRestore()
  })

  it('refreshes sorted pages after a priority PATCH and notifies the detail drawer', async () => {
    await act(async () => root.render(<Harness onPrioritySaved={onPrioritySaved} />))
    const beforePages = fetchMock.mock.calls.filter(([input]) => String(input).includes('/usage/identities/page')).length
    await act(async () => { await latest!.saveAiProviderPriority('local-id', 'idx/one', -2) })
    const patches = fetchMock.mock.calls.filter(([input, init]) => String(input).includes('/priority') && init?.method === 'PATCH')
    expect(patches).toHaveLength(1)
    expect(String(patches[0][0])).toContain('/ai-providers/idx%2Fone/priority')
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ priority: -2 })
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/usage/identities/page')).length).toBeGreaterThan(beforePages)
    expect(onPrioritySaved).toHaveBeenCalledTimes(1)
    expect(toasts()).toMatchObject([{ kind: 'success' }])
  })

  it('explains a stale target and refreshes the list', async () => {
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes('/priority')) return Response.json({ error: 'not found' }, { status: 404 })
      return Response.json({ identities: [], total_count: 0, total_pages: 1, type_counts: [] })
    })
    await act(async () => root.render(<Harness onPrioritySaved={onPrioritySaved} />))
    const beforePages = fetchMock.mock.calls.filter(([input]) => String(input).includes('/usage/identities/page')).length
    await act(async () => { await expect(latest!.saveCredentialPriority('local-id', 'stale', 3)).rejects.toThrow(i18n.t('usage_stats.credentials_priority_stale_target')) })
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/usage/identities/page')).length).toBeGreaterThan(beforePages)
    expect(onPrioritySaved).not.toHaveBeenCalled()
    // 浮层仍打开时由浮层说明原因，不同时弹出提示。
    expect(toasts()).toEqual([])
  })

  it.each([500, 502])('shows the general save error for priority HTTP %i', async (status) => {
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes('/priority')) return Response.json({ error: 'upstream failed' }, { status })
      return Response.json({ identities: [], total_count: 0, total_pages: 1, type_counts: [] })
    })
    await act(async () => root.render(<Harness onPrioritySaved={onPrioritySaved} />))
    await act(async () => { await expect(latest!.saveAiProviderPriority('local-id', 'idx/one', 3)).rejects.toThrow(i18n.t('usage_stats.credentials_priority_save_failed')) })
    expect(toasts()).toEqual([])
    expect(onPrioritySaved).not.toHaveBeenCalled()
  })

  it('shows a configuration conflict and leaves the saved state unchanged on HTTP 412', async () => {
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes('/priority')) return Response.json({ error: 'credential configuration changed' }, { status: 412 })
      return Response.json({ identities: [], total_count: 0, total_pages: 1, type_counts: [] })
    })
    await act(async () => root.render(<Harness onPrioritySaved={onPrioritySaved} />))
    const beforePages = fetchMock.mock.calls.filter(([input]) => String(input).includes('/usage/identities/page')).length
    await act(async () => { await expect(latest!.saveAiProviderPriority('local-id', 'idx/one', 3)).rejects.toThrow(i18n.t('usage_stats.credentials_config_changed')) })
    expect(toasts()).toEqual([])
    expect(onPrioritySaved).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/priority'))).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/usage/identities/page'))).toHaveLength(beforePages)
  })

  it('routes modal fields to their own endpoints and refreshes after each successful field', async () => {
    await act(async () => root.render(<Harness onPrioritySaved={onPrioritySaved} />))
    await act(async () => {
      await latest!.saveCredentialField('ai-provider', 'local-id', 'idx/one', { field: 'alias', value: 'Office' })
      await latest!.saveCredentialField('ai-provider', 'local-id', 'idx/one', { field: 'priority', value: 0 })
      await latest!.saveCredentialField('ai-provider', 'local-id', 'idx/one', { field: 'disabled', value: true })
    })
    const calls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')
    expect(calls.map(([url]) => String(url))).toEqual([
      '/api/v1/usage/identities/local-id', '/api/v1/ai-providers/idx%2Fone/priority', '/api/v1/ai-providers/idx%2Fone/status',
    ])
    expect(calls.map(([, init]) => JSON.parse(String(init!.body)))).toEqual([{ alias: 'Office' }, { priority: 0 }, { disabled: true }])
    expect(onPrioritySaved).toHaveBeenCalledTimes(3)
    expect(toasts()).toEqual([])
  })

})
