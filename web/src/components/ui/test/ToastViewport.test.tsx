// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notify, useNotificationStore } from '@/stores/useNotificationStore'
import { ToastViewport } from '../ToastViewport'

vi.mock('react-i18next', () => {
  const t = (key: string) => key
  return {
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({ t }),
  }
})

describe('ToastViewport', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  const cards = () => [...container.querySelectorAll<HTMLElement>('[data-kind]')]
  const card = (text: string) => cards().find((item) => item.textContent?.includes(text))!
  const closeButton = (text: string) => card(text).querySelector<HTMLButtonElement>('[aria-label="common.close"]')!
  const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
  const show = (run: () => void) => act(async () => run())
  const setVisibility = (state: DocumentVisibilityState) => act(async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
    document.dispatchEvent(new Event('visibilitychange'))
  })

  beforeEach(async () => {
    vi.useFakeTimers()
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    useNotificationStore.getState().clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<ToastViewport />))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    window.history.replaceState(null, '', '/')
    useNotificationStore.getState().clear()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('keeps errors on screen longer than warnings and successes', async () => {
    await show(() => { notify.success('saved'); notify.warning('partly saved'); notify.error('failed') })
    await advance(3999)
    expect(cards()).toHaveLength(3)
    await advance(1)
    expect(cards().map((item) => item.dataset.kind)).toEqual(['error', 'warning'])
    await advance(2000)
    expect(cards().map((item) => item.dataset.kind)).toEqual(['error'])
    await advance(2000)
    expect(cards()).toHaveLength(0)
  })

  it('pauses every toast while one is hovered and gives it a moment after leaving', async () => {
    await show(() => { notify.success('first'); notify.success('second') })
    await advance(3900)
    await act(async () => { card('first').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    await advance(20_000)
    expect(cards()).toHaveLength(2)
    await act(async () => { card('first').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    await advance(999)
    expect(cards()).toHaveLength(2)
    await advance(1)
    expect(cards()).toHaveLength(0)
  })

  it('resumes the remaining toasts after the hovered one is closed', async () => {
    await show(() => { notify.success('first'); notify.success('second') })
    await act(async () => { card('first').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    await act(async () => closeButton('first').click())
    expect(cards()).toHaveLength(1)
    await advance(4000)
    expect(cards()).toHaveLength(0)
  })

  it('pauses while the page is hidden', async () => {
    await show(() => notify.error('failed'))
    await setVisibility('hidden')
    await advance(60_000)
    expect(cards()).toHaveLength(1)
    await setVisibility('visible')
    await advance(8000)
    expect(cards()).toHaveLength(0)
  })

  it('announces errors assertively and other results politely from persistent regions', async () => {
    const status = container.querySelector('[role="status"]')!
    const alert = container.querySelector('[role="alert"]')!
    await show(() => { notify.success('saved'); notify.error('failed') })
    expect(status.isConnected && alert.isConnected).toBe(true)
    expect(status.textContent).toBe('saved')
    expect(alert.textContent).toBe('failed')
    expect(cards().some((item) => item.hasAttribute('role'))).toBe(false)
  })

  it('runs the action once and closes the toast', async () => {
    const retry = vi.fn()
    await show(() => notify.error('failed', { action: { label: 'Retry', onClick: retry } }))
    await act(async () => card('failed').querySelector<HTMLButtonElement>('button')!.click())
    expect(retry).toHaveBeenCalledTimes(1)
    expect(cards()).toHaveLength(0)
  })

})
