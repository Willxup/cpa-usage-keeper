// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ApiError } from '@/lib/api'
import { useNotificationStore } from '@/stores'

const api = vi.hoisted(() => ({
  fetchAuthSessions: vi.fn(),
  fetchCpaApiKeySettings: vi.fn(),
  updateCpaApiKeyAlias: vi.fn(),
  updateAuthSessionAlias: vi.fn(),
  revokeAuthSession: vi.fn(),
  fetchUpdateCheck: vi.fn(),
}))

vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  ...api,
  fetchStatus: async () => ({ timezone: 'UTC' }),
  fetchVersion: async () => ({ version: 'test', updateCheckEnabled: true }),
  fetchCpaApiKeyOptions: async () => ({ options: [] }),
  fetchAvailableModels: async () => ({ data: [] }),
  fetchPricingModels: async () => ({ models: [], config_revision: 1 }),
  fetchPricingModelOptions: async () => ({ models: [] }),
  fetchCurrentPricingRecalculation: async () => null,
}))

import { UsagePage } from '../UsagePage'

const failure = () => new ApiError('raw upstream text', 500)
const sessions = { items: [
  { id: 'mine', kind: 'admin', alias: 'Laptop', current: true },
  { id: 'other', kind: 'admin', alias: 'Desktop', current: false },
] }
const apiKeys = { items: [{ id: '1', keyAlias: 'Team', displayKey: 'sk-1***', sourceType: 'native', accessProvider: '' }], hideApiKeyPlaintext: false }

describe('UsagePage settings feedback', () => {
  let container: HTMLDivElement
  let root: Root
  const toasts = () => useNotificationStore.getState().toasts
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].filter((node) => node.textContent)
  const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click())
  const editAlias = async (index: number, value: string) => {
    const label = index === 0 ? 'Edit session alias' : 'Edit alias'
    await click(container.querySelector(`button[aria-label="${label}"]`))
    const input = document.activeElement as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    localStorage.clear()
    useNotificationStore.getState().clear()
    window.history.replaceState(null, '', '/settings')
    api.fetchAuthSessions.mockReset().mockResolvedValue(sessions)
    api.fetchCpaApiKeySettings.mockReset().mockResolvedValue(apiKeys)
    for (const write of [api.updateCpaApiKeyAlias, api.updateAuthSessionAlias, api.revokeAuthSession]) write.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<UsagePage />))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it.each([
    ['session alias', 0, api.updateAuthSessionAlias],
    ['API key alias', 1, api.updateCpaApiKeyAlias],
  ] as const)('reports a failed %s once at the top and preserves the draft', async (_name, index, write) => {
    write.mockRejectedValueOnce(failure())
    await editAlias(index, 'Renamed')
    expect(write).toHaveBeenCalledTimes(1)
    expect(alerts()).toHaveLength(0)
    expect(toasts()).toMatchObject([{ kind: 'error' }])
    expect([...container.querySelectorAll('input')].some(input => input.value === 'Renamed')).toBe(true)
    expect(toasts()[0].message).not.toContain('raw upstream text')
    expect(container.textContent).not.toContain('raw upstream text')
  })

  it('still reports a failed alias after the user has left the page', async () => {
    const save = Promise.withResolvers<never>()
    api.updateCpaApiKeyAlias.mockReturnValueOnce(save.promise)
    await editAlias(1, 'Renamed')
    await click(container.querySelector('a[href^="/models"]'))
    expect(container.textContent).not.toContain('Laptop')
    await act(async () => save.reject(failure()))
    expect(toasts()).toMatchObject([{ kind: 'error' }])
  })

  it('keeps the sign-out dialog open under the toast and closes it after a successful retry', async () => {
    const dialog = () => document.querySelector('[role="dialog"]')
    const confirm = () => [...dialog()!.querySelectorAll('button')].at(-1)
    await click(container.querySelector('button[aria-label="Sign out this session"]'))
    api.revokeAuthSession.mockRejectedValueOnce(failure())
    await click(confirm())
    expect(alerts()).toHaveLength(0)
    expect(dialog()).not.toBeNull()
    expect(toasts()).toMatchObject([{ kind: 'error' }])

    api.revokeAuthSession.mockResolvedValueOnce(undefined)
    await click(confirm())
    expect(api.revokeAuthSession).toHaveBeenCalledTimes(2)
    expect(toasts()).toMatchObject([{ kind: 'success' }])
  })

  it('replaces a failed update check with the result of the retry', async () => {
    api.fetchUpdateCheck.mockRejectedValueOnce(failure()).mockResolvedValueOnce({ canCompare: true, updateAvailable: false })
    const check = async () => {
      if (!container.querySelector('[role="menuitem"]')) await click(container.querySelector('header [aria-haspopup="menu"]'))
      await click([...container.querySelectorAll('button[role="menuitem"]')].find((item) => item.textContent === i18n.t('usage_stats.check_updates')))
    }
    await check()
    expect(toasts()).toMatchObject([{ kind: 'error', message: i18n.t('usage_stats.update_check_failed') }])
    await check()
    expect(toasts()).toMatchObject([{ kind: 'info', message: i18n.t('usage_stats.update_check_latest') }])
    expect(toasts()).toHaveLength(1)
  })

  it('keeps both lists when a refresh fails and reports a failed first load once in the toolbar', async () => {
    api.fetchAuthSessions.mockRejectedValueOnce(failure())
    api.fetchCpaApiKeySettings.mockRejectedValueOnce(failure())
    await click(container.querySelector('[data-dashboard-refresh]'))
    expect(container.textContent).toContain('Laptop')
    expect(container.textContent).toContain('Team')
    const keyCount = () => [...container.querySelectorAll('.keeper-card-title')].find(title => title.textContent === 'API Key Settings')?.nextElementSibling
    expect(keyCount()?.textContent).toBe('1')
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed')

    api.fetchAuthSessions.mockRejectedValue(failure())
    api.fetchCpaApiKeySettings.mockRejectedValue(failure())
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => root.render(<UsagePage />))
    expect([...container.querySelectorAll('[data-load-failure]')].map((node) => node.textContent)).toEqual(['Unable to load sessions.', 'Unable to load API keys.'])
    expect(container.querySelector('[data-dashboard-status]')?.textContent).toBe('Refresh failed')
    expect(keyCount()).toBeNull()
    expect(container.textContent).not.toContain('Retry')
  })
})
