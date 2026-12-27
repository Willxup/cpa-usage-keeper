import { describe, expect, it } from 'vitest'
import i18n, { SUPPORTED_LANGUAGES } from '../index'

describe('complete pricing translations', () => {
  it('explains recalculation, partial failure and busy statistics in every supported language', () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const { usage_stats: usage, notification } = i18n.getResourceBundle(language, 'translation')
      expect(notification.costs_updating.trim()).not.toBe('')
      for (const key of ['pricing_recalculation_title', 'pricing_recalculation_impact',
        'pricing_recalculation_failed', 'pricing_settings_saved_refresh_failed']) {
        expect(usage[key].trim()).not.toBe('')
      }
    }
  })

  it('names tiered cache write labels and dynamic durations clearly in every supported language', () => {
    const defaultKey = 'usage_stats.pricing_settings_cache_write_default_tier'
    expect(i18n.t(defaultKey, { lng: 'en' })).toBe('Default Cache Write')
    expect(i18n.t(defaultKey, { lng: 'zh' })).toBe('默认缓存写入')
    expect(i18n.t(defaultKey, { lng: 'zh-TW' })).toBe('預設快取寫入')
    expect(i18n.t('usage_stats.pricing_settings_tiered_cache_write', { lng: 'en' })).toBe('Tiered Cache Write')
    expect(i18n.t('usage_stats.pricing_settings_tiered_cache_write', { lng: 'zh' })).toBe('分层缓存写入')
    expect(i18n.t('usage_stats.pricing_settings_tiered_cache_write', { lng: 'zh-TW' })).toBe('分層快取寫入')
    expect(i18n.t('usage_stats.pricing_settings_cache_write_tiered', { lng: 'en', duration: '5m' })).toBe('5m Cache Write')
    expect(i18n.t('usage_stats.pricing_settings_cache_write_tiered', { lng: 'en', duration: '1h' })).toBe('1h Cache Write')
    expect(i18n.t('usage_stats.pricing_settings_cache_write_tiered', { lng: 'en', duration: '30m' })).toBe('30m Cache Write')
    expect(i18n.t('usage_stats.pricing_settings_cache_write_tiered', { lng: 'en', duration: '12h' })).toBe('12h Cache Write')
    expect(i18n.t('usage_stats.pricing_settings_cache_write_tiered', { lng: 'zh', duration: '30m' })).toBe('30m 缓存写入')
    expect(i18n.t('usage_stats.pricing_settings_cache_write_tiered', { lng: 'zh-TW', duration: '12h' })).toBe('12h 快取寫入')
    expect(i18n.t('usage_stats.pricing_settings_cache_write', { lng: 'en' })).toBe('Cache Write')
    expect(i18n.t('usage_stats.pricing_settings_cache_write', { lng: 'zh' })).toBe('缓存写入')
    expect(i18n.t('usage_stats.pricing_settings_cache_write', { lng: 'zh-TW' })).toBe('快取寫入')
  })

  it('describes the multiplier without assuming a number of prices', () => {
    const key = 'usage_stats.pricing_settings_multiplier_hint'
    expect(i18n.t(key, { lng: 'en' })).toBe('Applied to all selected unit prices.')
    expect(i18n.t(key, { lng: 'zh' })).toBe('对选中的所有单价统一应用。')
    expect(i18n.t(key, { lng: 'zh-TW' })).toBe('對選取的所有單價統一套用。')
  })

  it('interpolates the saved model count without falling back to a key', () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const label = i18n.t('usage_stats.pricing_recalculation_model_count', { lng: language, count: 3 })
      expect(label).toContain('3')
      expect(label).not.toContain('pricing_recalculation_model_count')
    }
  })
})
