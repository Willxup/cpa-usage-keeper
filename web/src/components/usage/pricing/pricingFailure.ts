import type { TFunction } from 'i18next'
import { ApiError } from '@/lib/api'

// 保留输入框的定位及读屏说明，顶部只播报当前要修正的第一项。
export function pricingFieldErrorText(errors: Record<string, string>, t: TFunction): string {
  if (errors.model === 'required') return t('usage_stats.pricing_settings_error_model_required')
  const code = Object.values(errors)[0]
  const reason = ['required', 'duplicate', 'conflict', 'default_conflict', 'cross_day'].includes(code) ? code : 'invalid'
  return t(`usage_stats.pricing_settings_error_${reason}`)
}

const REASON_KEYS: Record<string, string> = {
  pricing_busy: 'notification.costs_updating',
  price_source_timeout: 'usage_stats.pricing_settings_sync_timeout',
}

// 后端只返回英文原文；按错误码给出本地化原因，未知原因退回该操作自己的说明。
export function pricingFailureText(failure: unknown, t: TFunction, fallbackKey: string): string {
  const known = failure instanceof ApiError && failure.code ? REASON_KEYS[failure.code] : undefined
  return t(known ?? fallbackKey)
}
