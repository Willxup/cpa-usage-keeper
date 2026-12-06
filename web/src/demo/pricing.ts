import type { ModelPricingConfig, PricingPriceBranch, UsageEvent } from '@/lib/types'
import { weekdayAndMinute } from './timezone'

// 计价仅依赖事件字段，不依赖查询数据池，保持生成和重算共用同一纯函数。
type PriceableEvent = UsageEvent & { time: number; keyId: string; identityId: string }

// 保存校验和实际计价共用正式规则字段到事件属性的映射。
export const pricingRuleFields = new Map<string, keyof PriceableEvent>([
  ['api_group_key', 'keyId'], ['model', 'model'], ['auth_index', 'identityId'],
  ['model_alias', 'model_alias'], ['service_tier', 'service_tier'], ['response_service_tier', 'response_service_tier'],
  ['reasoning_effort', 'reasoning_effort'], ['endpoint', 'endpoint'], ['executor_type', 'executor_type'],
])

export const DEEPSEEK_FLASH = 'deepseek-v4.1-flash'

// 生成与同步边界保留合理小数位，避免二进制运算尾数进入响应。
export const decimal = (value: number) => Number(value.toFixed(12))

export function defaultPrice(model: string, index: number): ModelPricingConfig {
  const isDeepSeek = model === DEEPSEEK_FLASH
  return {
    model, pricing_style: model.startsWith('claude') ? 'claude' : 'openai',
    base_prices: isDeepSeek ? { input: 0.3, output: 1.2, cache_read: 0.006, cache_write: 0 }
      : { input: (10 + index) / 10, output: (40 + index) / 10, cache_read: 0.1, cache_write: 1.25 },
    model_multiplier: 1, conditional_multipliers: [],
    branches: isDeepSeek ? [
      { id: 'off-peak-morning', name: 'OFF-PEAK', days: 'weekday', context: { type: 'all' }, period: { type: 'window', start: '01:00', end: '04:00' }, prices: { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 } },
      { id: 'off-peak-afternoon', name: 'OFF-PEAK', days: 'weekday', context: { type: 'all' }, period: { type: 'window', start: '06:00', end: '10:00' }, prices: { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 } },
    ] : [],
  }
}

// 采用同一事件的已脱敏维度、输入量和 Demo 响应时区（UTC）匹配规则。
function matches(branch: PricingPriceBranch, event: PriceableEvent): boolean {
  const value = event.tokens.input_tokens, context = branch.context
  if (context.type === 'gt' && value <= context.threshold) return false
  if (context.type === 'lte' && value > context.threshold) return false
  if (context.type === 'range' && (value < context.min || value > context.max)) return false
  const local = weekdayAndMinute(event.time), weekday = local.weekday !== 0 && local.weekday !== 6
  if (branch.days === 'weekday' && !weekday) return false
  if (branch.days === 'weekend' && weekday) return false
  if (branch.period.type === 'window') {
    const minute = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m }
    const now = local.minute, start = minute(branch.period.start), end = minute(branch.period.end)
    if (start < end ? now < start || now >= end : now < start && now >= end) return false
  }
  return true
}

export function priceEvent(event: PriceableEvent, config: ModelPricingConfig): number {
  const price = config.branches.find(branch => matches(branch, event))?.prices ?? config.base_prices
  const t = event.tokens
  const multiplier = config.conditional_multipliers.reduce((n, rule) => {
    const field = pricingRuleFields.get(rule.key.trim().toLowerCase())
    return field && (event[field] ?? '') === rule.value.trim() ? n * rule.multiplier : n
  }, config.model_multiplier)
  return decimal((Math.max(0, t.input_tokens - t.cache_read_tokens - t.cache_creation_tokens) * price.input + t.output_tokens * price.output + t.cache_read_tokens * price.cache_read + t.cache_creation_tokens * price.cache_write) * multiplier / 1000000)
}
