// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuotaResetAction } from '../quota/QuotaResetAction'
import type { UsageQuotaResetCreditsResponse } from '@/lib/types'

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

  const renderAction = async (
    fetchResetCredits: (authIndex: string, signal?: AbortSignal) => Promise<UsageQuotaResetCreditsResponse>,
  ) => {
    await act(async () => {
      root.render(
        <QuotaResetAction
          authIndex="codex-auth"
          resetCredits={2}
          disabled={false}
          loading={false}
          fetchResetCredits={fetchResetCredits}
          onConfirm={async () => undefined}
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
  ) => {
    const trigger = await renderAction(fetchResetCredits)
    await openAction(trigger)
    return trigger
  }

  it('opens immediately, loads details, and gates confirmation until the request succeeds', async () => {
    const request = Promise.withResolvers<UsageQuotaResetCreditsResponse>()
    const fetchResetCredits = vi.fn(() => request.promise)
    const trigger = await renderAction(fetchResetCredits)
    expect(fetchResetCredits).not.toHaveBeenCalled()
    await openAction(trigger)
    expect(fetchResetCredits).toHaveBeenCalledExactlyOnceWith('codex-auth', expect.any(AbortSignal))

    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_loading')
    expect(confirmButton().disabled).toBe(true)

    await act(async () => {
      request.resolve({
        authIndex: 'codex-auth',
        availableCount: 2,
        credits: [
          { id: 'credit-1', status: 'available', expiresAt: '2026-07-20T00:00:00Z' },
          { id: 'credit-2', status: 'available', expiresAt: '2026-07-21T00:00:00Z' },
        ],
      })
      await request.promise
    })

    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_title')
    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_item:1')
    expect(dialogElement()?.textContent).toContain('2026-07-20 08:00:00')
    expect(confirmButton().disabled).toBe(false)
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
    expect(dialog?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_failed')
    expect(dialog?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_empty')
    expect(confirmButton().disabled).toBe(false)
  })

  it('allows confirmation with a warning when the count is positive but no expiry rows are returned', async () => {
    await renderOpenAction(async () => ({ authIndex: 'codex-auth', availableCount: 2, credits: [] }))

    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_failed')
    expect(dialogElement()?.textContent).not.toContain('usage_stats.credentials_quota_reset_expiry_empty')
    expect(confirmButton().disabled).toBe(false)
  })

  it('shows available expiry rows with a warning when the response omits some details', async () => {
    await renderOpenAction(async () => ({
      authIndex: 'codex-auth',
      availableCount: 3,
      credits: [{ id: 'credit-1', status: 'available', expiresAt: '2026-07-20T00:00:00Z' }],
    }))

    expect(dialogElement()?.textContent).toContain('2026-07-20 08:00:00')
    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_failed')
    expect(confirmButton().disabled).toBe(false)
  })

  it('shows a non-blocking warning and falls back to the cached count after lookup failure', async () => {
    const request = Promise.withResolvers<UsageQuotaResetCreditsResponse>()
    await renderOpenAction(() => request.promise)

    await act(async () => {
      request.reject(new Error('lookup failed'))
    })

    expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_failed')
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
      expect(dialogElement()?.textContent).toContain('usage_stats.credentials_quota_reset_expiry_failed')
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
})
