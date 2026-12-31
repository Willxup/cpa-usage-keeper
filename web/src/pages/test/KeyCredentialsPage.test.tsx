// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeyCredentialsPage } from '../KeyCredentialsPage'
import '@/i18n'
import { useNotificationStore } from '@/stores'

vi.mock('@/features/key-viewer', () => ({
  KeyViewerShell: ({ children, status, onRefresh }: { children: ReactNode; status: ReactNode; onRefresh: () => void }) => <><button data-reload onClick={onRefresh} /><div data-status>{status}</div>{children}</>,
}))

const page = {
  identities: [{ id: '1', identity: 'file', displayName: 'Work', auth_type: 1, type: 'codex', disabled: true }],
  total_count: 1, total_pages: 1, type_counts: [], timezone: 'UTC',
}
const twoFiles = {
  ...page, total_count: 2,
  identities: [{ ...page.identities[0], id: '2', identity: 'second', displayName: 'Personal', disabled: false }, ...page.identities],
}

describe('shared credential list', () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    useNotificationStore.getState().clear()
  })
  const status = () => container.querySelector('[data-status]')!.textContent
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('keeps disabled icons read-only and clears old rows after a failed filter change', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="List view"]')!.click())
    expect(fetch.mock.calls[0][0]).not.toContain('sort=')
    expect(container.textContent).not.toContain('Sort')
    const icon = container.querySelector('[data-provider-brand-icon][aria-label="Work: Disabled"]')
    expect(icon).not.toBeNull()
    expect(icon!.closest('button')).toBeNull()
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(fetch.mock.calls.at(-1)?.[0]).toContain('active_only=true')
    expect(container.textContent).not.toContain('Work')
    expect(container.querySelector('[data-load-failure]')?.textContent).toContain('Unable to load credentials.')
    expect(container.textContent).not.toContain('No credentials on this page.')
    expect(status()).toBe('Refresh failed')
    expect(container.querySelector('[data-provider-brand-icon]')).toBeNull()
  })

  it('keeps the list and shows the shared status when the same query fails to refresh', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    const reload = () => act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    await reload()
    expect(container.textContent).toContain('Work')
    expect(status()).toBe('Refresh failed')
    await reload()
    expect(status()).toBe('')
  })

  it('distinguishes a blocked first quota read from a successful empty response', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(twoFiles))
      .mockResolvedValueOnce(Response.json({ code: 'costs_busy' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(twoFiles))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    expect(status()).toBe('Costs are updating')
    expect(container.textContent).not.toContain('No quota data')
    expect(container.textContent).toContain('Unavailable')
    expect(container.textContent).toContain('Personal')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    expect(status()).toBe('')
    expect(container.textContent).toContain('No quota data')
  })

  it('keeps loaded quota when costs are updating and drops that status with the old filter', async () => {
    const enabled = { ...page, identities: [{ ...page.identities[0], disabled: false }] }
    const quota = { id: 'file', quota: [{ key: 'rate_limit.primary_window', window: { seconds: 18000 }, usedPercent: 25 }] }
    const busy = () => Response.json({ code: 'costs_busy' }, { status: 503 })
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(enabled))
      .mockResolvedValueOnce(Response.json({ items: [{ auth_index: 'file', status: 'completed', quota }] }))
      .mockResolvedValueOnce(Response.json(enabled))
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    expect(container.textContent).toContain('75%')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    expect(container.textContent).toContain('75%')
    expect(status()).toBe('Costs are updating')

    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(container.querySelector('[data-load-failure]')).not.toBeNull()
    expect(status()).toBe('Refresh failed')
  })

  it('finishes a running quota refresh after the list fails to reload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const enabled = { ...page, canRefreshQuota: true, identities: [{ ...page.identities[0], disabled: false }] }
      let listFails = false, done = false
      vi.stubGlobal('fetch', vi.fn(async (input: string) => {
        if (input.includes('/key-credentials/page')) return listFails ? new Response(null, { status: 500 }) : Response.json(enabled)
        if (input.endsWith('/quota/cache')) return Response.json({ items: [] })
        if (input.endsWith('/quota/refresh')) return Response.json({ tasks: [{ authIndex: 'file' }], rejected: [] })
        return Response.json({ authIndex: 'file', status: done ? 'completed' : 'running' })
      }))
      await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
      const refresh = () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh quota for Work"]')
      await act(async () => refresh()!.click())
      expect(refresh()?.disabled ?? true).toBe(true)

      listFails = true
      await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
      done = true
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(refresh()?.disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reloads the remaining files on a cache 404 even after a cache failure', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(twoFiles))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json(twoFiles))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn().mockResolvedValue(undefined)} onNavigate={vi.fn()} />))
    expect(status()).toBe('Refresh failed')
    expect(container.textContent).toContain('Personal')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    expect(fetch.mock.calls.filter(([url]) => url.includes('/key-credentials/page'))).toHaveLength(3)
    expect(container.textContent).toContain('Work')
    expect(container.textContent).not.toContain('Personal')
  })

  it('reports a cached failure without dropping the file, even if a cache reload fails', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ items: [{ auth_index: 'file', status: 'failed' }] }))
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    expect(container.textContent).toContain('Quota refresh failed')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-reload]')!.click())
    expect(container.textContent).toContain('Work')
    expect(status()).toBe('Refresh failed')
  })

  it('keeps open credential details when a pending cache read fails', async () => {
    const cache = Promise.withResolvers<Response>()
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...page, canViewDetail: true }))
      .mockReturnValueOnce(cache.promise)
      .mockResolvedValueOnce(Response.json(page.identities[0]))
      .mockResolvedValueOnce(Response.json({ models: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    const detail = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Work'))!
    await act(async () => detail.click())
    expect(document.querySelector('[data-credential-detail-tab="overview"]')).not.toBeNull()
    await act(async () => cache.resolve(new Response(null, { status: 500 })))
    expect(status()).toBe('Refresh failed')
    expect(document.querySelector('[data-credential-detail-tab="overview"]')).not.toBeNull()
  })

  it('reloads the remaining files on a detail 404 after a cache failure', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...twoFiles, canViewDetail: true }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...page, canViewDetail: true }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn().mockResolvedValue(undefined)} onNavigate={vi.fn()} />))
    expect(status()).toBe('Refresh failed')
    const detail = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Personal'))!
    await act(async () => detail.click())
    expect(fetch.mock.calls[2][0]).toContain('/key-credentials/2')
    expect(fetch.mock.calls.filter(([url]) => url.includes('/key-credentials/page'))).toHaveLength(2)
    expect(container.textContent).toContain('Work')
    expect(container.textContent).not.toContain('Personal')
  })

  it.each([
    [500, 'Unable to load credential details.'],
    [503, 'Costs are updating'],
  ] as const)('keeps the list after a %s detail failure and reports it as a toast', async (status, message) => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...page, canViewDetail: true }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json(status === 503 ? { code: 'costs_busy' } : {}, { status }))
      .mockResolvedValueOnce(Response.json(page.identities[0]))
      .mockResolvedValueOnce(Response.json({ models: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    const detail = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Work'))!
    await act(async () => detail.click())
    expect(fetch.mock.calls.at(-1)?.[0]).toContain('/key-credentials/1')
    expect(container.textContent).toContain('Work')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: status === 503 ? 'info' : 'error', message: expect.stringContaining(message) }])
    expect(container.querySelector('[data-status]')!.textContent).toBe('')
    await act(async () => detail.click())
    expect(document.querySelector('[data-credential-detail-tab="overview"]')).not.toBeNull()
    expect(useNotificationStore.getState().toasts).toEqual([])
  })

  it('reloads the remaining files on a single quota refresh 404', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...twoFiles, canRefreshQuota: true }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...page, canRefreshQuota: true }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn().mockResolvedValue(undefined)} onNavigate={vi.fn()} />))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh quota for Personal"]')!.click())
    expect(fetch.mock.calls[2][0]).toContain('/key-credentials/quota/refresh')
    expect(fetch.mock.calls.filter(([url]) => url.includes('/key-credentials/page'))).toHaveLength(2)
    expect(container.textContent).toContain('Work')
    expect(container.textContent).not.toContain('Personal')
  })

  it('withholds unsupported single refresh even when the viewer can refresh other files', async () => {
    const identities = [
      { ...page.identities[0], quota_refresh_supported: true },
      { ...page.identities[0], id: '2', identity: 'second', displayName: 'Other', type: 'devin', quota_refresh_supported: false },
    ]
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...page, identities, total_count: 2, canRefreshQuota: true }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetch)
    await act(async () => root.render(<KeyCredentialsPage reloadSession={vi.fn()} onNavigate={vi.fn()} />))
    expect(container.textContent).toContain('Other')
    expect(container.querySelector('[aria-label="Refresh quota for Work"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Refresh quota for Other"]')).toBeNull()
    expect(JSON.parse(fetch.mock.calls[1][1].body).auth_indexes).toEqual(['file'])
  })

  it.each(['page', 'cache'])('reports cost updates during %s reads without rechecking permissions', async stage => {
    const fetch = vi.fn()
    if (stage === 'cache') fetch.mockResolvedValueOnce(Response.json(page))
    fetch.mockResolvedValueOnce(Response.json({ code: 'costs_busy' }, { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    const reloadSession = vi.fn()
    await act(async () => root.render(<KeyCredentialsPage reloadSession={reloadSession} onNavigate={vi.fn()} />))
    expect(status()).toBe('Costs are updating')
    expect(container.textContent).not.toContain('No credentials on this page.')
    expect(reloadSession).not.toHaveBeenCalled()
  })
})
