import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import type { UsageSubscriptionBilling } from '@/lib/types'
import { formatCredentialTimestamp } from './credentialViewModels'
import {
  buildSubscriptionBillingView,
  subscriptionBillingCycleLabel,
  subscriptionBillingRemainingKey,
  subscriptionBillingRenewButtonKey,
  subscriptionBillingWallClock,
} from './credentialSubscriptionBilling'
import { useSubscriptionClock, useSubscriptionRenewal, type SubscriptionRenewal } from './CredentialSubscriptionTimer'
import drawerStyles from './CredentialDetailDrawer.module.scss'
import styles from './CredentialSubscription.module.scss'

interface CredentialSubscriptionSectionProps {
  billing: UsageSubscriptionBilling
  displayName: string
  readOnly: boolean
  /** 页面层保存的、仍在撤销窗口内的本行续订。 */
  renewal?: SubscriptionRenewal | null
  onEdit?: () => void
  onRenew?: () => Promise<SubscriptionRenewal | null>
  onUndo?: (renewal: SubscriptionRenewal) => Promise<void>
}

// 详情抽屉里的订阅区块：用户主动打开详情，手动续订的续订按钮始终可用；色调规则与卡片一致。
export function CredentialSubscriptionSection({ billing, displayName, readOnly, renewal: pendingRenewal = null, onEdit, onRenew, onUndo }: CredentialSubscriptionSectionProps) {
  const { t } = useTranslation()
  const nowMs = useSubscriptionClock()
  const renewal = useSubscriptionRenewal({ billing, readOnly, renewal: pendingRenewal, onRenew, onUndo })
  const view = buildSubscriptionBillingView(billing, nowMs)
  if (!view) return null

  const cycle = subscriptionBillingCycleLabel(billing)
  const cycleText = t(cycle.key, { count: cycle.count })
  const modeText = t(billing.auto_renew ? 'usage_stats.credentials_subscription_billing_mode_auto' : 'usage_stats.credentials_subscription_billing_mode_manual')
  const lastRenewedAt = billing.last_renewed_at
  // 未到期时前面已有“剩余 / 距下次续订”标签，读数只写时长，不用卡片上自带“后续订”的文案。
  const remaining = view.remaining.kind === 'days' || view.remaining.kind === 'hours'
  const remainingText = view.remainingParts
    ? t('usage_stats.credentials_subscription_billing_remaining_parts', { days: view.remainingParts.days, hours: view.remainingParts.hours })
    : t(subscriptionBillingRemainingKey(view.remaining, false), { count: view.remaining.count })
  const timeTitle = (iso: string) => formatCredentialTimestamp(iso) ?? iso
  // 区块里空间有限，显示到分钟；悬停标题里是带秒和时区的完整时间。
  const minuteText = (iso: string) => subscriptionBillingWallClock(iso).slice(0, 16)

  return (
    <section className={`${drawerStyles.overviewSection} ${styles.subscriptionSection}`} data-credential-overview-section="subscription" data-subscription-tone={view.tone}>
      <div className={drawerStyles.sectionHeading}>
        <h3>{t('usage_stats.credentials_subscription_billing_title')}</h3>
        <span className={styles.subscriptionSectionMeta}>{`${modeText} · ${t('usage_stats.credentials_subscription_billing_every', { cycle: cycleText })}`}</span>
        <span className={styles.subscriptionSectionActions}>
          {onEdit && !readOnly && (
            <Button type="button" variant="ghost" size="xs" className={styles.subscriptionSectionEdit} onClick={onEdit}
              aria-label={t('usage_stats.credentials_subscription_billing_edit_aria', { name: displayName })} data-credential-subscription-edit="">
              {t('common.edit')}
            </Button>
          )}
          {renewal.canRenew && (
            <button type="button" className={styles.subscriptionRenewButton} data-subscription-renew="" disabled={renewal.busy} aria-busy={renewal.busy}
              aria-label={t('usage_stats.credentials_subscription_billing_renew_aria', { name: displayName, cycle: cycleText })}
              onClick={() => void renewal.renew()}>
              {t(subscriptionBillingRenewButtonKey(billing.interval), { count: billing.interval_count })}
            </button>
          )}
          {renewal.undoAvailable && (
            <button type="button" className={`${styles.subscriptionRenewButton} ${styles.subscriptionUndoButton}`} data-subscription-undo="" disabled={renewal.busy} aria-busy={renewal.busy}
              aria-label={t('usage_stats.credentials_subscription_billing_undo_aria', { name: displayName })}
              onClick={() => void renewal.undo()}>
              {t('usage_stats.credentials_subscription_billing_undo')}
            </button>
          )}
        </span>
      </div>
      <div className={styles.subscriptionSectionRemaining}>
        {remaining ? (
          <span>
            <small>{t(billing.auto_renew ? 'usage_stats.credentials_subscription_billing_renews_in_label' : 'usage_stats.credentials_subscription_billing_remaining_label')}</small>
            <strong data-subscription-remaining="">{remainingText}</strong>
          </span>
        ) : (
          <strong data-subscription-remaining="">{remainingText}</strong>
        )}
        <small>{t('usage_stats.credentials_subscription_billing_period_total', { count: view.cycleDays })}</small>
      </div>
      <span className={styles.subscriptionSectionTrack} aria-hidden="true">
        <span className={styles.subscriptionFill} style={{ width: `${Math.round(view.progress * 1000) / 10}%` }} />
      </span>
      {/* 两端分别对应进度条的起点和终点；悬停可看带秒和时区的完整时间。 */}
      <div className={styles.subscriptionSectionEnds}>
        <span title={timeTitle(billing.current_period_start)}>{t('usage_stats.credentials_subscription_billing_period_start_short', { time: minuteText(billing.current_period_start) })}</span>
        <span title={timeTitle(billing.current_period_end)}>{t('usage_stats.credentials_subscription_billing_period_end_short', { time: minuteText(billing.current_period_end) })}</span>
      </div>
      <p className={styles.subscriptionSectionLast} title={lastRenewedAt ? timeTitle(lastRenewedAt) : undefined} data-subscription-last-renewed="">
        {lastRenewedAt && billing.last_renewed_by
          ? t('usage_stats.credentials_subscription_billing_last_renewed', {
            time: minuteText(lastRenewedAt),
            source: t(`usage_stats.credentials_subscription_billing_renewed_by_${billing.last_renewed_by}`),
          })
          : t('usage_stats.credentials_subscription_billing_never_renewed')}
      </p>
    </section>
  )
}
