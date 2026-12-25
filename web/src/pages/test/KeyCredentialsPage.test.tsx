// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeyCredentialsPage } from '../KeyCredentialsPage'
import '@/i18n'

vi.mock('@/features/key-viewer', () => ({
  KeyViewerShell: ({ children, onRefresh }: { children: ReactNode; onRefresh: () => void }) => <><button data-reload onClick={onRefresh} />{children}</>,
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
  })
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
    expect(container.textContent).toContain('Unable to load credentials. Please try again.')
    expect(container.querySelector('[data-provider-brand-icon]')).toBeNull()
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
    expect(container.textContent).toContain('Unable to load cached quota.')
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
    expect(container.textContent).toContain('Unable to load cached quota.')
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
    expect(container.textContent).toContain('Unable to load cached quota.')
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
    expect(container.textContent).toContain('Unable to load cached quota.')
    const detail = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Personal'))!
    await act(async () => detail.click())
    expect(fetch.mock.calls[2][0]).toContain('/key-credentials/2')
    expect(fetch.mock.calls.filter(([url]) => url.includes('/key-credentials/page'))).toHaveLength(2)
    expect(container.textContent).toContain('Work')
    expect(container.textContent).not.toContain('Personal')
  })

  it.each([
    [500, 'Unable to load credential details.'],
    [503, 'Cost statistics are being updated.'],
  ] as const)('keeps the list after a %s detail failure and clears only detail errors on retry', async (status, message) => {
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
    expect(container.textContent).toContain(message)
    await act(async () => detail.click())
    expect(document.querySelector('[data-credential-detail-tab="overview"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Unable to load credential details.')
    if (status === 503) expect(container.textContent).toContain(message)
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
    expect(container.textContent).toContain('Cost statistics are being updated.')
    expect(reloadSession).not.toHaveBeenCalled()
  })
})
