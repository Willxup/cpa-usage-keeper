// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNotificationStore } from '../stores/useNotificationStore'
import { StartupGate } from '../StartupGate'
import i18n from '../i18n'
import { apiFetch } from '../lib/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const startup = vi.hoisted(() => ({ getStartupStatus: vi.fn() }))
vi.mock('../lib/startup', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/startup')>(),
  getStartupStatus: startup.getStartupStatus,
}))
vi.mock('../App', () => ({ default: () => <div data-business>Business page</div> }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const state = (phase: 'opening' | 'migrating' | 'failed' | 'ready', progress: { processed_count: number; total_count: number | null } | null = null) => ({
  phase, message: 'Public status', progress,
})

describe('StartupGate', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    vi.useFakeTimers()
    startup.getStartupStatus.mockReset()
    window.__APP_BASE_PATH__ = '/cpa'
    window.history.replaceState(null, '', '/cpa/analysis?embed=cpamc')
    await i18n.changeLanguage('en')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete window.__APP_BASE_PATH__
  })

  const render = async () => {
    await act(async () => root.render(<I18nextProvider i18n={i18n}><StartupGate /></I18nextProvider>))
  }

  const nextPoll = async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
  }

  it.each([
    ['/cpa/analysis?embed=cpamc', 'cpamc'],
    ['/cpa/analysis', null],
  ] as const)(
    'renders a silent checking shell while the initial probe is pending (%s) and mounts business directly on ready',
    async (url, expectedEmbed) => {
      window.history.replaceState(null, '', url)
      const pending = deferred<ReturnType<typeof state>>()
      startup.getStartupStatus.mockImplementationOnce(() => pending.promise)

      let startupMounted = false
      const observer = new MutationObserver(() => {
        if (container.querySelector('[data-keeper-page="startup"]')) startupMounted = true
      })
      observer.observe(container, { childList: true, subtree: true })

      try {
        await render()
        const frame = container.querySelector('.app-frame')
        expect(frame?.getAttribute('data-embed') ?? null).toBe(expectedEmbed)
        expect(container.querySelector('main.app-main > .app-checking[aria-busy="true"]')).not.toBeNull()
        expect(container.querySelector('footer.app-footer')).not.toBeNull()
        expect(container.querySelector('[data-keeper-page="startup"]')).toBeNull()
        expect(container.querySelector('[data-business]')).toBeNull()

        await act(async () => pending.resolve(state('ready')))
        expect(container.querySelector('[data-business]')).not.toBeNull()
        expect(container.querySelector('.app-checking')).toBeNull()
        expect(container.querySelector('[data-keeper-page="startup"]')).toBeNull()
        expect(startupMounted).toBe(false)
      } finally {
        observer.disconnect()
      }
    },
  )

  it.each(['opening', 'migrating', 'failed'] as const)(
    'transitions from the silent checking shell to the startup page when the initial probe resolves to %s',
    async (phase) => {
      const pending = deferred<ReturnType<typeof state>>()
      startup.getStartupStatus.mockImplementationOnce(() => pending.promise)

      await render()
      expect(container.querySelector('.app-checking[aria-busy="true"]')).not.toBeNull()
      expect(container.querySelector('[data-keeper-page="startup"]')).toBeNull()
      expect(container.querySelector('[data-business]')).toBeNull()

      await act(async () => pending.resolve(state(phase)))
      expect(container.querySelector('[data-keeper-page="startup"]')).not.toBeNull()
      expect(container.querySelector('[data-phase]')?.getAttribute('data-phase')).toBe(phase)
      expect(container.querySelector('.app-checking')).toBeNull()
      expect(container.querySelector('[data-business]')).toBeNull()
    },
  )

  it('transitions from the silent checking shell to the startup page on initial error and stays there across retries and polling', async () => {
    const initial = deferred<ReturnType<typeof state>>()
    const polled = deferred<ReturnType<typeof state>>()
    const retried = deferred<ReturnType<typeof state>>()
    startup.getStartupStatus
      .mockImplementationOnce(() => initial.promise)
      .mockImplementationOnce(() => polled.promise)
      .mockImplementationOnce(() => retried.promise)

    await render()
    expect(container.querySelector('.app-checking[aria-busy="true"]')).not.toBeNull()
    expect(container.querySelector('[data-keeper-page="startup"]')).toBeNull()
    expect(container.querySelector('[data-business]')).toBeNull()

    await act(async () => initial.reject(new Error('offline')))
    expect(container.querySelector('[data-keeper-page="startup"]')).not.toBeNull()
    expect(container.querySelector('.app-checking')).toBeNull()
    expect(container.textContent).not.toContain('Connection interrupted')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: expect.stringContaining('Connection interrupted') }])

    // 2.5s 轮询请求在途时保持启动页挂载，不回退到静默占位壳。
    await nextPoll()
    expect(startup.getStartupStatus).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-keeper-page="startup"]')).not.toBeNull()
    expect(container.querySelector('.app-checking')).toBeNull()

    // 点击重试请求在途时同样保持启动页挂载。
    await act(async () => container.querySelector<HTMLButtonElement>('[data-keeper-page="startup"] button.btn')!.click())
    expect(startup.getStartupStatus).toHaveBeenCalledTimes(3)
    expect(container.querySelector('[data-keeper-page="startup"]')).not.toBeNull()
    expect(container.querySelector('.app-checking')).toBeNull()

    await act(async () => retried.resolve(state('ready')))
    expect(container.querySelector('[data-business]')).not.toBeNull()
  })

  it('keeps business unmounted through opening, migration and failure, then enters ready', async () => {
    startup.getStartupStatus
      .mockResolvedValueOnce(state('opening'))
      .mockResolvedValueOnce(state('migrating', { processed_count: 7, total_count: null }))
      .mockResolvedValueOnce(state('failed'))
      .mockResolvedValueOnce(state('ready'))
    await render()
    expect(container.querySelector('[data-business]')).toBeNull()
    expect(container.textContent).toContain('Preparing Keeper')
    expect(container.textContent).not.toContain('To return to v1')
    expect(container.querySelector('.app-frame')?.getAttribute('data-embed')).toBe('cpamc')
    expect(window.location.pathname + window.location.search).toBe('/cpa/analysis?embed=cpamc')

    await nextPoll()
    expect(container.textContent).toContain('7 records processed')
    expect(container.textContent).not.toContain('To return to v1')
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
    await nextPoll()
    expect(container.textContent).toContain('Check the service logs')
    expect(container.textContent).toContain('If a v1-to-v2 upgrade failed')
    expect(container.textContent).toContain('separate WORK_DIR as app.db')
    expect(container.textContent).toContain('may continue receiving usage until stopped')
    expect(container.textContent).toContain('excludes all usage received after the backup point')
    expect(container.querySelector('[data-business]')).toBeNull()
    await nextPoll()
    expect(container.querySelector('[data-business]')).not.toBeNull()
    expect(startup.getStartupStatus).toHaveBeenCalledTimes(4)
    await nextPoll()
    expect(startup.getStartupStatus).toHaveBeenCalledTimes(4)
  })

  it('shows only a real ratio and translates the page', async () => {
    startup.getStartupStatus.mockResolvedValueOnce(state('migrating', { processed_count: 1, total_count: 4 }))
    await render()
    expect(container.textContent).toContain('1 of 4 records processed')
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25')
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(container.textContent).toContain('已处理 1 / 4 条记录')
  })

  it.each([
    ['zh', '如果是 v1 升级 v2 失败', '先停止 v2', '备份时点之后'],
    ['zh-TW', '如果是 v1 升級 v2 失敗', '先停止 v2', '備份時點之後'],
  ])('shows conditional rollback guidance in %s without changing retry', async (language, condition, stop, loss) => {
    await i18n.changeLanguage(language)
    startup.getStartupStatus.mockResolvedValueOnce(state('failed')).mockResolvedValueOnce(state('ready'))
    await render()
    for (const text of [condition, stop, loss, 'WORK_DIR', 'app.db']) {
      expect(container.textContent).toContain(text)
    }
    await act(async () => container.querySelector<HTMLButtonElement>('[data-keeper-page="startup"] button.btn')!.click())
    expect(container.querySelector('[data-business]')).not.toBeNull()
  })

  it.each(['migrating', 'failed'] as const)('notifies the CPAMC parent while still %s', async (phase) => {
    const postMessage = vi.fn()
    const ownParent = Object.getOwnPropertyDescriptor(window, 'parent')
    Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage } })
    try {
      startup.getStartupStatus.mockResolvedValueOnce(state(phase))
      await render()
      expect(container.querySelector('[data-business]')).toBeNull()
      expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'cpa-usage-keeper:ready' }, '*')
    } finally {
      if (ownParent) Object.defineProperty(window, 'parent', ownParent)
      else Reflect.deleteProperty(window, 'parent')
    }
  })

  it('keeps the last state during a network error and ignores older retry responses', async () => {
    const old = deferred<ReturnType<typeof state>>()
    const latest = deferred<ReturnType<typeof state>>()
    startup.getStartupStatus.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => old.promise)
      .mockImplementationOnce(() => latest.promise)
    await render()
    expect(container.textContent).not.toContain('Connection interrupted')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: expect.stringContaining('Connection interrupted') }])
    expect(container.querySelector('[data-business]')).toBeNull()

    await act(async () => container.querySelector<HTMLButtonElement>('[data-keeper-page="startup"] button.btn')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-keeper-page="startup"] button.btn')!.click())
    await act(async () => latest.resolve(state('ready')))
    expect(useNotificationStore.getState().toasts).toHaveLength(0)
    expect(container.querySelector('[data-business]')).not.toBeNull()
    await act(async () => old.resolve(state('migrating')))
    expect(container.querySelector('[data-business]')).not.toBeNull()
  })

  it('ignores a pending status response after unmount', async () => {
    const pending = deferred<ReturnType<typeof state>>()
    startup.getStartupStatus.mockImplementationOnce(() => pending.promise)
    await render()
    await act(async () => root.unmount())
    await act(async () => pending.resolve(state('ready')))
    expect(container.childElementCount).toBe(0)
    root = createRoot(container)
  })

  it('returns an existing business page to startup only for a current migration response', async () => {
    const old = deferred<Response>()
    const resumed = deferred<ReturnType<typeof state>>()
    startup.getStartupStatus.mockResolvedValueOnce(state('ready')).mockImplementationOnce(() => resumed.promise)
    await render()
    expect(container.querySelector('[data-business]')).not.toBeNull()

    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).endsWith('/old')
      ? old.promise
      : Promise.resolve(Response.json({ code: String(input).endsWith('/busy') ? 'costs_busy' : 'migration_in_progress' }, { status: 503 })))
    vi.stubGlobal('fetch', fetchMock)
    const oldRequest = apiFetch('/cpa/api/v1/old')
    await act(async () => { await apiFetch('/cpa/api/v1/busy') })
    expect(container.querySelector('[data-business]')).not.toBeNull()
    await act(async () => { await apiFetch('/cpa/api/v1/new') })
    expect(container.querySelector('[data-business]')).toBeNull()
    await act(async () => resumed.resolve(state('ready')))
    expect(container.querySelector('[data-business]')).not.toBeNull()
    await act(async () => old.resolve(Response.json({ code: 'migration_in_progress' }, { status: 503 })))
    await oldRequest
    expect(container.querySelector('[data-business]')).not.toBeNull()
  })
})
