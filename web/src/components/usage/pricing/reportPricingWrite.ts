import i18n from '@/i18n'
import { notify } from '@/stores'

// 同一次编辑从校验、写入到重读共用一个位置，避免改正后还留下上一条错误。
export const pricingNotice = { key: 'pricing-write' }

// 写入已经成功；随后列表没能重新加载时说明画面可能过期，并提供重新加载入口。
export function reportPricingWrite(refreshed: boolean, message: string, reload: () => Promise<unknown>, operation: 'save' | 'delete' = 'save') {
  if (refreshed) {
    notify.success(message, pricingNotice)
    return
  }
  const warning = operation === 'delete' ? 'usage_stats.pricing_settings_deleted_refresh_failed' : 'usage_stats.pricing_settings_saved_refresh_failed'
  notify.warning(i18n.t(warning), {
    ...pricingNotice,
    action: { label: i18n.t('common.retry'), onClick: () => void reload() },
  })
}
