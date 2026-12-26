// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../Modal'

vi.mock('react-i18next', () => {
  const t = (key: string) => key
  return {
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({ t }),
  }
})

const componentsStyles = readFileSync(resolve(process.cwd(), 'src/styles/components.scss'), 'utf8')

describe('Modal', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.useFakeTimers()
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    document.body.style.cssText = ''
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function render(children: ReactNode) {
    await act(async () => root.render(children))
  }

  it('preserves a field focused before the deferred opening focus runs', async () => {
    await render(<Modal open onClose={vi.fn()}><input aria-label="Invalid price" /></Modal>)
    const input = document.body.querySelector<HTMLInputElement>('input')!
    // 固定先校验聚焦、后执行打开定时器，复现 CI 中被关闭按钮抢焦点的顺序。
    input.focus()
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(document.activeElement).toBe(input)
  })

  it('sets initial focus and restores the trigger after closing', async () => {
    const content = (open: boolean) => <>
      <button data-modal-trigger>Open</button>
      <Modal open={open} onClose={vi.fn()}>Content</Modal>
    </>
    await render(content(false))
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-modal-trigger]')!
    trigger.focus()
    await render(content(true))
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(document.activeElement).toBe(document.body.querySelector('.modal-close-floating'))

    await render(content(false))
    await act(async () => { vi.runAllTimers() })
    expect(document.activeElement).toBe(trigger)
  })

  it('pulls Tab back into the dialog after a disabled button drops focus to the page', async () => {
    await render(
      <>
        <a href="#page">Page link</a>
        <Modal open title="Import" onClose={vi.fn()}>
          <button data-first-action>Choose file</button>
          <button data-last-action>Submit</button>
        </Modal>
      </>,
    )
    await act(async () => { vi.runOnlyPendingTimers() })
    const submit = document.body.querySelector<HTMLButtonElement>('[data-last-action]')!
    // 提交中的按钮被禁用后浏览器会把焦点交还给 body。
    submit.focus()
    submit.blur()
    expect(document.activeElement).toBe(document.body)

    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(tab) })
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(document.body.querySelector('.modal-close-floating'))

    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(document.activeElement).toBe(document.body)
    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(shiftTab) })
    expect(shiftTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(submit)
  })

  it('returns Tab to the dialog from a toast instead of the page behind it', async () => {
    await render(
      <>
        <a href="#page">Page link</a>
        <Modal open title="Import" onClose={vi.fn()}><button data-last-action>Submit</button></Modal>
        <div data-toast-viewport><button data-toast-close>Close</button></div>
      </>,
    )
    await act(async () => { vi.runOnlyPendingTimers() })
    const toastButton = document.body.querySelector<HTMLButtonElement>('[data-toast-close]')!
    for (const [shiftKey, target] of [[false, '.modal-close-floating'], [true, '[data-last-action]']] as const) {
      toastButton.focus()
      const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
      await act(async () => { toastButton.dispatchEvent(tab) })
      expect(tab.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(document.body.querySelector(target))
    }
  })

  it('preserves nested field focus and restores its parent trigger on close', async () => {
    const content = (nestedOpen: boolean) => (
      <Modal open title="Parent" onClose={vi.fn()}>
        <button data-nested-trigger>Open nested</button>
        <Modal open={nestedOpen} title="Nested" onClose={vi.fn()}>
          <input aria-label="Nested price" />
        </Modal>
      </Modal>
    )
    await render(content(false))
    await act(async () => { vi.runOnlyPendingTimers() })
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-nested-trigger]')!
    trigger.focus()
    await render(content(true))
    const input = document.body.querySelector<HTMLInputElement>('input')!
    input.focus()
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(document.activeElement).toBe(input)

    await render(content(false))
    await act(async () => { vi.runAllTimers() })
    expect(document.activeElement).toBe(trigger)
  })

  it('renders a right-aligned full-height drawer while preserving dialog semantics', async () => {
    await render(
      <Modal open title="Credential" variant="drawer" width={840} onClose={() => undefined}>
        Detail
      </Modal>,
    )

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.classList.contains('modal-drawer')).toBe(true)
    expect(dialog.parentElement!.classList.contains('modal-overlay-drawer')).toBe(true)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
  })

  it('keeps the drawer flush with the viewport and scrolls only its body', () => {
    expect(componentsStyles).toMatch(/\.modal-overlay-drawer\s*\{[\s\S]*?align-items:\s*stretch;[\s\S]*?justify-content:\s*flex-end;[\s\S]*?padding:\s*0;/)
    expect(componentsStyles).toMatch(/\.modal-drawer\s*\{[\s\S]*?height:\s*100vh;[\s\S]*?max-height:\s*100vh;/)
    expect(componentsStyles).toMatch(/\.modal-drawer\s*\{[\s\S]*?\.modal-body\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?max-height:\s*none;/)
  })

  it('lets only the topmost nested modal handle Escape', async () => {
    const closeDrawer = vi.fn()
    const closeNested = vi.fn()
    await render(
      <Modal open title="Credential" variant="drawer" onClose={closeDrawer}>
        <Modal open title="Request log" onClose={closeNested}>Log</Modal>
      </Modal>,
    )

    const nestedDialog = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find((dialog) => dialog.querySelector('.modal-title')!.textContent === 'Request log')!
    nestedDialog.querySelector<HTMLButtonElement>('.modal-close-floating')!.focus()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(closeNested).toHaveBeenCalledTimes(1)
    expect(closeDrawer).not.toHaveBeenCalled()
  })

  it('leaves Escape to the input method while it is composing', async () => {
    const onClose = vi.fn()
    await render(<Modal open title="Access" onClose={onClose}><input aria-label="Search" /></Modal>)
    const input = document.body.querySelector<HTMLInputElement>('input')!
    input.focus()

    // Safari 先结束组合再派发按键，只剩 229 标记。
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...composing })
      await act(async () => { input.dispatchEvent(escape) })
      expect(escape.defaultPrevented).toBe(false)
    }
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('blocks overlay scrolling without changing body layout and restores the content scroll', async () => {
    container.className = 'content'
    container.scrollTop = 125
    const restoreScroll = vi.spyOn(container, 'scrollTo')
    const restoreWindowScroll = vi.spyOn(window, 'scrollTo')
    const scrollY = window.scrollY
    document.body.style.cssText = 'position: relative; width: 900px; overflow: auto;'
    const bodyStyle = document.body.style.cssText
    await render(<Modal open onClose={vi.fn()}>Scrollable content</Modal>)
    expect(document.body.style.cssText).toBe(bodyStyle)

    for (const type of ['wheel', 'touchmove']) {
      const overlayEvent = new Event(type, { bubbles: true, cancelable: true })
      document.body.querySelector('.modal-overlay')!.dispatchEvent(overlayEvent)
      expect(overlayEvent.defaultPrevented).toBe(true)
      const contentEvent = new Event(type, { bubbles: true, cancelable: true })
      document.body.querySelector('.modal-body')!.dispatchEvent(contentEvent)
      expect(contentEvent.defaultPrevented).toBe(false)
    }

    container.scrollTop = 0
    await render(null)
    expect(restoreScroll).toHaveBeenCalledWith({ top: 125, left: 0, behavior: 'auto' })
    expect(restoreWindowScroll).toHaveBeenCalledWith({ top: scrollY, left: 0, behavior: 'auto' })
    expect(document.body.style.cssText).toBe(bodyStyle)
  })

  it('notifies on overlay click immediately and keeps the last content until closing finishes', async () => {
    const onClose = vi.fn()
    await render(<Modal open title="Original" width={640} onClose={onClose}>Original body</Modal>)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    await act(async () => { dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => { dialog.parentElement!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)

    await render(<Modal open={false} title="Changed" width={320} onClose={onClose}>Changed body</Modal>)
    expect(dialog.textContent).toContain('Original body')
    expect(dialog.querySelector('.modal-title')!.textContent).toBe('Original')
    expect(dialog.style.width).toBe('640px')
    await act(async () => { vi.runAllTimers() })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('disables interaction during closing and respects reduced motion', () => {
    expect(componentsStyles).toMatch(/\.modal-overlay-closing[\s\S]*?\.modal[\s\S]*?pointer-events:\s*none;/)
    expect(componentsStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.modal-overlay-entering,[\s\S]*?\.modal-overlay-closing,[\s\S]*?\.modal-entering,[\s\S]*?\.modal-closing[\s\S]*?animation:\s*none;/)
    expect(componentsStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.modal-overlay-closing,[\s\S]*?\.modal-closing[\s\S]*?opacity:\s*0;/)
  })

  it('applies slot class hooks, bodyPadding, and hideCloseButton and preserves them during closing', async () => {
    const onClose = vi.fn()
    await render(
      <Modal
        open
        title="Custom slots"
        bodyPadding="flush"
        headerClassName="custom-header"
        bodyClassName="custom-body"
        footerClassName="custom-footer"
        hideCloseButton
        footer={<button type="button">Done</button>}
        onClose={onClose}
      >
        Slot content
      </Modal>,
    )

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector('.modal-close-floating')).toBeNull()
    expect(dialog.querySelector('.modal-header')!.classList.contains('custom-header')).toBe(true)
    expect(dialog.querySelector('.modal-body')!.classList.contains('modal-body-flush')).toBe(true)
    expect(dialog.querySelector('.modal-body')!.classList.contains('custom-body')).toBe(true)
    expect(dialog.querySelector('.modal-footer')!.classList.contains('custom-footer')).toBe(true)

    // Snapshot preserves slot classes and hidden close button while closing exit animation runs.
    await render(
      <Modal
        open={false}
        title="Next"
        bodyPadding="compact"
        headerClassName="changed-header"
        bodyClassName="changed-body"
        footerClassName="changed-footer"
        hideCloseButton={false}
        footer={<button type="button">Changed</button>}
        onClose={onClose}
      >
        Changed content
      </Modal>,
    )

    expect(dialog.querySelector('.modal-close-floating')).toBeNull()
    expect(dialog.querySelector('.modal-header')!.classList.contains('custom-header')).toBe(true)
    expect(dialog.querySelector('.modal-body')!.classList.contains('modal-body-flush')).toBe(true)
    expect(dialog.querySelector('.modal-body')!.classList.contains('custom-body')).toBe(true)
    expect(dialog.querySelector('.modal-footer')!.classList.contains('custom-footer')).toBe(true)

    await act(async () => { vi.runAllTimers() })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('defines compact and flush modal body padding helpers including mobile flush protection', () => {
    expect(componentsStyles).toMatch(/\.modal-body-flush\s*\{\s*padding:\s*0;\s*\}/)
    expect(componentsStyles).toMatch(/\.modal-body-compact\s*\{\s*padding:\s*\$spacing-md;\s*\}/)
    expect(componentsStyles).not.toMatch(/\.modal-body\.modal-body-flush\b/)
    expect(componentsStyles).toMatch(
      /@media\s*\(max-width:\s*\$breakpoint-mobile\)[\s\S]*\.modal-body\s*\{[\s\S]*\.modal-body-flush\s*\{\s*padding:\s*0;\s*\}/,
    )
  })
})
