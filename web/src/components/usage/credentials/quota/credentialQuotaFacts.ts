import type { UsageQuotaRow } from '@/lib/types'

// 卡片和限额列表共用摘要；详情保留整份明细，巡检不依赖此处的展示选择。
export function overviewQuotaFacts(facts: UsageQuotaRow[]): UsageQuotaRow[] {
  if (facts[0]?.key.startsWith('zcode.')) {
    return facts.filter((fact) => fact.key === 'zcode.gift')
  }
  if (facts[0]?.key.startsWith('workbuddy.')) {
    const total = facts.find((fact) => fact.key === 'workbuddy.total_credits' || fact.key === 'workbuddy.enterprise')
    // 总额已经包含套餐与额外积分，预付只代表另有可用余额。
    if (!total) return facts
    if ((total.remaining ?? 0) > 0) return [total]
    return facts.filter((fact) => fact === total || fact.key === 'workbuddy.prepaid')
  }
  return facts
}
