import type {
  UsageIdentity, UsageSubscriptionBilling, UsageSubscriptionBillingInterval,
  UsageSubscriptionBillingRenewResponse, UsageSubscriptionBillingSnapshot, UsageSubscriptionRenewedBy,
} from '@/lib/types'

export interface DemoSubscriptionBilling {
  autoRenew: boolean
  interval: UsageSubscriptionBillingInterval
  intervalCount: number
  periodEnd: number
  anchorDay: number
  lastRenewedAt: number | null
  lastRenewedBy: UsageSubscriptionRenewedBy | null
}

const day = 86400000
const cycleLimits = { day: 3650, month: 120, year: 10 }
const iso = (time: number) => new Date(time).toISOString()
const parseInstant = (value: unknown) => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN
const monthCount = (billing: DemoSubscriptionBilling) => billing.intervalCount * (billing.interval === 'year' ? 12 : 1)

function parseWallClock(value: unknown): number {
  if (typeof value !== 'string') return NaN
  const wallClock = value.trim()
  const time = Date.parse(wallClock.replace(' ', 'T') + 'Z')
  return Number.isFinite(time) && iso(time).slice(0, 19).replace('T', ' ') === wallClock ? time : NaN
}

function daysInMonth(date: Date): number {
  const end = new Date(date)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  return end.getUTCDate()
}

// Demo 使用 UTC；按原锚点截断目标月，避免月末续订逐月漂移。
function shiftCycles(billing: DemoSubscriptionBilling, cycles: number): number {
  if (cycles === 0) return billing.periodEnd
  if (billing.interval === 'day') return billing.periodEnd + day * billing.intervalCount * cycles
  const target = new Date(billing.periodEnd)
  target.setUTCDate(1)
  target.setUTCMonth(target.getUTCMonth() + monthCount(billing) * cycles)
  return target.setUTCDate(Math.min(billing.anchorDay, daysInMonth(target)))
}

function rollForward(billing: DemoSubscriptionBilling, now: number): DemoSubscriptionBilling {
  if (!billing.autoRenew || now < billing.periodEnd) return billing
  let crossed: number
  if (billing.interval === 'day') {
    crossed = Math.floor((now - billing.periodEnd) / (day * billing.intervalCount))
  } else {
    const end = new Date(billing.periodEnd)
    const current = new Date(now)
    const elapsedMonths = (current.getUTCFullYear() - end.getUTCFullYear()) * 12 + current.getUTCMonth() - end.getUTCMonth()
    crossed = Math.floor(elapsedMonths / monthCount(billing))
    if (shiftCycles(billing, crossed) > now) crossed--
  }
  return { ...billing, periodEnd: shiftCycles(billing, crossed + 1), lastRenewedAt: shiftCycles(billing, crossed), lastRenewedBy: 'auto' }
}

function snapshot(billing: DemoSubscriptionBilling): UsageSubscriptionBillingSnapshot {
  return {
    current_period_end: iso(billing.periodEnd),
    anchor_day: billing.anchorDay,
    last_renewed_at: billing.lastRenewedAt === null ? null : iso(billing.lastRenewedAt),
    last_renewed_by: billing.lastRenewedBy,
  }
}

export function demoSubscriptionBillingView(stored: DemoSubscriptionBilling, now: number): UsageSubscriptionBilling {
  const billing = rollForward(stored, now)
  const start = shiftCycles(billing, -1)
  const reminder = Math.min(7 * day, (billing.periodEnd - start) * 0.3)
  return {
    auto_renew: billing.autoRenew,
    interval: billing.interval,
    interval_count: billing.intervalCount,
    current_period_start: iso(start),
    current_period_end: iso(billing.periodEnd),
    remind_at: iso(billing.periodEnd - reminder),
    urgent_at: iso(billing.periodEnd - Math.min(3 * day, reminder / 2)),
    last_renewed_at: billing.lastRenewedAt === null ? null : iso(billing.lastRenewedAt),
    last_renewed_by: billing.lastRenewedBy,
  }
}

export function compareDemoSubscriptionExpiry(a: UsageIdentity, b: UsageIdentity): number {
  const group = (billing: UsageIdentity['subscription_billing']) => billing ? Number(billing.auto_renew) : 2
  const time = (billing: UsageIdentity['subscription_billing']) => billing ? Date.parse(billing.current_period_end) : 0
  return group(a.subscription_billing) - group(b.subscription_billing)
    || time(a.subscription_billing) - time(b.subscription_billing)
    || a.id.localeCompare(b.id)
}

function readSnapshot(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const previous = value as Record<string, unknown>
  const periodEnd = parseInstant(previous.current_period_end)
  const anchorDay = previous.anchor_day
  const lastRenewedAt = previous.last_renewed_at == null ? null : parseInstant(previous.last_renewed_at)
  const lastRenewedBy = previous.last_renewed_by ?? null
  if (!Number.isFinite(periodEnd) || typeof anchorDay !== 'number' || !Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) return null
  if (lastRenewedBy !== null && lastRenewedBy !== 'manual' && lastRenewedBy !== 'auto') return null
  if ((lastRenewedAt === null) !== (lastRenewedBy === null) || (lastRenewedAt !== null && !Number.isFinite(lastRenewedAt))) return null
  return { periodEnd, anchorDay, lastRenewedAt, lastRenewedBy } satisfies Pick<DemoSubscriptionBilling, 'periodEnd' | 'anchorDay' | 'lastRenewedAt' | 'lastRenewedBy'>
}

const invalid = (error: string) => Response.json({ error }, { status: 400 })
const conflict = () => Response.json({ error: 'Subscription billing changed', code: 'subscription_billing_conflict' }, { status: 409 })

export function handleDemoSubscriptionBilling(
  state: { subscriptionBilling?: DemoSubscriptionBilling },
  method: string,
  action: string,
  body: Record<string, unknown>,
  now: number,
  identity: () => UsageIdentity,
): Response {
  if (method === 'DELETE' && action === 'subscription-billing') {
    delete state.subscriptionBilling
    return Response.json(identity())
  }
  if (!body || typeof body !== 'object') return invalid('Invalid subscription billing request')
  const stored = state.subscriptionBilling
  const expected = body.expected_period_end == null ? null : parseInstant(body.expected_period_end)

  if (method === 'PUT' && action === 'subscription-billing') {
    const { auto_renew: autoRenew, interval, interval_count: intervalCount } = body
    const periodEnd = parseWallClock(body.current_period_end)
    if (typeof autoRenew !== 'boolean' || (interval !== 'day' && interval !== 'month' && interval !== 'year')
      || typeof intervalCount !== 'number' || !Number.isInteger(intervalCount) || intervalCount < 1 || intervalCount > cycleLimits[interval]
      || !Number.isFinite(periodEnd) || (expected !== null && !Number.isFinite(expected))) {
      return invalid('Invalid subscription billing settings')
    }
    const current = stored ? rollForward(stored, now) : undefined
    if (expected !== (current?.periodEnd ?? null)) return conflict()
    const date = new Date(periodEnd)
    const keepsAnchor = current && current.interval !== 'day' && interval !== 'day'
      && date.getUTCDate() === Math.min(current.anchorDay, daysInMonth(date))
    state.subscriptionBilling = {
      autoRenew, interval, intervalCount, periodEnd,
      anchorDay: keepsAnchor ? current.anchorDay : date.getUTCDate(),
      lastRenewedAt: current?.lastRenewedAt ?? null,
      lastRenewedBy: current?.lastRenewedBy ?? null,
    }
    return Response.json(identity())
  }
  if (method !== 'POST' || action === 'subscription-billing') {
    return Response.json({ error: 'Unsupported demo endpoint' }, { status: 501 })
  }
  if (expected === null || !Number.isFinite(expected)) return invalid('Expected subscription expiry is required')
  if (!stored || expected !== stored.periodEnd) return conflict()
  if (action === 'subscription-billing/undo') {
    const previous = readSnapshot(body.previous)
    if (!previous) return invalid('Invalid previous subscription')
    state.subscriptionBilling = { ...stored, ...previous }
    return Response.json(identity())
  }
  if (stored.autoRenew) {
    return Response.json({ error: 'Automatic subscriptions cannot be renewed manually', code: 'subscription_billing_unsupported' }, { status: 409 })
  }
  const renewedAt = Math.floor(now / 1000) * 1000
  const base = renewedAt < stored.periodEnd ? stored : { ...stored, periodEnd: renewedAt, anchorDay: new Date(renewedAt).getUTCDate() }
  state.subscriptionBilling = { ...base, periodEnd: shiftCycles(base, 1), lastRenewedAt: renewedAt, lastRenewedBy: 'manual' }
  return Response.json({ identity: identity(), undo: snapshot(stored) } satisfies UsageSubscriptionBillingRenewResponse)
}
