import { useEffect, useRef, useState } from 'react'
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
  /** 页面层保存的、仍在撤销窗口内的本行续订。 */
  renewal?: SubscriptionRenewal | null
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
 * 续订与撤销共用一个按钮：续订成功后同一个按钮变成“撤销”，撤销后变回续订，焦点留在原处。
 * 请求进行中只处理一次点击；用 aria-disabled 而不是 disabled，避免浏览器把焦点移出按钮。
 * 撤销窗口由页面层按凭证保存（见 useCredentialMutations），到期时间被刷新或他人改动后撤销条件随即失效。
 */
export function SubscriptionRenewalButton({ billing, displayName, readOnly, renewal, showRenew, onRenew, onUndo }: {
  billing: UsageSubscriptionBilling
  displayName: string
  readOnly: boolean
  renewal: SubscriptionRenewal | null
  /** 没有可撤销的续订时是否显示续订按钮；卡片只在提醒期和过期后显示，详情抽屉始终显示。 */
  showRenew: boolean
  onRenew?: () => Promise<SubscriptionRenewal | null>
  onUndo?: (renewal: SubscriptionRenewal) => Promise<void>
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const undoRenewal = renewal !== null && renewal.expectedPeriodEnd === billing.current_period_end && onUndo && !readOnly ? renewal : null
  const canRenew = showRenew && !billing.auto_renew && !readOnly && Boolean(onRenew)
  if (!undoRenewal && !canRenew) return null

  const run = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      if (undoRenewal) await onUndo?.(undoRenewal)
      else await onRenew?.()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const cycle = subscriptionBillingCycleLabel(billing)
  return (
    <button
      type="button"
      className={undoRenewal ? `${styles.subscriptionRenewButton} ${styles.subscriptionUndoButton}` : styles.subscriptionRenewButton}
      data-subscription-renew={undoRenewal ? undefined : ''}
      data-subscription-undo={undoRenewal ? '' : undefined}
      aria-disabled={busy || undefined}
      aria-busy={busy}
      aria-label={undoRenewal
        ? t('usage_stats.credentials_subscription_billing_undo_aria', { name: displayName })
        : t('usage_stats.credentials_subscription_billing_renew_aria', { name: displayName, cycle: t(cycle.key, { count: cycle.count }) })}
      onClick={() => void run()}
    >
      {undoRenewal ? t('usage_stats.credentials_subscription_billing_undo') : t(subscriptionBillingRenewButtonKey(billing.interval), { count: billing.interval_count })}
    </button>
  )
}

export function CredentialSubscriptionTimer({ billing, displayName, readOnly = false, className, renewal = null, onRenew, onUndo }: CredentialSubscriptionTimerProps) {
  const { t } = useTranslation()
  const nowMs = useSubscriptionClock()
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur } = usePortalTooltip({ maxWidth: 320 })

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
      <SubscriptionRenewalButton
        billing={billing}
        displayName={displayName}
        readOnly={readOnly}
        renewal={renewal}
        showRenew={view.showInlineRenew}
        onRenew={onRenew}
        onUndo={onUndo}
      />
      <PortalTooltip tooltip={tooltip} className={sectionStyles.credentialExpiryTooltip} />
    </span>
  )
}
