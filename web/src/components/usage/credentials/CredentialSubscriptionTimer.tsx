import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip'
import { IconRefreshCw } from '@/components/ui/icons'
import type { UsageSubscriptionBilling, UsageSubscriptionBillingSnapshot } from '@/lib/types'
import { formatCredentialTimestamp } from './credentialViewModels'
import {
  buildSubscriptionBillingView,
  subscriptionBillingCycleLabel,
  subscriptionBillingRemainingKey,
  subscriptionBillingRenewButtonKey,
} from './credentialSubscriptionBilling'
import styles from './CredentialSubscription.module.scss'
import sectionStyles from './CredentialSections.module.scss'

export const SUBSCRIPTION_RENEW_UNDO_WINDOW_MS = 5_000
const SUBSCRIPTION_CLOCK_INTERVAL_MS = 60_000

/** 续订成功后撤销所需的条件：续订后的到期时间和续订前快照。 */
export interface SubscriptionRenewal {
  expectedPeriodEnd: string
  previous: UsageSubscriptionBillingSnapshot
}

interface CredentialSubscriptionTimerProps {
  billing: UsageSubscriptionBilling
  displayName: string
  readOnly?: boolean
  className?: string
  /** 卡片和列表只在需要处理时露出续订按钮；详情抽屉对手动续订始终提供。 */
  renewVisibility?: 'reminder' | 'always'
  onRenew?: () => Promise<SubscriptionRenewal | null>
  onUndo?: (renewal: SubscriptionRenewal) => Promise<void>
}

// 分钟级时钟只驱动剩余文案和色调切换，不触发任何请求。
export function useSubscriptionClock() {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), SUBSCRIPTION_CLOCK_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])
  return nowMs
}

/**
 * 续订与撤销的共用状态：请求进行中只允许一次操作；续订成功后 5 秒内可撤销，
 * 到期时间被列表刷新或其他标签页改动后撤销条件随即失效。卡片、列表和详情抽屉共用。
 */
export function useSubscriptionRenewal({ billing, readOnly, onRenew, onUndo }: {
  billing: UsageSubscriptionBilling
  readOnly: boolean
  onRenew?: () => Promise<SubscriptionRenewal | null>
  onUndo?: (renewal: SubscriptionRenewal) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [renewal, setRenewal] = useState<SubscriptionRenewal | null>(null)
  const busyRef = useRef(false)

  useEffect(() => {
    if (!renewal) return
    const timer = window.setTimeout(() => setRenewal(null), SUBSCRIPTION_RENEW_UNDO_WINDOW_MS)
    return () => window.clearTimeout(timer)
  }, [renewal])

  const undoAvailable = renewal !== null && renewal.expectedPeriodEnd === billing.current_period_end && Boolean(onUndo) && !readOnly

  const run = useCallback(async (action: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await action()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  return {
    busy,
    undoAvailable,
    canRenew: !billing.auto_renew && !readOnly && Boolean(onRenew) && !undoAvailable,
    renew: () => run(async () => {
      const result = await onRenew?.()
      if (result) setRenewal(result)
    }),
    undo: () => run(async () => {
      if (!renewal || !onUndo) return
      await onUndo(renewal)
      setRenewal(null)
    }),
  }
}

export function CredentialSubscriptionTimer({ billing, displayName, readOnly = false, className, renewVisibility = 'reminder', onRenew, onUndo }: CredentialSubscriptionTimerProps) {
  const { t } = useTranslation()
  const nowMs = useSubscriptionClock()
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur } = usePortalTooltip({ maxWidth: 320 })
  const renewalState = useSubscriptionRenewal({ billing, readOnly, onRenew, onUndo })

  const view = buildSubscriptionBillingView(billing, nowMs)
  if (!view) return null

  const cycle = subscriptionBillingCycleLabel(billing)
  const cycleText = t(cycle.key, { count: cycle.count })
  const remainingText = t(subscriptionBillingRemainingKey(view.remaining, billing.auto_renew), { count: view.remaining.count })
  const periodEndText = formatCredentialTimestamp(billing.current_period_end) ?? billing.current_period_end
  const tooltipLines = [
    t(billing.auto_renew ? 'usage_stats.credentials_subscription_billing_renews_at' : 'usage_stats.credentials_subscription_billing_expires_at', { time: periodEndText }),
    `${t('usage_stats.credentials_subscription_billing_cycle_summary', { cycle: cycleText })} · ${t(billing.auto_renew ? 'usage_stats.credentials_subscription_billing_mode_auto' : 'usage_stats.credentials_subscription_billing_mode_manual')}`,
  ]
  const showRenew = renewalState.canRenew && (renewVisibility === 'always' || view.showInlineRenew)

  return (
    <span className={`${styles.subscriptionTimer} ${className ?? ''}`.trim()} data-subscription-tone={view.tone}>
      <span
        className={styles.subscriptionChip}
        tabIndex={0}
        aria-label={`${t('usage_stats.credentials_subscription_billing_title')}: ${remainingText}. ${tooltipLines.join('. ')}`}
        data-subscription-chip=""
        onMouseEnter={(event) => showOnMouseEnter(tooltipLines, event.currentTarget)}
        onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
        onFocus={(event) => showOnFocus(tooltipLines, event.currentTarget)}
        onBlur={(event) => hideOnBlur(event.currentTarget)}
      >
        {billing.auto_renew && <IconRefreshCw size={11} className={styles.subscriptionAutoIcon} aria-hidden="true" />}
        {/* 过期后进度恒为 0，空轨道不再提供信息；省下的宽度保证卡片底栏在最窄两列布局下仍是一行。 */}
        {view.tone !== 'expired' && (
          <span className={styles.subscriptionTrack} aria-hidden="true">
            <span className={styles.subscriptionFill} style={{ width: `${Math.round(view.progress * 1000) / 10}%` }} />
          </span>
        )}
        <span className={styles.subscriptionText}>{remainingText}</span>
      </span>
      {showRenew && (
        <button
          type="button"
          className={styles.subscriptionRenewButton}
          data-subscription-renew=""
          disabled={renewalState.busy}
          aria-busy={renewalState.busy}
          aria-label={t('usage_stats.credentials_subscription_billing_renew_aria', { name: displayName, cycle: cycleText })}
          onClick={() => void renewalState.renew()}
        >
          {t(subscriptionBillingRenewButtonKey(billing.interval), { count: billing.interval_count })}
        </button>
      )}
      {renewalState.undoAvailable && (
        <button
          type="button"
          className={`${styles.subscriptionRenewButton} ${styles.subscriptionUndoButton}`}
          data-subscription-undo=""
          disabled={renewalState.busy}
          aria-busy={renewalState.busy}
          aria-label={t('usage_stats.credentials_subscription_billing_undo_aria', { name: displayName })}
          onClick={() => void renewalState.undo()}
        >
          {t('usage_stats.credentials_subscription_billing_undo')}
        </button>
      )}
      <PortalTooltip tooltip={tooltip} className={sectionStyles.credentialExpiryTooltip} />
    </span>
  )
}
