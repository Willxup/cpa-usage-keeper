import { describe, expect, it } from 'vitest'
import type { SubscriptionQuotaAccountItem, SubscriptionQuotaPoolItem } from '@/lib/types'
import {
  WEEKS_PER_MONTH,
  calculateSubscriptionAccountValuation,
  calculateSubscriptionPoolValuation,
  calculateSubscriptionQuotaSummary,
  formatSubscriptionPlanPriceUSD,
  formatSubscriptionQuotaUsd,
  formatSubscriptionReturnMultiple,
  getSubscriptionPlanMonthlyPriceUSD,
  resolveReturnMultipleTier,
} from '../subscriptionPlanPrices'

const makePool = (overrides: Partial<SubscriptionQuotaPoolItem> = {}): SubscriptionQuotaPoolItem => ({
  group_key: '',
  group_label: '',
  usage_ready: true,
  cost_stale: false,
  cost_incomplete: false,
  settled_points: 20,
  settled_tokens: 10_000_000,
  settled_cost_usd: 100,
  tokens_per_point: 500_000,
  cost_per_point_usd: 5,
  avg_used_percent: 60,
  current_used_percent: 25,
  cycles: [],
  ...overrides,
})

const makeAccount = (overrides: Partial<SubscriptionQuotaAccountItem> = {}): SubscriptionQuotaAccountItem => ({
  identity_id: '1',
  display_name: 'acct-1',
  provider: 'codex',
  subscription: { provider: 'codex', plan: 'plus' },
  pools: [makePool()],
  ...overrides,
})

describe('subscriptionPlanPrices', () => {
  it.each([
    ['codex', 'go', 8],
    ['codex', 'plus', 20],
    ['codex', 'team', 25],
    ['codex', 'business', 25],
    ['codex', 'pro-10x', 100],
    ['codex', 'pro-20x', 200],
    ['codex', 'pro-50x', 500],
    ['claude', 'pro', 20],
    ['claude', 'team', 25],
    ['claude', 'max', 100],
    ['claude', 'max-5x', 100],
    ['claude', 'max-20x', 200],
    ['antigravity', 'pro', 19.99],
    ['antigravity', 'ultra-lite', 99.99],
    ['antigravity', 'ultra', 199.99],
  ] as const)('maps %s / %s to exact monthly price $%s', (provider, plan, expected) => {
    expect(getSubscriptionPlanMonthlyPriceUSD(` ${provider.toUpperCase()} `, ` ${plan.toUpperCase()} `)).toBe(expected)
  })

  it('returns null for free, unknown, and inherited prototype keys', () => {
    expect(getSubscriptionPlanMonthlyPriceUSD('codex', 'free')).toBeNull()
    expect(getSubscriptionPlanMonthlyPriceUSD('codex', 'enterprise')).toBeNull()
    expect(getSubscriptionPlanMonthlyPriceUSD('claude', 'free')).toBeNull()
    expect(getSubscriptionPlanMonthlyPriceUSD('antigravity', 'free')).toBeNull()
    expect(getSubscriptionPlanMonthlyPriceUSD('codex', 'constructor')).toBeNull()
    expect(getSubscriptionPlanMonthlyPriceUSD('__proto__', 'plus')).toBeNull()
    expect(getSubscriptionPlanMonthlyPriceUSD('', 'plus')).toBeNull()
  })

  it('computes single-pool weekly ceiling, monthly ceiling, and actual monthly value using 52/12 weeks per month', () => {
    const valuation = calculateSubscriptionPoolValuation(makePool({
      cost_per_point_usd: 13.2,
      avg_used_percent: 72,
    }))
    expect(valuation.hasValuation).toBe(true)
    expect(valuation.week100USD).toBeCloseTo(1320, 6)
    expect(valuation.month100USD).toBeCloseTo(1320 * WEEKS_PER_MONTH, 6)
    expect(valuation.avgActualMonthUSD).toBeCloseTo(1320 * WEEKS_PER_MONTH * 0.72, 6)
  })

  it('suppresses pool valuation when cost_stale is true or cost_per_point_usd is null', () => {
    const stale = calculateSubscriptionPoolValuation(makePool({ cost_stale: true, cost_per_point_usd: 4 }))
    expect(stale.hasValuation).toBe(false)
    expect(stale.week100USD).toBeNull()
    expect(stale.month100USD).toBeNull()
    expect(stale.avgActualMonthUSD).toBeNull()

    const unready = calculateSubscriptionPoolValuation(makePool({ cost_per_point_usd: null, avg_used_percent: null }))
    expect(unready.hasValuation).toBe(false)
    expect(unready.avgActualMonthUSD).toBeNull()
  })

  it('classifies actual return multiple semantic tiers around 1x break-even and 10x high surplus', () => {
    expect(resolveReturnMultipleTier(10)).toBe('high')
    expect(resolveReturnMultipleTier(25.7)).toBe('high')
    expect(resolveReturnMultipleTier(1)).toBe('medium')
    expect(resolveReturnMultipleTier(9.9)).toBe('medium')
    expect(resolveReturnMultipleTier(0.99)).toBe('low')
    expect(resolveReturnMultipleTier(0.5)).toBe('low')
  })

  it('combines dual Antigravity pools by summing full pool values (without halving) and computes honest actual return', () => {
    const account = makeAccount({
      identity_id: '18',
      display_name: 'ag-ultra-main',
      provider: 'antigravity',
      subscription: { provider: 'antigravity', plan: 'ultra' },
      pools: [
        makePool({
          group_key: 'antigravity-gemini-models',
          group_label: 'Gemini',
          cost_per_point_usd: 12.95,
          avg_used_percent: 60,
          cost_incomplete: false,
        }),
        makePool({
          group_key: 'antigravity-claude-and-gpt-models',
          group_label: 'Claude & GPT',
          cost_per_point_usd: 3.92,
          avg_used_percent: 80,
          cost_incomplete: true,
        }),
      ],
    })

    const valuation = calculateSubscriptionAccountValuation(account)
    const expectedWeek100 = 1295 + 392
    const expectedFullMonth = expectedWeek100 * WEEKS_PER_MONTH
    const expectedWeightedAvgUsed = (1295 * 60 + 392 * 80) / expectedWeek100
    const poolActualMonthSum = (valuation.pools[0].avgActualMonthUSD ?? 0) + (valuation.pools[1].avgActualMonthUSD ?? 0)

    expect(valuation.planPriceUSD).toBe(199.99)
    expect(valuation.hasValuation).toBe(true)
    expect(valuation.costStale).toBe(false)
    expect(valuation.costIncomplete).toBe(true)
    expect(valuation.accountWeek100USD).toBeCloseTo(expectedWeek100, 6)
    expect(valuation.accountCostPerPointUSD).toBeCloseTo(16.87, 6)
    expect(valuation.accountFullMonthlyUSD).toBeCloseTo(expectedFullMonth, 6)
    expect(valuation.accountAvgUsedPercent).toBeCloseTo(expectedWeightedAvgUsed, 6)
    expect(valuation.avgActualMonthUSD).toBeCloseTo(poolActualMonthSum, 6)
    expect(valuation.actualReturnMultiple).toBeCloseTo(poolActualMonthSum / 199.99, 6)
  })

  it('handles first-week uncompleted, single-pool completed, zero-price weighted, and all-zero fallback avg weekly usage across multi-pool accounts', () => {
    const noCompleted = calculateSubscriptionAccountValuation(makeAccount({
      pools: [
        makePool({ group_key: 'a', cost_per_point_usd: 4, avg_used_percent: null }),
        makePool({ group_key: 'b', cost_per_point_usd: 2, avg_used_percent: null }),
      ],
    }))
    // 首周未跑完完整周期时：满额天花板立即可见，而周均用量、月均实际价值与实际回本保持 null。
    expect(noCompleted.accountWeek100USD).toBeCloseTo(600, 6)
    expect(noCompleted.accountFullMonthlyUSD).toBeCloseTo(600 * WEEKS_PER_MONTH, 6)
    expect(noCompleted.accountAvgUsedPercent).toBeNull()
    expect(noCompleted.avgActualMonthUSD).toBeNull()
    expect(noCompleted.actualReturnMultiple).toBeNull()

    // 池 B 尚无完整周期：满额天花板计入两池 ($600/wk)，但实际月价值仅累加已完结的池 A，不将池 A 百分比外推到池 B。
    const singleCompleted = calculateSubscriptionAccountValuation(makeAccount({
      pools: [
        makePool({ group_key: 'a', cost_per_point_usd: 4, avg_used_percent: 68 }),
        makePool({ group_key: 'b', cost_per_point_usd: 2, avg_used_percent: null }),
      ],
    }))
    expect(singleCompleted.accountWeek100USD).toBeCloseTo(600, 6)
    expect(singleCompleted.accountAvgUsedPercent).toBe(68)
    expect(singleCompleted.avgActualMonthUSD).toBeCloseTo(400 * WEEKS_PER_MONTH * 0.68, 6)
    expect(singleCompleted.actualReturnMultiple).toBeCloseTo((400 * WEEKS_PER_MONTH * 0.68) / 20, 6)

    // 池 A $4/1% 用 40%、池 B $0/1% 用 80%：$0 池权重自然为 0，价值加权周均应为 40%，实际月价值精确等于池 A。
    const zeroPricePoolWeighted = calculateSubscriptionAccountValuation(makeAccount({
      pools: [
        makePool({ group_key: 'a', cost_per_point_usd: 4, avg_used_percent: 40 }),
        makePool({ group_key: 'b', cost_per_point_usd: 0, avg_used_percent: 80 }),
      ],
    }))
    expect(zeroPricePoolWeighted.accountAvgUsedPercent).toBeCloseTo(40, 6)
    expect(zeroPricePoolWeighted.avgActualMonthUSD).toBeCloseTo(400 * WEEKS_PER_MONTH * 0.4, 6)
    expect(zeroPricePoolWeighted.actualReturnMultiple).toBeCloseTo((400 * WEEKS_PER_MONTH * 0.4) / 20, 6)

    // 全池均为 $0 单价时总权重为 0，回退为已完结池的算术平均，实际月价值保持 $0。
    const allZeroPriceFallback = calculateSubscriptionAccountValuation(makeAccount({
      pools: [
        makePool({ group_key: 'a', cost_per_point_usd: 0, avg_used_percent: 40 }),
        makePool({ group_key: 'b', cost_per_point_usd: 0, avg_used_percent: 80 }),
      ],
    }))
    expect(allZeroPriceFallback.accountAvgUsedPercent).toBeCloseTo(60, 6)
    expect(allZeroPriceFallback.avgActualMonthUSD).toBeCloseTo(0, 6)
    expect(allZeroPriceFallback.actualReturnMultiple).toBeCloseTo(0, 6)
  })

  it('prevents idle unvalued pools from diluting actual value and avoids cross-pool mis-multiplication across asymmetric pools', () => {
    // 场景 1：Gemini 正常计价完结 ($10/1%, 80%)，另一池已完结但 0% 且无下降点样本（无单价），整号实际价值不被腰斩。
    const idleUnvaluedPeer = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '28',
      display_name: 'ag-gemini-only-active',
      provider: 'antigravity',
      subscription: { provider: 'antigravity', plan: 'ultra' },
      pools: [
        makePool({
          group_key: 'antigravity-gemini-models',
          group_label: 'Gemini',
          cost_per_point_usd: 10,
          avg_used_percent: 80,
        }),
        makePool({
          group_key: 'antigravity-claude-and-gpt-models',
          group_label: 'Claude & GPT',
          settled_points: 0,
          settled_tokens: 0,
          settled_cost_usd: 0,
          tokens_per_point: null,
          cost_per_point_usd: null,
          avg_used_percent: 0,
        }),
      ],
    }))
    const expectedGeminiActualMonth = 1000 * WEEKS_PER_MONTH * 0.8
    expect(idleUnvaluedPeer.accountWeek100USD).toBeCloseTo(1000, 6)
    expect(idleUnvaluedPeer.accountAvgUsedPercent).toBeCloseTo(80, 6)
    expect(idleUnvaluedPeer.avgActualMonthUSD).toBeCloseTo(expectedGeminiActualMonth, 6)
    expect(idleUnvaluedPeer.actualReturnMultiple).toBeCloseTo(expectedGeminiActualMonth / 199.99, 6)

    // 场景 2：池 A 有估值无完结周 + 池 B 无估值有完结周，月均实际价值与实际回本保持 null，不跨池错乘。
    const disjointValuationAndCompletion = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '29',
      display_name: 'ag-disjoint-pools',
      provider: 'antigravity',
      subscription: { provider: 'antigravity', plan: 'ultra' },
      pools: [
        makePool({
          group_key: 'antigravity-gemini-models',
          group_label: 'Gemini',
          cost_per_point_usd: 10,
          avg_used_percent: null,
        }),
        makePool({
          group_key: 'antigravity-claude-and-gpt-models',
          group_label: 'Claude & GPT',
          settled_points: 0,
          settled_tokens: 0,
          settled_cost_usd: 0,
          tokens_per_point: null,
          cost_per_point_usd: null,
          avg_used_percent: 60,
        }),
      ],
    }))
    expect(disjointValuationAndCompletion.hasValuation).toBe(true)
    expect(disjointValuationAndCompletion.accountWeek100USD).toBeCloseTo(1000, 6)
    expect(disjointValuationAndCompletion.accountFullMonthlyUSD).toBeCloseTo(1000 * WEEKS_PER_MONTH, 6)
    expect(disjointValuationAndCompletion.accountAvgUsedPercent).toBeCloseTo(60, 6)
    expect(disjointValuationAndCompletion.avgActualMonthUSD).toBeNull()
    expect(disjointValuationAndCompletion.actualReturnMultiple).toBeNull()
  })

  it('suppresses whole-account valuation when any pool is cost_stale to prevent partial sums', () => {
    const partiallyStaleAccount = makeAccount({
      identity_id: '19',
      display_name: 'ag-partial-stale',
      provider: 'antigravity',
      subscription: { provider: 'antigravity', plan: 'ultra' },
      pools: [
        makePool({
          group_key: 'antigravity-gemini-models',
          group_label: 'Gemini',
          cost_stale: false,
          cost_incomplete: true,
          cost_per_point_usd: 12.95,
          avg_used_percent: 60,
        }),
        makePool({
          group_key: 'antigravity-claude-and-gpt-models',
          group_label: 'Claude & GPT',
          cost_stale: true,
          cost_incomplete: false,
          cost_per_point_usd: null,
          avg_used_percent: 80,
        }),
      ],
    })

    const valuation = calculateSubscriptionAccountValuation(partiallyStaleAccount)
    expect(valuation.costStale).toBe(true)
    expect(valuation.hasValuation).toBe(false)
    expect(valuation.costIncomplete).toBe(false)
    expect(valuation.accountCostPerPointUSD).toBeNull()
    expect(valuation.accountWeek100USD).toBeNull()
    expect(valuation.accountFullMonthlyUSD).toBeNull()
    expect(valuation.avgActualMonthUSD).toBeNull()
    expect(valuation.actualReturnMultiple).toBeNull()
    expect(valuation.accountAvgUsedPercent).toBeCloseTo(70, 6)

    const summary = calculateSubscriptionQuotaSummary([valuation])
    expect(summary.monthlyPlanSpendUSD).toBeCloseTo(199.99, 6)
    expect(summary.hasCostStale).toBe(true)
    expect(summary.fullMonthlyValueUSD).toBeNull()
    expect(summary.actualMonthlyValueUSD).toBeNull()
    expect(summary.blendedReturnMultiple).toBeNull()
    expect(summary.valuedAccountCount).toBe(0)
    expect(summary.actualValuedAccountCount).toBe(0)
  })

  it('deduplicates monthly plan spend by identity_id and excludes first-week uncompleted accounts from actual blended return denominator', () => {
    const antigravityDualPool = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '18',
      provider: 'antigravity',
      subscription: { provider: 'antigravity', plan: 'ultra' },
      pools: [
        makePool({ group_key: 'antigravity-gemini-models', group_label: 'Gemini', cost_per_point_usd: 4, avg_used_percent: 75 }),
        makePool({ group_key: 'antigravity-claude-and-gpt-models', group_label: 'Claude & GPT', cost_per_point_usd: 2, avg_used_percent: 50 }),
      ],
    }))
    const duplicateAntigravity = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '18',
      provider: 'antigravity',
      subscription: { provider: 'antigravity', plan: 'ultra' },
      pools: [makePool({ cost_per_point_usd: 99 })],
    }))
    const firstWeekSettledOnly = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '21',
      provider: 'claude',
      subscription: { provider: 'claude', plan: 'team' },
      pools: [makePool({ cost_per_point_usd: 1, avg_used_percent: null })],
    }))
    const brandNewUnvalued = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '22',
      provider: 'codex',
      subscription: { provider: 'codex', plan: 'pro-50x' },
      pools: [makePool({ cost_per_point_usd: null, settled_points: 0, tokens_per_point: null, avg_used_percent: null })],
    }))
    const switched = calculateSubscriptionAccountValuation(makeAccount({
      identity_id: '23',
      provider: 'claude',
      subscription: { provider: 'claude', plan: 'max-20x' },
      pools: [],
    }))

    const summary = calculateSubscriptionQuotaSummary([
      antigravityDualPool,
      duplicateAntigravity,
      firstWeekSettledOnly,
      brandNewUnvalued,
      switched,
    ])

    // 双池只计一次月费，首周、尚无下降样本和换档后无合格周的账号也都计入月费。
    expect(summary.monthlyPlanSpendUSD).toBeCloseTo(199.99 + 25 + 500 + 200, 6)
    // 满额月等效总价值计入 Antigravity ($600/wk) 与首周已结算 Claude Team ($100/wk)
    expect(summary.fullMonthlyValueUSD).toBeCloseTo(700 * WEEKS_PER_MONTH, 6)
    expect(summary.valuedAccountCount).toBe(2)

    // 实际月总价值与综合实际回本仅计入已完成至少 1 个周周期的 Antigravity 账号
    const expectedActualMonth = (400 * 0.75 + 200 * 0.5) * WEEKS_PER_MONTH
    expect(summary.actualMonthlyValueUSD).toBeCloseTo(expectedActualMonth, 6)
    expect(summary.blendedReturnMultiple).toBeCloseTo(expectedActualMonth / 199.99, 6)
    expect(summary.actualValuedAccountCount).toBe(1)
  })

  it('formats plan prices, equivalent USD amounts, and return multiples consistently', () => {
    expect(formatSubscriptionPlanPriceUSD(200)).toBe('$200')
    expect(formatSubscriptionPlanPriceUSD(19.99)).toBe('$19.99')
    expect(formatSubscriptionPlanPriceUSD(199.99)).toBe('$199.99')
    expect(formatSubscriptionPlanPriceUSD(699.99)).toBe('$699.99')

    expect(formatSubscriptionQuotaUsd(13.2)).toBe('$13.20')
    expect(formatSubscriptionQuotaUsd(0.0045)).toBe('$0.0045')
    expect(formatSubscriptionQuotaUsd(1320)).toBe('$1,320')
    expect(formatSubscriptionQuotaUsd(5148.4)).toBe('$5,148')

    expect(formatSubscriptionReturnMultiple(25.74)).toBe('×25.7')
    expect(formatSubscriptionReturnMultiple(26.0)).toBe('×26')
    expect(formatSubscriptionReturnMultiple(124.6)).toBe('×125')
    expect(formatSubscriptionReturnMultiple(0.5)).toBe('×0.5')
    expect(formatSubscriptionReturnMultiple(0.05)).toBe('×0.05')
  })
})
