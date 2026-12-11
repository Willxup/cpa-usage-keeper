// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsageSubscriptionBilling } from '@/lib/types'
import { CredentialSubscriptionTimer, type SubscriptionRenewal } from '../CredentialSubscriptionTimer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params?.count === undefined ? key : `${key}:${params.count}`) }),
}))

const NOW = Date.parse('2027-01-07T12:00:00+08:00')
const billing = (overrides: Partial<UsageSubscriptionBilling> = {}): UsageSubscriptionBilling => ({
  auto_renew: false,
  interval: 'month',
  interval_count: 1,
  current_period_start: '2026-12-10T12:00:00+08:00',
  current_period_end: '2027-01-10T12:00:00+08:00',
  remind_at: '2027-01-03T12:00:00+08:00',
  urgent_at: '2027-01-07T12:00:00+08:00',
  last_renewed_at: null,
  last_renewed_by: null,
  ...overrides,
})
const renewal: SubscriptionRenewal = {
  expectedPeriodEnd: '2027-02-10T12:00:00+08:00',
  previous: { current_period_end: '2027-01-10T12:00:00+08:00', anchor_day: 10, last_renewed_at: null, last_renewed_by: null },
}

describe('CredentialSubscriptionTimer', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(NOW)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  const renewButton = () => container.querySelector<HTMLButtonElement>('[data-subscription-renew]')
  const undoButton = () => container.querySelector<HTMLButtonElement>('[data-subscription-undo]')
  const tone = () => container.querySelector('[data-subscription-tone]')?.getAttribute('data-subscription-tone')

  it('hides the renew button until the reminder window opens', async () => {
    const onRenew = vi.fn(async () => null)
    await act(async () => root.render(<CredentialSubscriptionTimer billing={billing({ remind_at: '2027-01-08T12:00:00+08:00', urgent_at: '2027-01-09T12:00:00+08:00' })} displayName="Auth" onRenew={onRenew} />))
    expect(tone()).toBe('ok')
    expect(renewButton()).toBeNull()

    // 进入提醒期后按钮出现，按钮文字直接写明续订的周期。
    await act(async () => root.render(<CredentialSubscriptionTimer billing={billing()} displayName="Auth" onRenew={onRenew} />))
    expect(tone()).toBe('urgent')
    expect(renewButton()?.textContent).toBe('usage_stats.credentials_subscription_billing_renew_button_month:1')
    expect(container.textContent).toContain('usage_stats.credentials_subscription_billing_remaining_days:3')
  })

  it('renews once while the request is pending, then undoes the renewal it is given', async () => {
    let resolveRenew!: (value: SubscriptionRenewal) => void
    const onRenew = vi.fn(() => new Promise<SubscriptionRenewal | null>((resolve) => { resolveRenew = resolve }))
    const onUndo = vi.fn(async () => undefined)
    await act(async () => root.render(<CredentialSubscriptionTimer billing={billing()} displayName="Auth" onRenew={onRenew} onUndo={onUndo} />))

    // 请求未返回时的第二次点击不会再续一个周期。
    await act(async () => {
      renewButton()!.click()
      renewButton()!.click()
    })
    expect(onRenew).toHaveBeenCalledTimes(1)
    // 进行中用 aria-disabled，按钮保持可聚焦。
    expect(renewButton()!.getAttribute('aria-disabled')).toBe('true')
    await act(async () => resolveRenew(renewal))

    // 撤销窗口由页面层保存，组件按传入的续订显示撤销。
    const renewed = billing({ current_period_end: renewal.expectedPeriodEnd, current_period_start: '2027-01-10T12:00:00+08:00', remind_at: '2027-02-03T12:00:00+08:00', urgent_at: '2027-02-07T12:00:00+08:00' })
    await act(async () => root.render(<CredentialSubscriptionTimer billing={renewed} displayName="Auth" renewal={renewal} onRenew={onRenew} onUndo={onUndo} />))
    expect(renewButton()).toBeNull()
    expect(undoButton()?.textContent).toBe('usage_stats.credentials_subscription_billing_undo')
    await act(async () => undoButton()!.click())
    expect(onUndo).toHaveBeenCalledWith(renewal)
  })

  it('switches one button between renew and undo so focus stays on it', async () => {
    const onRenew = vi.fn(async () => renewal)
    const onUndo = vi.fn(async () => undefined)
    const render = (value: UsageSubscriptionBilling, pending: SubscriptionRenewal | null) =>
      root.render(<CredentialSubscriptionTimer billing={value} displayName="Auth" renewal={pending} onRenew={onRenew} onUndo={onUndo} />)
    await act(async () => render(billing(), null))

    // 键盘用户按下续订后，同一个按钮变成“撤销”，焦点不会落回页面顶层。
    const button = renewButton()!
    button.focus()
    await act(async () => button.click())
    await act(async () => render(billing({ current_period_end: renewal.expectedPeriodEnd }), renewal))
    expect(undoButton()).toBe(button)
    expect(document.activeElement).toBe(button)

    await act(async () => button.click())
    expect(onUndo).toHaveBeenCalledWith(renewal)
    await act(async () => render(billing(), null))
    expect(renewButton()).toBe(button)
    expect(document.activeElement).toBe(button)
  })

  it('offers undo only while the given renewal matches the visible period end', async () => {
    const onUndo = vi.fn(async () => undefined)
    const render = (value: UsageSubscriptionBilling, pending: SubscriptionRenewal | null) =>
      root.render(<CredentialSubscriptionTimer billing={value} displayName="Auth" renewal={pending} onRenew={vi.fn(async () => null)} onUndo={onUndo} />)
    const renewed = billing({ current_period_end: renewal.expectedPeriodEnd })
    await act(async () => render(renewed, renewal))
    expect(undoButton()).not.toBeNull()

    // 其他标签页又改过到期时间时，撤销条件已失效。
    await act(async () => render(billing({ current_period_end: '2027-03-10T12:00:00+08:00' }), renewal))
    expect(undoButton()).toBeNull()
    // 页面层的撤销窗口结束后不再显示。
    await act(async () => render(renewed, null))
    expect(undoButton()).toBeNull()
  })

  it('never offers renewal for auto-renew or read-only credentials', async () => {
    const onRenew = vi.fn(async () => null)
    await act(async () => root.render(<CredentialSubscriptionTimer billing={billing({ auto_renew: true })} displayName="Auth" onRenew={onRenew} />))
    expect(tone()).toBe('auto')
    expect(renewButton()).toBeNull()
    expect(container.textContent).toContain('usage_stats.credentials_subscription_billing_renews_in_days:3')

    await act(async () => root.render(<CredentialSubscriptionTimer billing={billing({ current_period_end: '2027-01-06T12:00:00+08:00' })} displayName="Auth" readOnly onRenew={onRenew} />))
    expect(tone()).toBe('expired')
    expect(renewButton()).toBeNull()
  })
})
