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
  if (facts[0]?.key.startsWith('qoder.')) {
    const primary = facts.filter((fact) => fact.key === 'qoder.credits' || (fact.key === 'qoder.addon_credits' && hasBalance(fact)))
    if (primary.some(hasBalance)) return primary
    // 主池归零不等于账号耗尽；优先展示仍有余额的共享池或专属包，不合并不同单位。
    const available = facts.filter(hasBalance)
    return available.length ? available : primary.length ? primary : facts.slice(0, 1)
  }
  if (facts[0]?.key.startsWith('doubaowork.')) {
    const credits = facts.filter((fact) => !fact.key.startsWith('doubaowork.card'))
    const primary = credits.filter((fact) => !fact.key.startsWith('doubaowork.bonus') || hasBalance(fact))
    if (primary.some(hasBalance)) return primary
    // 卡券次数不能折成积分。没有剩余积分时才用卡券兜底，未知次数不按零处理。
    const cards = facts.filter((fact) => fact.key.startsWith('doubaowork.card') && fact.remaining !== 0)
    if (cards.length) return cards
    return primary.length ? primary : facts.slice(0, 1)
  }
  return facts
}

function hasBalance(fact: UsageQuotaRow) {
  return (fact.remaining ?? 0) > 0
}
