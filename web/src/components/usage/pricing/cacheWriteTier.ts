import type { PricingCacheWriteTier, PricingStyle } from '@/lib/types'

export type CacheWriteDurationLabel = '5m' | '1h' | '30m' | '12h'

export interface CacheWriteTierLabels {
  short: '5m' | '30m'
  long: '1h' | '12h'
}

// 仅在视图层按计价风格映射短/长档时长文案，不改变后端存储与计价合同。
export function cacheWriteTierLabels(style: PricingStyle): CacheWriteTierLabels {
  return style === 'claude' ? { short: '5m', long: '1h' } : { short: '30m', long: '12h' }
}

export function cacheWriteTierDuration(style: PricingStyle, tier: PricingCacheWriteTier): CacheWriteDurationLabel {
  return cacheWriteTierLabels(style)[tier]
}
