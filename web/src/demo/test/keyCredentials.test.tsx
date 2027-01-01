// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoTransport, DEMO_API_KEY, DEMO_PASSWORD } from '../transport'
import { KeyCredentialsPage } from '@/pages/KeyCredentialsPage'
import '@/i18n'

vi.mock('@/features/key-viewer', () => ({
  KeyViewerShell: ({ children, onRefresh }: { children: ReactNode; onRefresh: () => void }) => <><button data-reload onClick={onRefresh} />{children}</>,
}))

describe('credential access in the API key viewer', () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  function viewer(canViewDetail: boolean, canRefreshQuota: boolean) {
    const demo = createDemoTransport(() => Date.parse('2026-11-13T12:00:00Z'))
    const configure = async (ids: string[]) => {
      const path = '/api/v1/usage/api-keys/key-1/credential-access'
      await demo.request('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ password: DEMO_PASSWORD }) })
      const { access: expected } = await (await demo.request(path)).json()
      const access = { identityIds: ids, canViewDetail, canRefreshQuota }
      const expectedAccounts = Object.fromEntries(ids.map(name => [name, { name }]))
      expect((await demo.request(path, { method: 'PUT', body: JSON.stringify({ access, expected, expectedAccounts }) })).status).toBe(204)
      await demo.request('/api/v1/auth/api-key-login', { method: 'POST', body: JSON.stringify({ apiKey: DEMO_API_KEY }) })
    }
    return { demo, configure }
  }

  it.each([[false, false], [true, false], [false, true], [true, true]])('loads cache without side effects, details=%s refresh=%s', async (canViewDetail, canRefreshQuota) => {
    const { demo, configure } = viewer(canViewDetail, canRefreshQuota)
    await configure(['codex-pro20', 'claude-pro'])
    window.history.replaceState(null, '', '/key-credentials?provider=codex')
    const calls: string[] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input))
      return demo.request(input, init)
    })
    const reload = vi.fn(async () => undefined)
    const logout = vi.fn()
    await act(async () => root.render(<KeyCredentialsPage reloadSession={reload} onNavigate={vi.fn()} onAuthRequired={logout} />))
    const card = container.querySelector('[data-credential-identity="codex-pro20"]')!
    expect(card).not.toBeNull()
    expect(container.querySelectorAll('[data-credential-card]')).toHaveLength(1)
    expect(calls.map(url => url.split('?')[0])).toEqual(['/api/v1/key-credentials/page', '/api/v1/key-credentials/quota/cache'])
    const detail = [...card.querySelectorAll('button')].find(button => button.textContent?.includes('***ro20'))
    expect(!!detail).toBe(canViewDetail)
    expect(!!card.querySelector('button[aria-label^="Refresh quota"]')).toBe(canRefreshQuota)
    expect(container.textContent).not.toContain('Update Quotas')
    expect(card.querySelector('[data-credential-status-toggle]')).toBeNull()
    if (detail) {
      await act(async () => detail.click())
      expect(document.querySelector('[data-credential-detail-tab="requests"]')).not.toBeNull()
      // happy-dom 不计算布局。模拟首屏已填满，避免列表自动加载全部分页。
      vi.spyOn(HTMLDivElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLDivElement) {
        return this.hasAttribute('data-credential-request-events-scroller')
          ? 4000
          : Reflect.get(HTMLElement.prototype, 'scrollHeight', this)
      })
      await act(async () => document.querySelector<HTMLButtonElement>('[data-credential-detail-tab="requests"]')!.click())
      expect(calls.filter(url => url.split('?')[0] === '/api/v1/key-credentials/codex-pro20/requests')).toHaveLength(1)
      expect(document.querySelector('[data-credential-request-events-scroller]')).not.toBeNull()
    }
    await configure([])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    expect(container.querySelector('[data-credential-card]')).toBeNull()
    expect(document.querySelector('[data-credential-detail-tab="requests"]')).toBeNull()
    expect(reload).toHaveBeenCalled()
    expect(logout).not.toHaveBeenCalled()
    expect(calls.every(url => url.startsWith('/api/v1/key-credentials/'))).toBe(true)
  })

  it('shows a failed single refresh in both the card and the drawer instead of the previous quota', async () => {
    const { demo, configure } = viewer(true, true)
    await configure(['codex-pro20', 'claude-pro'])
    const targets: string[][] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/quota/refresh')) targets.push(JSON.parse(String(init?.body)).auth_indexes)
      if (String(input).endsWith('/quota/refresh/codex-pro20')) return Promise.resolve(Response.json({ authIndex: 'codex-pro20', status: 'failed' }))
      return demo.request(input, init)
    })
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    const card = container.querySelector('[data-credential-identity="codex-pro20"]')!
    expect(card.textContent).toContain('68%')
    await act(async () => card.querySelector<HTMLButtonElement>('button[aria-label^="Refresh quota"]')!.click())
    expect(targets).toEqual([['codex-pro20']])
    expect(card.textContent).toContain('Quota refresh failed')
    await act(async () => [...card.querySelectorAll('button')].find(button => button.textContent?.includes('***ro20'))!.click())
    const quota = document.querySelector('[data-credential-overview-section="quota"]')!
    expect(quota.textContent).toContain('Quota refresh failed')
    expect(quota.textContent).not.toContain('68%')
  })

  it.each(['cards', 'list'])('keeps the single refresh button visible but disabled when reloading %s', async mode => {
    const { demo, configure } = viewer(false, true)
    await configure(['codex-pro20'])
    let finish!: () => void
    const delayed = new Promise<void>(resolve => { finish = resolve })
    let reloading = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (reloading && String(input).includes('/key-credentials/page')) await delayed
      return demo.request(input, init)
    })
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    if (mode === 'list') await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="List view"]')!.click())
    const refresh = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Refresh quota"]')
    expect(refresh()?.disabled).toBe(false)
    reloading = true
    await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    expect(refresh()?.disabled).toBe(true)
    await act(async () => finish())
    expect(refresh()?.disabled).toBe(false)
  })
})
