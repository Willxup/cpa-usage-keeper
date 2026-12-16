import type { UsageSubscriptionBilling, UsageSubscriptionBillingInterval } from '@/lib/types'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

// ok/remind/urgent/expired 只用于手动续订；自动续订不会断，统一用 auto 色调且不提示风险。
export type SubscriptionBillingTone = 'ok' | 'remind' | 'urgent' | 'expired' | 'auto'

export type SubscriptionBillingRemaining =
  | { kind: 'days' | 'hours'; count: number }
  | { kind: 'expired-days' | 'expired-hours'; count: number }

export interface SubscriptionBillingView {
  tone: SubscriptionBillingTone
  /** 剩余时长占当前计费周期的比例，0–1；剩余超过一个周期时保持满格。 */
  progress: number
  remaining: SubscriptionBillingRemaining
  /** 详情抽屉展示的“N 天 M 小时”拆分；过期时为 null。 */
  remainingParts: { days: number; hours: number } | null
  cycleDays: number
  /** 卡片和列表只在手动续订进入提醒期或已过期时露出续订按钮。 */
  showInlineRenew: boolean
}

export interface SubscriptionBillingCycleLabel {
  key: `usage_stats.credentials_subscription_billing_cycle_${UsageSubscriptionBillingInterval}`
  count: number
}

export function buildSubscriptionBillingView(billing: UsageSubscriptionBilling, nowMs: number): SubscriptionBillingView | null {
  const endMs = Date.parse(billing.current_period_end)
  const startMs = Date.parse(billing.current_period_start)
  const remindMs = Date.parse(billing.remind_at)
  const urgentMs = Date.parse(billing.urgent_at)
  if (![endMs, startMs, remindMs, urgentMs].every(Number.isFinite) || endMs <= startMs) {
    return null
  }
  const remainingMs = endMs - nowMs
  const expired = remainingMs <= 0
  // 阈值时间点由后端统一计算，前端只与当前时间比较，保证卡片、列表、抽屉和排序口径一致。
  const tone: SubscriptionBillingTone = billing.auto_renew
    ? 'auto'
    : expired
      ? 'expired'
      : nowMs >= urgentMs
        ? 'urgent'
        : nowMs >= remindMs
          ? 'remind'
          : 'ok'
  return {
    tone,
    progress: Math.min(1, Math.max(0, remainingMs / (endMs - startMs))),
    remaining: expired ? elapsedLabel(-remainingMs) : remainingLabel(remainingMs),
    // 不足一天时不拆“0 天 N 小时”，与卡片一样只显示向上取整的小时数。
    remainingParts: expired || remainingMs < DAY_MS ? null : { days: Math.floor(remainingMs / DAY_MS), hours: Math.floor((remainingMs % DAY_MS) / HOUR_MS) },
    cycleDays: Math.round((endMs - startMs) / DAY_MS),
    showInlineRenew: tone === 'remind' || tone === 'urgent' || tone === 'expired',
  }
}

export function subscriptionBillingCycleLabel(billing: Pick<UsageSubscriptionBilling, 'interval' | 'interval_count'>): SubscriptionBillingCycleLabel {
  return { key: `usage_stats.credentials_subscription_billing_cycle_${billing.interval}`, count: billing.interval_count }
}

export function subscriptionBillingRenewButtonKey(interval: UsageSubscriptionBillingInterval) {
  return `usage_stats.credentials_subscription_billing_renew_button_${interval}` as const
}

export function subscriptionBillingRemainingKey(remaining: SubscriptionBillingRemaining, autoRenew: boolean) {
  switch (remaining.kind) {
    case 'days':
      return autoRenew ? 'usage_stats.credentials_subscription_billing_renews_in_days' : 'usage_stats.credentials_subscription_billing_remaining_days'
    case 'hours':
      return autoRenew ? 'usage_stats.credentials_subscription_billing_renews_in_hours' : 'usage_stats.credentials_subscription_billing_remaining_hours'
    case 'expired-days':
      return 'usage_stats.credentials_subscription_billing_expired_days'
    case 'expired-hours':
      return 'usage_stats.credentials_subscription_billing_expired_hours'
  }
}

function remainingLabel(remainingMs: number): SubscriptionBillingRemaining {
  // 不足一天时改用小时并向上取整，避免显示“剩 0 小时”。
  const days = Math.floor(remainingMs / DAY_MS)
  return days >= 1 ? { kind: 'days', count: days } : { kind: 'hours', count: Math.max(1, Math.ceil(remainingMs / HOUR_MS)) }
}

function elapsedLabel(elapsedMs: number): SubscriptionBillingRemaining {
  const days = Math.floor(elapsedMs / DAY_MS)
  return days >= 1 ? { kind: 'expired-days', count: days } : { kind: 'expired-hours', count: Math.max(1, Math.floor(elapsedMs / HOUR_MS)) }
}

// ---- 编辑弹框草稿：到期时间以项目时区墙钟字符串 `YYYY-MM-DD HH:mm:ss` 表示，提交后由后端解析。 ----

const WALL_CLOCK_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/

/** 后端返回的时间已位于项目时区并带偏移，截取前 19 位即为精确到秒的项目时区墙钟。 */
export function subscriptionBillingWallClock(iso: string): string {
  return iso.slice(0, 19).replace('T', ' ')
}

/** 当前时刻在项目时区的墙钟；时区尚未加载时按 UTC 近似，只影响草稿顺延的起点判断。 */
export function subscriptionBillingNowWallClock(timeZone: string | undefined, nowMs: number): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'UTC',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(nowMs)).map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

/**
 * 草稿里的“+N”：未过期从草稿到期时间顺延，已过期从当前时刻起算，与续订按钮规则一致。
 * 月/年按草稿日号截断到目标月最后一天。
 */
export function addSubscriptionBillingCycleToWallClock(value: string, nowWallClock: string, interval: UsageSubscriptionBillingInterval, count: number): string | null {
  const base = value >= nowWallClock ? value : nowWallClock
  const match = base.match(WALL_CLOCK_PATTERN)
  if (!match) return null
  const [, year, month, day, hour, minute, second] = match.map(Number)
  let next: Date
  if (interval === 'day') {
    next = new Date(Date.UTC(year, month - 1, day + count))
  } else {
    const months = interval === 'year' ? count * 12 : count
    const firstOfTarget = new Date(Date.UTC(year, month - 1 + months, 1))
    const daysInTarget = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate()
    next = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), Math.min(day, daysInTarget)))
  }
  const pad = (input: number) => String(input).padStart(2, '0')
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())} ${pad(hour)}:${pad(minute)}:${pad(second)}`
}
