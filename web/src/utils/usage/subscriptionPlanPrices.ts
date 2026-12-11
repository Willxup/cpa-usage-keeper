import type { SubscriptionQuotaAccountItem, SubscriptionQuotaPoolItem } from '@/lib/types'

export const WEEKS_PER_MONTH = 52 / 12

export type SubscriptionReturnMultipleTier = 'high' | 'medium' | 'low'

// 严格对齐后端 15 个付费动效套餐白名单及其公开标准月费（USD/月）。
const PLAN_PRICES_BY_PROVIDER = new Map<string, ReadonlyMap<string, number>>([
  ['codex', new Map<string, number>([
    ['go', 8],
    ['plus', 20],
    ['team', 25],
    ['business', 25],
    ['pro-10x', 100],
    ['pro-20x', 200],
    ['pro-50x', 500],
  ])],
  ['claude', new Map<string, number>([
    ['pro', 20],
    ['team', 25],
    ['max', 100],
    ['max-5x', 100],
    ['max-20x', 200],
  ])],
  ['antigravity', new Map<string, number>([
    ['pro', 19.99],
    ['ultra-lite', 99.99],
    ['ultra', 199.99],
  ])],
])

export function getSubscriptionPlanMonthlyPriceUSD(
  provider: string | null | undefined,
  plan: string | null | undefined,
): number | null {
  const normalizedProvider = provider?.trim().toLowerCase()
  const normalizedPlan = plan?.trim().toLowerCase()
  if (!normalizedProvider || !normalizedPlan) return null
  return PLAN_PRICES_BY_PROVIDER.get(normalizedProvider)?.get(normalizedPlan) ?? null
}

// 实际回本语义分档：≥10x 为高倍盈余，≥1x 为已回本，<1x 为未回本。
export function resolveReturnMultipleTier(multiple: number): SubscriptionReturnMultipleTier {
  if (multiple >= 10) return 'high'
  if (multiple >= 1) return 'medium'
  return 'low'
}

export interface SubscriptionPoolValuation {
  pool: SubscriptionQuotaPoolItem
  hasValuation: boolean
  costPerPointUSD: number | null
  week100USD: number | null
  month100USD: number | null
  avgActualMonthUSD: number | null
}

export function calculateSubscriptionPoolValuation(pool: SubscriptionQuotaPoolItem): SubscriptionPoolValuation {
  const validCostPerPoint = !pool.cost_stale
    && pool.cost_per_point_usd != null
    && Number.isFinite(pool.cost_per_point_usd)

  if (!validCostPerPoint) {
    return {
      pool,
      hasValuation: false,
      costPerPointUSD: null,
      week100USD: null,
      month100USD: null,
      avgActualMonthUSD: null,
    }
  }

  const costPerPointUSD = pool.cost_per_point_usd!
  const week100USD = costPerPointUSD * 100
  const month100USD = week100USD * WEEKS_PER_MONTH
  const avgActualMonthUSD = pool.avg_used_percent != null && Number.isFinite(pool.avg_used_percent)
    ? month100USD * (pool.avg_used_percent / 100)
    : null

  return {
    pool,
    hasValuation: true,
    costPerPointUSD,
    week100USD,
    month100USD,
    avgActualMonthUSD,
  }
}

export interface SubscriptionAccountValuation {
  account: SubscriptionQuotaAccountItem
  planPriceUSD: number | null
  pools: SubscriptionPoolValuation[]
  hasValuation: boolean
  accountCostPerPointUSD: number | null
  accountWeek100USD: number | null
  accountFullMonthlyUSD: number | null
  accountAvgUsedPercent: number | null
  avgActualMonthUSD: number | null
  actualReturnMultiple: number | null
  costIncomplete: boolean
  costStale: boolean
}

export function calculateSubscriptionAccountValuation(
  account: SubscriptionQuotaAccountItem,
): SubscriptionAccountValuation {
  const planPriceUSD = getSubscriptionPlanMonthlyPriceUSD(
    account.subscription?.provider || account.provider,
    account.subscription?.plan,
  )
  const pools = account.pools.map(calculateSubscriptionPoolValuation)
  // 任一池存在价格过期/缺失时，整号统一阻断估值，避免半新半旧残缺合计数误导回本判断。
  const costStale = account.pools.some((pool) => pool.cost_stale === true)
  const valuedPools = costStale
    ? []
    : pools.filter((entry) => entry.hasValuation && entry.week100USD != null)
  const hasValuation = !costStale && valuedPools.length > 0

  const accountWeek100USD = hasValuation
    ? valuedPools.reduce((sum, entry) => sum + entry.week100USD!, 0)
    : null
  const accountCostPerPointUSD = accountWeek100USD != null ? accountWeek100USD / 100 : null
  const accountFullMonthlyUSD = accountWeek100USD != null ? accountWeek100USD * WEEKS_PER_MONTH : null
  const costIncomplete = hasValuation && valuedPools.some((entry) => entry.pool.cost_incomplete === true)

  const valuedCompletedPools = valuedPools.filter((entry) => entry.avgActualMonthUSD != null)
  const completedPools = pools.filter(
    (entry) => entry.pool.avg_used_percent != null && Number.isFinite(entry.pool.avg_used_percent),
  )
  // 仅对同时具备有效估值与已完结周的池按满额周价值加权，避免闲置无单价池稀释有效池或 $0 池退化为算术平均。
  const valuedCompletedTotalWeek100USD = valuedCompletedPools.reduce(
    (sum, entry) => sum + entry.week100USD!,
    0,
  )
  let accountAvgUsedPercent: number | null = null
  if (valuedCompletedPools.length > 0 && valuedCompletedTotalWeek100USD > 0) {
    const weightedSum = valuedCompletedPools.reduce(
      (sum, entry) => sum + entry.week100USD! * entry.pool.avg_used_percent!,
      0,
    )
    accountAvgUsedPercent = weightedSum / valuedCompletedTotalWeek100USD
  } else if (completedPools.length > 0) {
    // 整号 cost_stale、全池 $0 单价或仅未估值池有完结周时，回退为已完结池算术平均以保留周均进度条展示。
    accountAvgUsedPercent = completedPools.reduce(
      (sum, entry) => sum + entry.pool.avg_used_percent!,
      0,
    ) / completedPools.length
  }

  // 直接累加各已估值且已完结池的实际月价值，杜绝未估值池或未完结池导致的稀释与跨池错乘。
  const avgActualMonthUSD = valuedCompletedPools.length > 0
    ? valuedCompletedPools.reduce((sum, entry) => sum + entry.avgActualMonthUSD!, 0)
    : null
  const actualReturnMultiple = avgActualMonthUSD != null && planPriceUSD != null && planPriceUSD > 0
    ? avgActualMonthUSD / planPriceUSD
    : null

  return {
    account,
    planPriceUSD,
    pools,
    hasValuation,
    accountCostPerPointUSD,
    accountWeek100USD,
    accountFullMonthlyUSD,
    accountAvgUsedPercent,
    avgActualMonthUSD,
    actualReturnMultiple,
    costIncomplete,
    costStale,
  }
}

export interface SubscriptionQuotaSummary {
  monthlyPlanSpendUSD: number
  fullMonthlyValueUSD: number | null
  actualMonthlyValueUSD: number | null
  blendedReturnMultiple: number | null
  hasIncompleteCost: boolean
  hasIncompleteActualCost: boolean
  hasCostStale: boolean
  valuedAccountCount: number
  actualValuedAccountCount: number
}

export function calculateSubscriptionQuotaSummary(
  accounts: readonly SubscriptionAccountValuation[],
): SubscriptionQuotaSummary {
  const seenIdentityIds = new Set<string>()
  let monthlyPlanSpendUSD = 0
  let fullMonthlyValueSum = 0
  let hasAnyValuedPool = false
  let actualMonthlyValueSum = 0
  let hasAnyActualValue = false
  let actualReturnNumerator = 0
  let actualReturnPlanSpendUSD = 0
  let valuedAccountCount = 0
  let actualValuedAccountCount = 0
  let hasIncompleteCost = false
  let hasIncompleteActualCost = false
  let hasCostStale = false

  for (const valuation of accounts) {
    const identityKey = valuation.account.identity_id
    if (seenIdentityIds.has(identityKey)) continue
    seenIdentityIds.add(identityKey)

    if (valuation.planPriceUSD != null && valuation.planPriceUSD > 0) {
      monthlyPlanSpendUSD += valuation.planPriceUSD
    }
    if (valuation.costStale) {
      hasCostStale = true
    }
    if (valuation.costIncomplete) {
      hasIncompleteCost = true
    }
    if (valuation.hasValuation && valuation.accountFullMonthlyUSD != null) {
      hasAnyValuedPool = true
      fullMonthlyValueSum += valuation.accountFullMonthlyUSD
      valuedAccountCount += 1
    }
    // 尚未跑完首个完整周的新账号不计入综合实际回本分母，避免按 $0 失真拉低整体回本倍数。
    if (valuation.hasValuation && valuation.avgActualMonthUSD != null) {
      hasAnyActualValue = true
      actualMonthlyValueSum += valuation.avgActualMonthUSD
      if (valuation.costIncomplete) {
        hasIncompleteActualCost = true
      }
      if (valuation.planPriceUSD != null && valuation.planPriceUSD > 0) {
        actualReturnNumerator += valuation.avgActualMonthUSD
        actualReturnPlanSpendUSD += valuation.planPriceUSD
        actualValuedAccountCount += 1
      }
    }
  }

  return {
    monthlyPlanSpendUSD,
    fullMonthlyValueUSD: hasAnyValuedPool ? fullMonthlyValueSum : null,
    actualMonthlyValueUSD: hasAnyActualValue ? actualMonthlyValueSum : null,
    blendedReturnMultiple: actualReturnPlanSpendUSD > 0 ? actualReturnNumerator / actualReturnPlanSpendUSD : null,
    hasIncompleteCost,
    hasIncompleteActualCost,
    hasCostStale,
    valuedAccountCount,
    actualValuedAccountCount,
  }
}

const usdWholeFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
})

const usdTwoDecimalsFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const usdFourDecimalsFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
})

const multipleWholeFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
})

const multipleOneDecimalFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
})

const multipleTwoDecimalsFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
})

const normalizeUsdSymbol = (formatted: string) => formatted.replace(/^US\$/, '$')

export function formatSubscriptionPlanPriceUSD(price: number): string {
  const isWhole = Math.abs(price - Math.round(price)) < 1e-6
  return normalizeUsdSymbol((isWhole ? usdWholeFormatter : usdTwoDecimalsFormatter).format(price))
}

export function formatSubscriptionQuotaUsd(value: number): string {
  const safeValue = Number.isFinite(value) ? value : 0
  const abs = Math.abs(safeValue)
  if (abs > 0 && abs < 0.01) {
    return normalizeUsdSymbol(usdFourDecimalsFormatter.format(safeValue))
  }
  if (abs < 100) {
    return normalizeUsdSymbol(usdTwoDecimalsFormatter.format(safeValue))
  }
  return normalizeUsdSymbol(usdWholeFormatter.format(safeValue))
}

export function formatSubscriptionReturnMultiple(multiple: number): string {
  const safe = Number.isFinite(multiple) ? Math.max(multiple, 0) : 0
  if (safe >= 100) {
    return `×${multipleWholeFormatter.format(safe)}`
  }
  if (safe > 0 && safe < 0.1) {
    return `×${multipleTwoDecimalsFormatter.format(safe)}`
  }
  return `×${multipleOneDecimalFormatter.format(safe)}`
}
