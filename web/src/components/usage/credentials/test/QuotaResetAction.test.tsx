// @vitest-environment happy-dom

import { useNotificationStore } from '@/stores/useNotificationStore'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuotaResetAction } from '../quota/QuotaResetAction'
import type { UsageQuotaResetCreditsResponse, UsageQuotaResetResponse, UsageQuotaResetSelection } from '@/lib/types'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => `${key}:${params?.index ?? ''}`,
  }),
}))

describe('QuotaResetAction reset credit details', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    useNotificationStore.getState().clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const dialogElement = () => document.body.querySelector<HTMLElement>('[role="dialog"]')
  const confirmButton = () => document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-busy]')!
  const radios = () => Array.from(dialogElement()?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? [])

  const renderAction = async (
    fetchResetCredits: (authIndex: string, signal?: AbortSignal) => Promise<UsageQuotaResetCreditsResponse>,
    onConfirm: (selection?: UsageQuotaResetSelection) => Promise<UsageQuotaResetResponse | void> = async () => undefined,
  ) => {
    await act(async () => {
      root.render(
        <QuotaResetAction
          authIndex="codex-auth"
          resetCredits={2}
          disabled={false}
          loading={false}
          fetchResetCredits={fetchResetCredits}
          onConfirm={onConfirm}
        />,
      )
    })
    return container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  }

  const openAction = async (trigger: HTMLButtonElement) => {
    await act(async () => trigger.click())
  }

  const renderOpenAction = async (
    fetchResetCredits: (authIndex: string, signal?: AbortSignal) => Promise<UsageQuotaResetCreditsResponse>,
    onConfirm?: Parameters<typeof renderAction>[1],
  ) => {
    const trigger = await renderAction(fetchResetCredits, onConfirm)
    await openAction(trigger)
    return trigger
  }

  it('preselects the earliest expiry and redeems the chosen card only on confirmation', async () => {
    const request = Promise.withResolvers<UsageQuotaResetCreditsResponse>()
    const fetchResetCredits = vi.fn(() => request.promise)
    const redemption = Promise.withResolvers<UsageQuotaResetResponse>()
    const onConfirm = vi.fn(() => redemption.promise)
    const trigger = await renderAction(fetchResetCredits, onConfirm)
    expect(fetchResetCredits).not.toHaveBeenCalled()
    await openAction(trigger)
    expect(fetchResetCredits).toHaveBeenCalledExactlyOnceWith('codex-auth', expect.any(AbortSignal))

    expect(dialogElement()?.querySelector('[data-load-pending]')?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_loading')
    expect(confirmButton().disabled).toBe(true)

    await act(async () => {
      request.resolve({
        authIndex: 'codex-auth',
        availableCount: 2,
        credits: [
          { id: 'credit-2', status: 'available', expiresAt: '2026-07-19T18:00:00-07:00' },
          { id: 'credit-1', status: 'available', expiresAt: '2026-07-20T00:00:00Z' },
        ],
      })
      await request.promise
    })

    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_title')
    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_item:1')
    expect(dialogElement()?.textContent).toContain('2026-07-20 08:00:00')
    expect(confirmButton().disabled).toBe(false)
    expect(radios().find((radio) => radio.checked)?.value).toBe('credit-1')
    expect(onConfirm).not.toHaveBeenCalled()

    await act(async () => radios().find((radio) => radio.value === 'credit-2')!.click())
    expect(radios().find((radio) => radio.checked)?.value).toBe('credit-2')
    expect(onConfirm).not.toHaveBeenCalled()

    await act(async () => { confirmButton().click(); confirmButton().click() })
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ creditId: 'credit-2' })
    expect(confirmButton().disabled).toBe(true)
    expect(radios().every((radio) => radio.disabled)).toBe(true)
    await act(async () => redemption.resolve({ authIndex: 'codex-auth', code: 'reset' }))
    expect(dialogElement()).toBeNull()
  })

  it('reloads unavailable credits and requires a fresh selection before another reset', async () => {
    const first = { id: 'expired-credit', status: 'available', expiresAt: '2026-07-20T00:00:00Z' }
    const second = { id: 'remaining-credit', status: 'available', expiresAt: '2026-07-21T00:00:00Z' }
    const fetchResetCredits = vi.fn()
      .mockResolvedValueOnce({ authIndex: 'codex-auth', availableCount: 2, credits: [first, second] })
      .mockResolvedValueOnce({ authIndex: 'codex-auth', availableCount: 1, credits: [second] })
    const onConfirm = vi.fn()
      .mockResolvedValueOnce({ authIndex: 'codex-auth', code: 'no_credit' })
      .mockResolvedValueOnce({ authIndex: 'codex-auth', code: 'reset' })
    await renderOpenAction(fetchResetCredits, onConfirm)

    await act(async () => confirmButton().click())
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ creditId: first.id })
    expect(fetchResetCredits).toHaveBeenCalledTimes(2)
    expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_credit_unavailable')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expect.stringContaining('usage_stats.credentials_quota_reset_credit_unavailable') }])
    expect(radios().map((radio) => [radio.value, radio.checked])).toEqual([[second.id, false]])
    expect(confirmButton().disabled).toBe(true)

    await act(async () => radios()[0].click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await act(async () => confirmButton().click())
    expect(onConfirm).toHaveBeenNthCalledWith(2, { creditId: second.id })
    expect(dialogElement()).toBeNull()
  })

  it('keeps confirmation disabled when the live response reports no credits', async () => {
    await renderOpenAction(async () => ({ authIndex: 'codex-auth', availableCount: 0, credits: [] }))

    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_empty')
    expect(confirmButton().disabled).toBe(true)
  })

  it('falls back to available expiry rows when the live count is missing', async () => {
    await renderOpenAction(async () => ({
      authIndex: 'codex-auth',
      availableCount: null,
      credits: [{ id: 'credit-1', status: 'available', expiresAt: '2026-07-20T00:00:00Z' }],
    }))

    const dialog = dialogElement()
    expect(dialog?.textContent).toContain('1usage_stats.credentials_quota_reset_message_suffix')
    expect(dialog?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_empty')
    expect(confirmButton().disabled).toBe(false)
  })

  it('falls back to the cached count when both live count and expiry rows are missing', async () => {
    await renderOpenAction(async () => ({ authIndex: 'codex-auth', availableCount: null, credits: [] }))

    const dialog = dialogElement()
    expect(dialog?.textContent).toContain('2usage_stats.credentials_quota_reset_message_suffix')
    expect(dialog?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_fallback')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expect.stringContaining('usage_stats.credentials_quota_reset_expiry_fallback') }])
    expect(dialog?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_empty')
    expect(confirmButton().disabled).toBe(false)
  })

  it('allows confirmation with a warning when the count is positive but no expiry rows are returned', async () => {
    const onConfirm = vi.fn(async () => undefined)
    await renderOpenAction(async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] }), onConfirm)

    expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_fallback')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expect.stringContaining('usage_stats.credentials_quota_reset_expiry_fallback') }])
    expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_empty')
    expect(confirmButton().disabled).toBe(false)
    await act(async () => confirmButton().click())
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('shows available expiry rows with a warning when the response omits some details', async () => {
    await renderOpenAction(async () => ({
      authIndex: 'codex-auth',
      availableCount: 3,
      credits: [{ id: 'credit-1', status: 'available', expiresAt: '2026-07-20T00:00:00Z' }],
    }))

    expect(dialogElement()?.textContent).toContain('2026-07-20 08:00:00')
    expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_failed')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expect.stringContaining('usage_stats.credentials_quota_reset_expiry_failed') }])
    expect(confirmButton().disabled).toBe(false)
  })

  it('shows a non-blocking warning and falls back to the cached count after lookup failure', async () => {
    const request = Promise.withResolvers<UsageQuotaResetCreditsResponse>()
    await renderOpenAction(() => request.promise)

    await act(async () => {
      request.reject(new Error('lookup failed'))
    })

    expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_fallback')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expect.stringContaining('usage_stats.credentials_quota_reset_expiry_fallback') }])
    expect(confirmButton().disabled).toBe(false)
  })

  it('times out after five seconds, aborts the lookup, and allows fallback confirmation', async () => {
    vi.useFakeTimers()
    let lookupSignal: AbortSignal | undefined
    try {
      await renderOpenAction((_authIndex, signal) => {
        lookupSignal = signal
        return new Promise<UsageQuotaResetCreditsResponse>(() => undefined)
      })

      expect(lookupSignal?.aborted).toBe(false)
      expect(confirmButton().disabled).toBe(true)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })

      expect(lookupSignal?.aborted).toBe(true)
      expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_fallback')
      expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expect.stringContaining('usage_stats.credentials_quota_reset_expiry_fallback') }])
      expect(confirmButton().disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens above the trigger and limits its height near the viewport bottom', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1_000)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(950, 540, 30, 30))

    await renderOpenAction(async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] }))

    const dialog = dialogElement()
    expect(dialog?.style.top).toBe('')
    expect(dialog?.style.bottom).toBe('68px')
    expect(dialog?.style.maxHeight).toBe('360px')
  })

  it('clamps horizontal positioning so the 336px popover stays within narrow mobile viewports', async () => {
    const widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(640)
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(301, 200, 30, 30))

    const trigger = await renderOpenAction(async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] }))

    // 390px 视口下弹出宽 336px，right 上限应钳制在 42px（确保 left = 12px 不越界裁切）。
    expect(dialogElement()?.style.right).toBe('42px')

    // 更窄的 320px 视口下弹出宽缩至 296px，right 钳制在 12px（左右各保留 12px 安全边距）。
    widthSpy.mockReturnValue(320)
    rectSpy.mockReturnValue(new DOMRect(250, 200, 30, 30))
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(dialogElement()?.style.right).toBe('12px')
    expect(trigger).not.toBeNull()
  })

  it('focuses the dialog container on pointer open while keeping Tab/Shift+Tab entry into Cancel and Confirm', async () => {
    const trigger = await renderAction(async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] }))

    await act(async () => {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })

    const dialog = dialogElement()!
    const cancelButton = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button:not([aria-busy])')!
    const confirm = confirmButton()
    expect(document.activeElement).toBe(dialog)

    // 指针打开后按 Tab 直接进入取消按钮；从 dialog 容器按 Shift+Tab 则进入确认按钮。
    const tabFromDialog = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(tabFromDialog) })
    expect(tabFromDialog.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(cancelButton)

    dialog.focus()
    const shiftTabFromDialog = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(shiftTabFromDialog) })
    expect(shiftTabFromDialog.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(confirm)
  })

  it('portals the reset popover to document.body, stays open on inside pointerdown, and closes on outside pointerdown', async () => {
    const onConfirm = vi.fn(async () => undefined)
    await act(async () => {
      root.render(
        <QuotaResetAction
          authIndex="codex-auth"
          resetCredits={2}
          disabled={false}
          loading={false}
          fetchResetCredits={async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] })}
          onConfirm={onConfirm}
        />,
      )
    })
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    await openAction(trigger)

    const dialog = dialogElement()
    expect(dialog).not.toBeNull()
    expect(dialog?.parentElement).toBe(document.body)
    expect(container.contains(dialog)).toBe(false)

    // 点击挂到 document.body 的浮层内部时不得被 outside-click 提前关闭。
    const confirm = confirmButton()
    await act(async () => {
      confirm.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(dialogElement()).not.toBeNull()
    await act(async () => confirm.click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(dialogElement()).toBeNull()

    // 重新打开后点击外部区域正常关闭。
    await openAction(trigger)
    expect(dialogElement()).not.toBeNull()
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(dialogElement()).toBeNull()
  })

  it('moves focus into the portaled dialog on open, restores focus on Escape/Cancel/confirm, and avoids stealing focus on outside clicks', async () => {
    const onConfirm = vi.fn(async () => undefined)
    await act(async () => {
      root.render(
        <div>
          <QuotaResetAction
            authIndex="codex-auth"
            resetCredits={2}
            disabled={false}
            loading={false}
            fetchResetCredits={async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] })}
            onConfirm={onConfirm}
          />
          <button type="button" data-outside-action>Outside</button>
        </div>,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    const outsideButton = container.querySelector<HTMLButtonElement>('[data-outside-action]')!

    // 打开时焦点进入挂在 document.body 的 dialog 容器，且 aria-controls 指向该 dialog。
    trigger.focus()
    await openAction(trigger)
    const openedDialog = dialogElement()!
    expect(openedDialog).not.toBeNull()
    expect(trigger.getAttribute('aria-controls')).toBe(openedDialog.id)
    expect(openedDialog.contains(document.activeElement)).toBe(true)

    // 按 Escape 关闭后焦点归还触发按钮。
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(dialogElement()).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // 点击取消按钮关闭后焦点归还触发按钮。
    await openAction(trigger)
    const cancelButton = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button:not([aria-busy])')!
    cancelButton.focus()
    await act(async () => cancelButton.click())
    expect(dialogElement()).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // 点击确认完成后焦点归还触发按钮。
    await openAction(trigger)
    const confirm = confirmButton()
    confirm.focus()
    await act(async () => confirm.click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(dialogElement()).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // 点击外部可聚焦控件关闭时，焦点留在外部控件，不抢回触发按钮。
    await openAction(trigger)
    await act(async () => {
      outsideButton.focus()
      outsideButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(dialogElement()).toBeNull()
    expect(document.activeElement).toBe(outsideButton)
  })

  it('uses Keeper Button actions, focuses the first enabled control on open, and traps Tab/Shift+Tab inside the dialog', async () => {
    const request = Promise.withResolvers<UsageQuotaResetCreditsResponse>()
    await act(async () => {
      root.render(
        <div>
          <QuotaResetAction
            authIndex="codex-auth"
            resetCredits={2}
            disabled={false}
            loading={false}
            fetchResetCredits={() => request.promise}
            onConfirm={async () => undefined}
          />
          <button type="button" data-back-to-top>Back to top</button>
        </div>,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    const backToTop = container.querySelector<HTMLButtonElement>('[data-back-to-top]')!
    await openAction(trigger)

    const cancelButton = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button:not([aria-busy])')!
    const confirm = confirmButton()
    // 操作按钮均使用 Keeper Button 原语语义类，加载中首焦点落在可用的取消按钮上。
    expect(cancelButton.classList.contains('btn-secondary')).toBe(true)
    expect(cancelButton.classList.contains('btn-action')).toBe(true)
    expect(confirm.classList.contains('btn-primary')).toBe(true)
    expect(confirm.classList.contains('btn-action')).toBe(true)
    expect(document.activeElement).toBe(cancelButton)

    // 确认按钮尚不可用时，Tab 与 Shift+Tab 均将焦点留在取消按钮内不逃逸到外部控件。
    const loadingShiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(loadingShiftTab) })
    expect(loadingShiftTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(cancelButton)
    expect(document.activeElement).not.toBe(backToTop)

    await act(async () => {
      request.resolve({ authIndex: 'codex-auth', availableCount: 2, credits: [] })
      await request.promise
    })
    expect(confirm.disabled).toBe(false)

    // 双向边界循环：首控件 Shift+Tab 回到末控件，末控件 Tab 回到首控件。
    cancelButton.focus()
    const wrapBackward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(wrapBackward) })
    expect(wrapBackward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(confirm)

    const wrapForward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(wrapForward) })
    expect(wrapForward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(cancelButton)

    // 全部控件因提交中禁用时，焦点回退到 dialog 容器且 Tab/Shift+Tab 不逃逸。
    await act(async () => {
      root.render(
        <div>
          <QuotaResetAction
            authIndex="codex-auth"
            resetCredits={2}
            disabled={false}
            loading={true}
            fetchResetCredits={async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] })}
            onConfirm={async () => undefined}
          />
          <button type="button" data-back-to-top>Back to top</button>
        </div>,
      )
    })
    const busyDialog = dialogElement()!
    expect(confirmButton().querySelector('.loading-spinner')).not.toBeNull()
    const busyTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(busyTab) })
    expect(busyTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(busyDialog)
  })
})
