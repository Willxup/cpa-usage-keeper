import { describe, expect, it } from 'vitest'
import type { UsageSubscriptionBilling } from '@/lib/types'
import {
  addSubscriptionBillingCycleToWallClock,
  buildSubscriptionBillingView,
  subscriptionBillingNowWallClock,
  subscriptionBillingRemainingKey,
  subscriptionBillingWallClock,
} from '../credentialSubscriptionBilling'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const end = Date.parse('2027-01-10T12:00:00+08:00')

// 月周期：本期 31 天，提醒期 7 天，紧急期 3 天；时间点和后端返回一致。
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

describe('buildSubscriptionBillingView', () => {
  it.each([
    ['ok', end - 7 * DAY - 1, false],
    ['remind', end - 7 * DAY, true],
    ['urgent', end - 3 * DAY, true],
    ['expired', end, true],
  ] as const)('uses the backend reminder points for the %s tone', (tone, nowMs, showInlineRenew) => {
    const view = buildSubscriptionBillingView(billing(), nowMs)!
    expect(view.tone).toBe(tone)
    expect(view.showInlineRenew).toBe(showInlineRenew)
  })

  it('keeps auto-renew neutral and never offers the inline renew button', () => {
    const view = buildSubscriptionBillingView(billing({ auto_renew: true }), end - HOUR)!
    expect(view.tone).toBe('auto')
    expect(view.showInlineRenew).toBe(false)
    expect(subscriptionBillingRemainingKey(view.remaining, true)).toBe('usage_stats.credentials_subscription_billing_renews_in_hours')
  })

  it('measures progress against the current cycle and caps prepaid periods at full', () => {
    expect(buildSubscriptionBillingView(billing(), end - 3.1 * DAY)!.progress).toBeCloseTo(0.1, 2)
    expect(buildSubscriptionBillingView(billing(), end + DAY)!.progress).toBe(0)
    // 连续续订两次后剩余超过一个周期，进度条保持满格，文字仍显示真实天数。
    const prepaid = buildSubscriptionBillingView(billing(), end - 40 * DAY)!
    expect(prepaid.progress).toBe(1)
    expect(prepaid.remaining).toEqual({ kind: 'days', count: 40 })
  })

  it('rounds remaining days down, short periods up to whole hours, and elapsed time down', () => {
    expect(buildSubscriptionBillingView(billing(), end - (5 * DAY + 3 * HOUR + 10 * 60_000))!).toMatchObject({
      remaining: { kind: 'days', count: 5 },
      remainingParts: { days: 5, hours: 3 },
    })
    // 最后一天只用向上取整的小时数，抽屉不再显示“0 天 0 小时”。
    expect(buildSubscriptionBillingView(billing(), end - 25 * 60_000)!).toMatchObject({ remaining: { kind: 'hours', count: 1 }, remainingParts: null })
    expect(buildSubscriptionBillingView(billing(), end - (DAY - 1))!).toMatchObject({ remaining: { kind: 'hours', count: 24 }, remainingParts: null })
    expect(buildSubscriptionBillingView(billing(), end - DAY)!.remainingParts).toEqual({ days: 1, hours: 0 })
    expect(buildSubscriptionBillingView(billing(), end + 30 * 60_000)!.remaining).toEqual({ kind: 'expired-hours', count: 1 })
    expect(buildSubscriptionBillingView(billing(), end + 3 * DAY + 5 * HOUR)!).toMatchObject({
      remaining: { kind: 'expired-days', count: 3 },
      remainingParts: null,
    })
  })

  it('ignores malformed periods instead of drawing a misleading bar', () => {
    expect(buildSubscriptionBillingView(billing({ current_period_end: 'not-a-date' }), end)).toBeNull()
    expect(buildSubscriptionBillingView(billing({ current_period_start: '2027-01-10T12:00:00+08:00' }), end)).toBeNull()
  })
})

describe('subscription billing wall clock drafts', () => {
  it('reads the project wall clock from backend timestamps and the current instant', () => {
    expect(subscriptionBillingWallClock('2026-12-23T18:20:05+08:00')).toBe('2026-12-23 18:20:05')
    expect(subscriptionBillingWallClock('2026-12-23T18:20:05.5+08:00')).toBe('2026-12-23 18:20:05')
    const instant = Date.parse('2026-12-05T10:20:30Z')
    expect(subscriptionBillingNowWallClock('Asia/Shanghai', instant)).toBe('2026-12-05 18:20:30')
    expect(subscriptionBillingNowWallClock('America/Los_Angeles', instant)).toBe('2026-12-05 02:20:30')
  })

  it.each([
    ['month end clamps to the shorter month', '2027-01-31 10:00:15', 'month', 1, '2027-02-28 10:00:15'],
    ['days cross the year boundary', '2026-12-30 08:00:00', 'day', 7, '2027-01-06 08:00:00'],
    ['leap day falls back in a common year', '2028-02-29 00:00:00', 'year', 1, '2029-02-28 00:00:00'],
  ] as const)('adds one cycle when %s', (_, value, interval, count, expected) => {
    expect(addSubscriptionBillingCycleToWallClock(value, '2026-12-05 18:20:00', interval, count)).toBe(expected)
  })

  it('restarts an expired draft from the current wall clock', () => {
    expect(addSubscriptionBillingCycleToWallClock('2026-12-02 18:20:00', '2026-12-05 18:20:30', 'month', 1)).toBe('2027-01-05 18:20:30')
  })
})
