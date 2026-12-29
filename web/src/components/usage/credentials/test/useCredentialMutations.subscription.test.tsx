// @vitest-environment happy-dom

import { act, useEffect } from 'react'
import { useNotificationStore } from '@/stores'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ApiError, renewUsageIdentitySubscriptionBilling, undoUsageIdentitySubscriptionBillingRenewal, updateUsageIdentitySubscriptionBilling } from '@/lib/api'
import type { UsageIdentity, UsageSubscriptionBilling } from '@/lib/types'
import { SUBSCRIPTION_RENEW_UNDO_WINDOW_MS } from '../CredentialSubscriptionTimer'
import { useCredentialMutations } from '../useCredentialMutations'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  renewUsageIdentitySubscriptionBilling: vi.fn(),
  undoUsageIdentitySubscriptionBillingRenewal: vi.fn(),
  updateUsageIdentitySubscriptionBilling: vi.fn(),
}))

const billing: UsageSubscriptionBilling = {
  auto_renew: false, interval: 'month', interval_count: 1,
  current_period_start: '2026-11-23T18:20:00+08:00', current_period_end: '2026-12-23T18:20:00+08:00',
  remind_at: '2026-12-16T18:20:00+08:00', urgent_at: '2026-12-20T18:20:00+08:00',
  last_renewed_at: null, last_renewed_by: null,
}
const identity = { id: '7', auth_type: 1, identity: 'auth-7', subscription_billing: billing } as UsageIdentity
const renewedIdentity = { ...identity, subscription_billing: { ...billing, current_period_end: '2027-01-23T18:20:00+08:00' } } as UsageIdentity
const previous = { current_period_end: billing.current_period_end, anchor_day: 23, last_renewed_at: null, last_renewed_by: null }

describe('useCredentialMutations subscription renewal', () => {
  let container: HTMLDivElement
  let root: Root
  const hookRef: { current: ReturnType<typeof useCredentialMutations> | null } = { current: null }
  const refreshCredentialPages = vi.fn(async () => undefined)
  const replaceUsageIdentity = vi.fn()
  const onAuthRequired = vi.fn()
  const lastToast = () => useNotificationStore.getState().toasts[0]
  const mutations = () => hookRef.current!

  function Harness({ targetRef }: { targetRef: typeof hookRef }) {
    const value = useCredentialMutations({ refreshCredentialPages, replaceUsageIdentity, onAuthRequired })
    useEffect(() => { targetRef.current = value })
    return null
  }

  beforeEach(async () => {
    useNotificationStore.getState().clear()
    container = document.createElement('div')
    root = createRoot(container)
    await act(async () => root.render(<Harness targetRef={hookRef} />))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.clearAllMocks()
  })

  it('renews against the visible period end, replaces the row and reloads the page', async () => {
    vi.mocked(renewUsageIdentitySubscriptionBilling).mockResolvedValue({ identity: renewedIdentity, undo: previous })

    const renewal = await mutations().renewCredentialSubscription(identity)

    expect(renewUsageIdentitySubscriptionBilling).toHaveBeenCalledWith('7', billing.current_period_end)
    expect(replaceUsageIdentity).toHaveBeenCalledWith(renewedIdentity)
    // 与编辑保存一致，写入后按当前页码、筛选和排序重新拉取。
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)
    expect(renewal).toEqual({ expectedPeriodEnd: '2027-01-23T18:20:00+08:00', previous })
  })

  it('keeps each renewal undoable for five seconds at page level', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      vi.mocked(renewUsageIdentitySubscriptionBilling).mockResolvedValue({ identity: renewedIdentity, undo: previous })
      vi.mocked(undoUsageIdentitySubscriptionBillingRenewal).mockResolvedValue(identity)
      let renewal: Awaited<ReturnType<ReturnType<typeof mutations>['renewCredentialSubscription']>> = null
      await act(async () => { renewal = await mutations().renewCredentialSubscription(identity) })
      // 撤销状态不依赖卡片或列表组件，切换视图后仍可从这里读到。
      expect(mutations().subscriptionRenewals['7']).toEqual(renewal)
      await act(async () => vi.advanceTimersByTime(SUBSCRIPTION_RENEW_UNDO_WINDOW_MS - 1))
      expect(mutations().subscriptionRenewals['7']).toEqual(renewal)
      await act(async () => vi.advanceTimersByTime(1))
      expect(mutations().subscriptionRenewals['7']).toBeUndefined()

      // 撤销同样结束窗口。
      await act(async () => { renewal = await mutations().renewCredentialSubscription(identity) })
      await act(async () => mutations().undoCredentialSubscriptionRenewal(renewedIdentity, renewal!))
      expect(mutations().subscriptionRenewals['7']).toBeUndefined()
      // 只有两次续订和一次撤销重新拉取，窗口到期本身不触发刷新。
      expect(refreshCredentialPages).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves editor changes against the expiry it was opened with and reloads on conflicts', async () => {
    const input = { auto_renew: true, interval: 'month' as const, interval_count: 1, current_period_end: '2026-12-23 18:20:00' }
    vi.mocked(updateUsageIdentitySubscriptionBilling).mockResolvedValueOnce(renewedIdentity)
    await mutations().saveCredentialField('credential', '7', 'auth-7', { field: 'subscription_billing', value: input, expectedPeriodEnd: billing.current_period_end })
    expect(updateUsageIdentitySubscriptionBilling).toHaveBeenCalledWith('7', input, billing.current_period_end)
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)

    // 他人已续订：保存被拒，列表重新拉取，错误交给编辑框提示。
    const conflict = new ApiError('subscription billing changed', 409, 'subscription_billing_conflict')
    vi.mocked(updateUsageIdentitySubscriptionBilling).mockRejectedValueOnce(conflict)
    await expect(mutations().saveCredentialField('credential', '7', 'auth-7', { field: 'subscription_billing', value: input, expectedPeriodEnd: billing.current_period_end })).rejects.toBe(conflict)
    expect(refreshCredentialPages).toHaveBeenCalledTimes(2)
  })

  it('refreshes stale rows on conflicts and keeps other failures local', async () => {
    vi.mocked(renewUsageIdentitySubscriptionBilling).mockRejectedValueOnce(new ApiError('subscription billing changed', 409, 'subscription_billing_conflict'))
    expect(await mutations().renewCredentialSubscription(identity)).toBeNull()
    expect(lastToast()).toMatchObject({ kind: 'error', message: i18n.t('usage_stats.credentials_subscription_billing_conflict') })
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)

    vi.mocked(renewUsageIdentitySubscriptionBilling).mockRejectedValueOnce(new ApiError('boom', 500))
    expect(await mutations().renewCredentialSubscription(identity)).toBeNull()
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: i18n.t('usage_stats.credentials_subscription_billing_renew_failed') }])
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)

    vi.mocked(renewUsageIdentitySubscriptionBilling).mockResolvedValueOnce({ identity: renewedIdentity, undo: previous })
    await act(async () => { await mutations().renewCredentialSubscription(identity) })
    expect(lastToast()).toBeUndefined()
  })

  it('replaces a failed status change with the result of the retry', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}, { status: 500 }))
    await act(async () => mutations().toggleCredentialStatus('7', 'auth-7', true))
    expect(lastToast()).toMatchObject({ kind: 'error', message: i18n.t('usage_stats.credentials_status_update_failed') })
    fetchMock.mockResolvedValueOnce(Response.json({ auth_index: 'auth-7', disabled: true }))
    await act(async () => mutations().toggleCredentialStatus('7', 'auth-7', true))
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'success', message: i18n.t('usage_stats.credentials_status_disable_success') }])
  })

  it('leaves an expired session to the sign-in page without a failure toast', async () => {
    vi.mocked(renewUsageIdentitySubscriptionBilling).mockRejectedValueOnce(new ApiError('unauthenticated', 401))
    expect(await mutations().renewCredentialSubscription(identity)).toBeNull()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}, { status: 401 }))
    await act(async () => mutations().toggleCredentialStatus('7', 'auth-7', true))
    expect(onAuthRequired).toHaveBeenCalledTimes(2)
    expect(lastToast()).toBeUndefined()
  })

  it('undoes with the stored snapshot and reports stale undo attempts', async () => {
    vi.mocked(undoUsageIdentitySubscriptionBillingRenewal).mockResolvedValueOnce(identity)
    const renewal = { expectedPeriodEnd: '2027-01-23T18:20:00+08:00', previous }
    await mutations().undoCredentialSubscriptionRenewal(renewedIdentity, renewal)
    expect(undoUsageIdentitySubscriptionBillingRenewal).toHaveBeenCalledWith('7', renewal.expectedPeriodEnd, previous)
    expect(replaceUsageIdentity).toHaveBeenCalledWith(identity)

    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)

    vi.mocked(undoUsageIdentitySubscriptionBillingRenewal).mockRejectedValueOnce(new ApiError('subscription billing changed', 409, 'subscription_billing_conflict'))
    await mutations().undoCredentialSubscriptionRenewal(renewedIdentity, renewal)
    expect(lastToast()).toMatchObject({ kind: 'error', message: i18n.t('usage_stats.credentials_subscription_billing_conflict') })
    expect(refreshCredentialPages).toHaveBeenCalledTimes(2)
  })
})
