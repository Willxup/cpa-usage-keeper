import type { UsageQuotaRow } from '@/lib/types'

// 卡片和限额列表共用摘要；详情保留整份明细，巡检不依赖此处的展示选择。
export function overviewQuotaFacts(facts: UsageQuotaRow[]): UsageQuotaRow[] {
  if (facts[0]?.key.startsWith('zcode.')) {
    return facts.filter((fact) => fact.key === 'zcode.gift')
  }
  return facts
}
