import { useCallback, useId, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { DateTimeField } from '@/components/ui/DateTimeField'
import { Input } from '@/components/ui/Input'
import { PillSwitcher } from '@/components/ui/PillSwitcher'
import type { UsageSubscriptionBilling, UsageSubscriptionBillingInput, UsageSubscriptionBillingInterval } from '@/lib/types'
import {
  addSubscriptionBillingCycleToWallClock,
  subscriptionBillingCycleLabel,
  subscriptionBillingNowWallClock,
  subscriptionBillingRenewButtonKey,
  subscriptionBillingWallClock,
} from './credentialSubscriptionBilling'
import { useSubscriptionClock } from './CredentialSubscriptionTimer'
import styles from './CredentialSections.module.scss'

export type SubscriptionCycleChoice = 'month-1' | 'month-3' | 'year-1' | 'custom' | 'existing'

/** 编辑弹框里的订阅草稿；periodEnd 为 null 表示没有订阅信息。 */
export interface SubscriptionBillingDraft {
  autoRenew: boolean
  cycle: SubscriptionCycleChoice
  customDays: string
  /** 后端已有、但不属于预设的周期（例如接口写入的 2 个月），未改动时原样保存。 */
  existing?: { interval: UsageSubscriptionBillingInterval; count: number }
  periodEnd: string | null
}

const PRESET_CYCLES: Record<Exclude<SubscriptionCycleChoice, 'custom' | 'existing'>, { interval: UsageSubscriptionBillingInterval; count: number }> = {
  'month-1': { interval: 'month', count: 1 },
  'month-3': { interval: 'month', count: 3 },
  'year-1': { interval: 'year', count: 1 },
}

export function subscriptionBillingDraftOf(billing: UsageSubscriptionBilling | null | undefined): SubscriptionBillingDraft {
  if (!billing) {
    return { autoRenew: false, cycle: 'month-1', customDays: '', periodEnd: null }
  }
  const preset = (Object.entries(PRESET_CYCLES) as [SubscriptionCycleChoice, { interval: UsageSubscriptionBillingInterval; count: number }][])
    .find(([, cycle]) => cycle.interval === billing.interval && cycle.count === billing.interval_count)?.[0]
  const cycle: SubscriptionCycleChoice = preset ?? (billing.interval === 'day' ? 'custom' : 'existing')
  return {
    autoRenew: billing.auto_renew,
    cycle,
    customDays: billing.interval === 'day' ? String(billing.interval_count) : '',
    existing: cycle === 'existing' ? { interval: billing.interval, count: billing.interval_count } : undefined,
    periodEnd: subscriptionBillingWallClock(billing.current_period_end),
  }
}

/** 草稿对应的周期；自定义天数不是 1–3650 的整数时返回 null。 */
export function subscriptionBillingDraftCycle(draft: SubscriptionBillingDraft): { interval: UsageSubscriptionBillingInterval; count: number } | null {
  if (draft.cycle === 'existing') return draft.existing ?? null
  if (draft.cycle !== 'custom') return PRESET_CYCLES[draft.cycle]
  const days = /^\d+$/.test(draft.customDays.trim()) ? Number(draft.customDays.trim()) : NaN
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? { interval: 'day', count: days } : null
}

/** 转成提交给后端的设置；没有到期时间时为 null（清除或保持未设置），周期无效时为 undefined。 */
export function subscriptionBillingDraftInput(draft: SubscriptionBillingDraft): UsageSubscriptionBillingInput | null | undefined {
  if (draft.periodEnd === null) return null
  const cycle = subscriptionBillingDraftCycle(draft)
  if (!cycle) return undefined
  return { auto_renew: draft.autoRenew, interval: cycle.interval, interval_count: cycle.count, current_period_end: draft.periodEnd }
}

interface CredentialSubscriptionEditorProps {
  draft: SubscriptionBillingDraft
  onChange: (draft: SubscriptionBillingDraft) => void
  disabled: boolean
  /** 保存因自定义天数无效被拦下后为 true，此时空的天数框也标红。 */
  showCycleError?: boolean
  timeZone?: string
  locale?: string
}

export function CredentialSubscriptionEditor({ draft, onChange, disabled, showCycleError = false, timeZone, locale }: CredentialSubscriptionEditorProps) {
  const { t } = useTranslation()
  const customDaysInput = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (showCycleError) customDaysInput.current?.focus()
  }, [showCycleError])
  const renewalLabelId = useId()
  const cycleLabelId = useId()
  const nowMs = useSubscriptionClock()
  const nowWallClock = subscriptionBillingNowWallClock(timeZone, nowMs)
  const cycle = subscriptionBillingDraftCycle(draft)
  const cycleLabel = cycle ? subscriptionBillingCycleLabel({ interval: cycle.interval, interval_count: cycle.count }) : null
  // 是否已过期按点击时刻判断：编辑框停留期间跨过到期时间，也从点击时起算，而不是从上次时钟刷新起算。
  const bumpDraft = useCallback(() => {
    const draftCycle = subscriptionBillingDraftCycle(draft)
    if (!draftCycle || !draft.periodEnd) return
    const bumped = addSubscriptionBillingCycleToWallClock(draft.periodEnd, subscriptionBillingNowWallClock(timeZone, Date.now()), draftCycle.interval, draftCycle.count)
    if (bumped) onChange({ ...draft, periodEnd: bumped })
  }, [draft, onChange, timeZone])
  const cycleOptions = [
    { value: 'month-1' as const, label: t('usage_stats.credentials_subscription_billing_cycle_month', { count: 1 }) },
    { value: 'month-3' as const, label: t('usage_stats.credentials_subscription_billing_cycle_month', { count: 3 }) },
    { value: 'year-1' as const, label: t('usage_stats.credentials_subscription_billing_cycle_year', { count: 1 }) },
    { value: 'custom' as const, label: t('usage_stats.credentials_subscription_billing_cycle_custom') },
  ]

  return (
    <fieldset className={styles.credentialSubscriptionEditor} disabled={disabled} data-credential-subscription-editor="">
      <legend className={styles.credentialSubscriptionEditorTitle}>{t('usage_stats.credentials_subscription_billing_title')}</legend>
      <div className={styles.credentialEditStatusRow}>
        <span id={renewalLabelId}>{t('usage_stats.credentials_subscription_billing_renewal_label')}</span>
        <PillSwitcher
          variant="compact"
          ariaLabelledBy={renewalLabelId}
          value={draft.autoRenew ? 'auto' : 'manual'}
          onChange={(value) => onChange({ ...draft, autoRenew: value === 'auto' })}
          options={[
            { value: 'manual', label: t('usage_stats.credentials_subscription_billing_mode_manual'), disabled },
            { value: 'auto', label: t('usage_stats.credentials_subscription_billing_mode_auto'), disabled },
          ]}
        />
      </div>
      <div className={styles.credentialSubscriptionCycleRow}>
        <span id={cycleLabelId}>{t('usage_stats.credentials_subscription_billing_cycle_label')}</span>
        <div className={styles.credentialSubscriptionCycleControls}>
          <PillSwitcher
            variant="compact"
            ariaLabelledBy={cycleLabelId}
            value={draft.cycle === 'existing' ? null : draft.cycle}
            onChange={(value) => onChange({ ...draft, cycle: value })}
            options={cycleOptions.map((option) => ({ ...option, disabled }))}
          />
          {draft.cycle === 'custom' && (
            <span className={styles.credentialSubscriptionCustomDays}>
              <Input
                variant="subtle"
                size="sm"
                ref={customDaysInput}
                inputMode="numeric"
                value={draft.customDays}
                aria-label={t('usage_stats.credentials_subscription_billing_custom_days_label')}
                invalid={cycle === null && (showCycleError || draft.customDays.trim() !== '')}
                onChange={(event) => onChange({ ...draft, customDays: event.target.value })}
              />
              <span>{t('usage_stats.credentials_subscription_billing_custom_days_suffix')}</span>
            </span>
          )}
        </div>
      </div>
      <DateTimeField
        label={t(draft.autoRenew ? 'usage_stats.credentials_subscription_billing_period_end_label_auto' : 'usage_stats.credentials_subscription_billing_period_end_label_manual')}
        value={draft.periodEnd}
        onChange={(periodEnd) => onChange({ ...draft, periodEnd })}
        placeholder={t('usage_stats.credentials_subscription_billing_period_end_placeholder')}
        initialMonth={nowWallClock.slice(0, 7)}
        locale={locale}
        disabled={disabled}
        hint={t('usage_stats.credentials_subscription_billing_period_end_hint', { timeZone: timeZone || 'UTC' })}
        labels={{
          previousMonth: t('usage_stats.range_custom_previous_month'),
          nextMonth: t('usage_stats.range_custom_next_month'),
          hour: t('usage_stats.credentials_subscription_billing_hour'),
          minute: t('usage_stats.credentials_subscription_billing_minute'),
          second: t('usage_stats.credentials_subscription_billing_second'),
        }}
        trailing={cycle && cycleLabel && (
          // 草稿顺延只改输入框里的日期，保存后才生效；未过期顺延、已过期从现在起算。
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled || !draft.periodEnd}
            aria-label={t('usage_stats.credentials_subscription_billing_bump_aria', { cycle: t(cycleLabel.key, { count: cycleLabel.count }) })}
            data-credential-subscription-bump=""
            onClick={bumpDraft}
          >
            {t(subscriptionBillingRenewButtonKey(cycle.interval), { count: cycle.count })}
          </Button>
        )}
      />
      {draft.periodEnd !== null && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className={styles.credentialSubscriptionClear}
          disabled={disabled}
          data-credential-subscription-clear=""
          onClick={() => onChange({ ...draft, periodEnd: null })}
        >
          {t('usage_stats.credentials_subscription_billing_clear')}
        </Button>
      )}
    </fieldset>
  )
}
