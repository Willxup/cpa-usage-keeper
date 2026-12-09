// @vitest-environment happy-dom

import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ApiError, renewUsageIdentitySubscriptionBilling, undoUsageIdentitySubscriptionBillingRenewal } from '@/lib/api'
import type { UsageIdentity, UsageSubscriptionBilling } from '@/lib/types'
import { useCredentialMutations } from '../useCredentialMutations'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  renewUsageIdentitySubscriptionBilling: vi.fn(),
  undoUsageIdentitySubscriptionBillingRenewal: vi.fn(),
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
  const onNotice = vi.fn()
  const mutations = () => hookRef.current!

  function Harness({ targetRef }: { targetRef: typeof hookRef }) {
    const value = useCredentialMutations({ refreshCredentialPages, replaceUsageIdentity, onNotice })
    useEffect(() => { targetRef.current = value })
    return null
  }

  beforeEach(async () => {
    container = document.createElement('div')
    root = createRoot(container)
    await act(async () => root.render(<Harness targetRef={hookRef} />))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.clearAllMocks()
  })

  it('renews against the visible period end and replaces only the row', async () => {
    vi.mocked(renewUsageIdentitySubscriptionBilling).mockResolvedValue({ identity: renewedIdentity, undo: previous })

    const renewal = await mutations().renewCredentialSubscription(identity)

    expect(renewUsageIdentitySubscriptionBilling).toHaveBeenCalledWith('7', billing.current_period_end)
    expect(replaceUsageIdentity).toHaveBeenCalledWith(renewedIdentity)
    expect(refreshCredentialPages).not.toHaveBeenCalled()
    expect(renewal).toEqual({ expectedPeriodEnd: '2027-01-23T18:20:00+08:00', previous })
  })

  it('refreshes stale rows on conflicts and keeps other failures local', async () => {
    vi.mocked(renewUsageIdentitySubscriptionBilling).mockRejectedValueOnce(new ApiError('subscription billing changed', 409, 'subscription_billing_conflict'))
    expect(await mutations().renewCredentialSubscription(identity)).toBeNull()
    expect(onNotice).toHaveBeenLastCalledWith('error', i18n.t('usage_stats.credentials_subscription_billing_conflict'))
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)

    vi.mocked(renewUsageIdentitySubscriptionBilling).mockRejectedValueOnce(new ApiError('boom', 500))
    expect(await mutations().renewCredentialSubscription(identity)).toBeNull()
    expect(onNotice).toHaveBeenLastCalledWith('error', i18n.t('usage_stats.credentials_subscription_billing_renew_failed'))
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)
  })

  it('undoes with the stored snapshot and reports stale undo attempts', async () => {
    vi.mocked(undoUsageIdentitySubscriptionBillingRenewal).mockResolvedValueOnce(identity)
    const renewal = { expectedPeriodEnd: '2027-01-23T18:20:00+08:00', previous }
    await mutations().undoCredentialSubscriptionRenewal(renewedIdentity, renewal)
    expect(undoUsageIdentitySubscriptionBillingRenewal).toHaveBeenCalledWith('7', renewal.expectedPeriodEnd, previous)
    expect(replaceUsageIdentity).toHaveBeenCalledWith(identity)

    vi.mocked(undoUsageIdentitySubscriptionBillingRenewal).mockRejectedValueOnce(new ApiError('subscription billing changed', 409, 'subscription_billing_conflict'))
    await mutations().undoCredentialSubscriptionRenewal(renewedIdentity, renewal)
    expect(onNotice).toHaveBeenLastCalledWith('error', i18n.t('usage_stats.credentials_subscription_billing_conflict'))
    expect(refreshCredentialPages).toHaveBeenCalledTimes(1)
  })
})
