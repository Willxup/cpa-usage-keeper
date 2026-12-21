import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isReducedMotionPreferred, useCredentialFirstReveal } from '../../FirstRevealMotion'
import { IconInfo } from '@/components/ui/icons'
import { PortalTooltip, usePortalTooltip, useTooltipDismiss } from '@/components/ui/PortalTooltip'
import quotaCostIcon from '@/assets/icons/quota-cost.svg'
import quotaTokenIcon from '@/assets/icons/quota-token.svg'
import styles from './CredentialQuota.module.scss'
import { capitalize } from '../credentialMetrics'
import type { UsageQuotaRow } from '@/lib/types'
import type { CredentialRow, DisplayQuota } from '../credentialViewModels'
import { useQuotaClock } from '../../quotas/useQuotaClock'
import { overviewQuotaFacts } from './credentialQuotaFacts'
import { credentialQuotaPanelItems, formatPluginQuotaErrorDisplay, formatQuotaErrorDisplay, formatQuotaResetDuration, formatQuotaResetLabel, formatQuotaWindowUsageAriaLabel, formatQuotaBillingUsageAriaLabel, formatQuotaBillingUsageText, quotaWindowUsageForMode, type AntigravityQuotaGroupItem } from './quotaPresentation'

export type QuotaUsageMode = 'current' | 'estimated'

export function CredentialQuotaPanel({ row, quotaUsageMode, timeZone, variant = 'full', tooltipEnabled = true, clockOffset }: { row: CredentialRow; clockOffset?: number; quotaUsageMode: QuotaUsageMode; timeZone?: string; variant?: 'full' | 'compact' | 'detail'; tooltipEnabled?: boolean }) {
  const { t } = useTranslation()
  const now = useQuotaClock(clockOffset)
  const compact = variant === 'compact'

  // 限额区域按加载、错误、刷新中、无缓存、可展示数据的顺序降级。
  if (row.quotaLoading) {
    return <div className={styles.credentialQuotaStateSlot}><div className={styles.credentialQuotaState}>{t('usage_stats.credentials_quota_loading')}</div></div>
  }
  if (row.quotaError) {
    const errorDisplay = row.identity.plugin_quota_supported
      ? formatPluginQuotaErrorDisplay(row.quotaError, t)
      : formatQuotaErrorDisplay(row.quotaError)
    return (
      <div className={styles.credentialQuotaStateSlot}>
        <div className={styles.credentialQuotaErrorSummary} title={errorDisplay.title}>
          {errorDisplay.code && <span className={styles.credentialQuotaErrorCode}>{errorDisplay.code}</span>}
          <span className={styles.credentialQuotaErrorMessage}>{errorDisplay.message}</span>
        </div>
      </div>
    )
  }
  if (row.refreshStatus === 'queued' || row.refreshStatus === 'running') {
    return <div className={styles.credentialQuotaStateSlot}><div className={styles.credentialQuotaRefreshStatus}>{t(`usage_stats.credentials_refresh_status_${row.refreshStatus}`)}</div></div>
  }
  const balances = row.quota.filter((item) => item.scope === 'balance')
  const facts = variant === 'detail' ? balances : overviewQuotaFacts(balances)
  if (row.displayQuotas.length === 0 && facts.length === 0) {
    return <div className={styles.credentialQuotaStateSlot}><div className={styles.credentialQuotaState}>{t('usage_stats.credentials_quota_unavailable')}</div></div>
  }

  const items = credentialQuotaPanelItems(row.displayQuotas)
  return (
    <div className={`${styles.credentialQuotaPanel} ${compact ? styles.credentialQuotaCompact : ''}`.trim()} data-credential-quota-variant={variant}>
      {items.length > 0 && <div className={styles.credentialQuotaBars}>
        {/* 只有 canonical Antigravity 组提升为共享标题；其它 provider 继续沿用原始扁平 QuotaBar。 */}
        {items.map((item, index) => item.kind === 'group'
          ? <AntigravityQuotaGroup key={item.renderKey} compact={compact} tooltipEnabled={tooltipEnabled} group={item} quotaUsageMode={quotaUsageMode} timeZone={timeZone} now={now} />
          : <QuotaBar key={item.quota.key} tooltipEnabled={tooltipEnabled} fullWidth={compact && !item.tooltipAlignRight && items[index + 1]?.kind !== 'quota'} quota={item.quota} quotaUsageMode={quotaUsageMode} timeZone={timeZone} now={now} tooltipAlignRight={item.tooltipAlignRight} />)}
      </div>}
      {facts.length > 0 && (
        <dl className={styles.credentialQuotaFacts}>
          {facts.map((fact) => <QuotaFact key={fact.key} fact={fact} detail={variant === 'detail'} single={facts.length === 1} timeZone={timeZone} />)}
        </dl>
      )}
    </div>
  )
}

// 余额和补充信息不进入窗口进度、用量或预估逻辑。分母仅用于展示。
function QuotaFact({ fact, detail, single, timeZone }: { fact: UsageQuotaRow; detail: boolean; single: boolean; timeZone?: string }) {
  const { t } = useTranslation()
  const dedicated = fact.key.match(/^qoder\.dedicated_credits_(\d+)$/)
  let label = fact.label || t(`usage_stats.credentials_quota_${fact.key.replaceAll('.', '_')}`)
  if (dedicated && (!detail || fact.label === `Dedicated credits ${dedicated[1]}` || fact.label === `dedicated_credits_${dedicated[1]}`)) {
    label = t('usage_stats.credentials_quota_qoder_dedicated_number', { number: dedicated[1] })
  } else if (!detail && fact.key === 'qoder.dedicated_credits') {
    label = t('usage_stats.credentials_quota_qoder_dedicated_credits')
  }
  const amount = fact.remaining?.toLocaleString('en-US', fact.metric === 'usd'
    ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
    : { maximumFractionDigits: 6 })
  const value = fact.displayLimit && amount ? `${amount} / ${fact.displayLimit}` : amount
  const time = formatQuotaResetLabel(fact.expiresAt || fact.resetAt || '', timeZone)
  const title = fact.expiresAt ? t('usage_stats.credentials_expiry_tooltip', { value: time }) : t('usage_stats.credentials_quota_resets_at', { time })
  if (!detail && single && fact.key.startsWith('doubaowork.card')) {
    label = t('usage_stats.credentials_quota_doubaowork_card')
  }
  return (
    <div data-quota-fact={fact.key} title={time ? title : undefined}>
      <dt>{label}</dt>
      <dd>{fact.key.startsWith('qoder.') && fact.metric !== 'credits'
        ? `${value} ${fact.metric}`
        : t(`usage_stats.credentials_quota_value_${fact.metric}`, { value })}</dd>
    </div>
  )
}

function AntigravityQuotaGroup({ group, quotaUsageMode, timeZone, now, compact = false, tooltipEnabled = true }: { group: AntigravityQuotaGroupItem; now: number; quotaUsageMode: QuotaUsageMode; timeZone?: string; compact?: boolean; tooltipEnabled?: boolean }) {
  return (
    <div className={styles.credentialQuotaGroupBlock} data-quota-group={group.groupKey}>
      <div className={styles.credentialQuotaGroupHeader}>
        <QuotaGroupLabel label={group.groupLabel} description={group.groupDescription} />
      </div>
      <div className={styles.credentialQuotaGroupBars}>
        {group.quotas.map((quota, index) => (
          <QuotaBar key={quota.key} tooltipEnabled={tooltipEnabled} fullWidth={compact && group.quotas.length % 2 === 1 && index === group.quotas.length - 1} quota={quota} quotaUsageMode={quotaUsageMode} timeZone={timeZone} now={now} showGroupMetadata={false} />
        ))}
      </div>
    </div>
  )
}

function QuotaBar({ quota, quotaUsageMode, timeZone, now, showGroupMetadata = true, tooltipAlignRight = false, tooltipEnabled = true, fullWidth = false }: { quota: DisplayQuota; now: number; quotaUsageMode: QuotaUsageMode; timeZone?: string; showGroupMetadata?: boolean; tooltipAlignRight?: boolean; tooltipEnabled?: boolean; fullWidth?: boolean }) {
  const { t } = useTranslation()
  const { quotaFirstReveal } = useCredentialFirstReveal()
  const hasBar = !(quota.usageBreakdown?.length && quota.barPercent === null)
  // 挂载时处于首显窗口的进度条自行锁定并播完动画，避免 680ms 闸门关闭时截断晚到行。
  const [enterAnimating, setEnterAnimating] = useState(
    () => quotaFirstReveal && hasBar && !isReducedMotionPreferred(),
  )
  // 条宽使用剩余额度百分比，颜色跟随剩余风险状态从绿到黄到红。
  const percent = quota.barPercent ?? 0
  const width = `${Math.max(0, Math.min(100, percent))}%`
  const percentLabel = quota.barPercent === null ? '' : `${Math.round(quota.barPercent)}%`
  const resetLabel = quota.resetText ? formatQuotaResetLabel(quota.resetText, timeZone) : ''
  const resetPassed = quota.resetText && Date.parse(quota.resetText) <= now
  const resetDuration = resetPassed
    ? t('key_quota.reset_passed_short')
    : quota.resetText ? formatQuotaResetDuration(quota.resetText, now) : ''
  const billingUsage = quota.billingUsage
  const windowUsage = billingUsage ? undefined : quotaWindowUsageForMode(quota, quotaUsageMode)

  return (
    <div className={`${styles.credentialQuotaBarBlock} ${tooltipAlignRight ? styles.credentialQuotaBarTooltipRight : ''} ${fullWidth ? styles.credentialQuotaWindowFull : ''}`.trim()} data-quota-key={quota.key}>
      <div className={styles.credentialQuotaBarHeader}>
        <span className={`${styles.credentialQuotaLabelGroup} ${quota.usageBreakdown?.length ? styles.credentialQuotaLabelWithInfo : ''}`.trim()}>
          <span>{quota.label}</span>
          {Boolean(quota.usageBreakdown?.length) && <QuotaUsageBreakdownInfo quota={quota} enabled={tooltipEnabled} />}
        </span>
        {(resetDuration || percentLabel) && (
          <span className={styles.credentialQuotaValueGroup}>
            {resetDuration && (resetLabel
              ? <QuotaResetCountdown duration={resetDuration} resetLabel={resetLabel} enabled={tooltipEnabled} />
              : <span className={styles.credentialQuotaResetDuration}>{resetDuration}</span>)}
            {percentLabel && <strong>{percentLabel}</strong>}
          </span>
        )}
      </div>
      {hasBar && <div className={styles.credentialQuotaTrack} data-quota-bar="true">
        <span
          className={`${styles.credentialQuotaFill} ${enterAnimating ? styles.credentialQuotaFillEnter : ''} ${styles[`credentialQuotaFill${capitalize(quota.status)}`]}`.trim()}
          style={{ width }}
          onAnimationEnd={() => setEnterAnimating(false)}
        />
      </div>}
      <div className={styles.credentialQuotaMeta}>
        {showGroupMetadata && quota.scope === 'quota_group' && quota.groupLabel && (
          <QuotaGroupLabel label={quota.groupLabel} description={quota.groupDescription} />
        )}
        {billingUsage && (
          <strong className={styles.credentialQuotaWindowUsage} aria-label={formatQuotaBillingUsageAriaLabel(t, billingUsage)}>
            <span className={styles.credentialQuotaUsageMetric}>
              <img src={quotaCostIcon} alt="" aria-hidden="true" />
              <span>{formatQuotaBillingUsageText(billingUsage)}</span>
            </span>
          </strong>
        )}
        {windowUsage && (
          <strong className={styles.credentialQuotaWindowUsage} data-quota-window-usage aria-label={formatQuotaWindowUsageAriaLabel(t, windowUsage)}>
            <span className={styles.credentialQuotaUsageMetric} data-quota-metric="tokens">
              <img src={quotaTokenIcon} alt="" aria-hidden="true" />
              <span>{windowUsage.tokens}</span>
            </span>
            <span className={styles.credentialQuotaUsageMetric} data-quota-metric="cost">
              <img src={quotaCostIcon} alt="" aria-hidden="true" />
              <span>{windowUsage.cost}</span>
            </span>
          </strong>
        )}
      </div>
    </div>
  )
}

function QuotaResetCountdown({ duration, resetLabel, enabled = true }: { duration: string; resetLabel: string; enabled?: boolean }) {
  const { t } = useTranslation()
  const tooltipId = useId()
  const anchorRef = useRef<HTMLButtonElement>(null)
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = usePortalTooltip({ trackAnchor: true })
  const label = t('usage_stats.credentials_quota_resets_at', { time: resetLabel })
  const lines = [label]

  useEffect(() => {
    if (!enabled) dismiss()
  }, [enabled, dismiss])

  useTooltipDismiss({ open: enabled && tooltip !== null, dismiss, outsidePointer: { anchorRef, capture: false } })

  return <>
    <button
      ref={anchorRef}
      type="button"
      className={`${styles.credentialQuotaResetDuration} ${styles.credentialQuotaCountdown}`}
      data-quota-reset-countdown="true"
      aria-label={label}
      aria-describedby={enabled && tooltip ? tooltipId : undefined}
      onMouseEnter={(event) => { if (enabled) showOnMouseEnter(lines, event.currentTarget) }}
      onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
      onFocus={(event) => { if (enabled) showOnFocus(lines, event.currentTarget) }}
      onBlur={(event) => hideOnBlur(event.currentTarget)}
      onClick={(event) => { if (enabled) showOnFocus(lines, event.currentTarget) }}
    >{duration}</button>
    {/* 文本始终使用当前额度快照；悬停期间刷新不会留下旧重置时间。 */}
    <PortalTooltip tooltip={enabled && tooltip ? { ...tooltip, lines } : null} id={tooltipId} />
  </>
}

function QuotaUsageBreakdownInfo({ quota, enabled = true }: { quota: DisplayQuota; enabled?: boolean }) {
  const { t } = useTranslation()
  const tooltipId = useId()
  const anchorRef = useRef<HTMLButtonElement>(null)
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = usePortalTooltip()
  const formatUsed = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value)
    ? `${Math.round(Math.max(0, Math.min(100, value)) * 100) / 100}%`
    : t('usage_stats.credentials_quota_usage_unknown')
  const lines = [
    t('usage_stats.credentials_quota_shared_usage'),
    `${t('usage_stats.credentials_quota_total_used')}: ${formatUsed(quota.percent)}`,
    ...(quota.usageBreakdown ?? []).map((item) => `${item.product}: ${formatUsed(item.usedPercent)}`),
    t('usage_stats.credentials_quota_shared_usage_note'),
  ]

  useEffect(() => {
    if (!enabled) dismiss()
  }, [enabled, dismiss])

  useTooltipDismiss({ open: enabled && tooltip !== null, dismiss, outsidePointer: { anchorRef, capture: false } })

  return <>
    <button
      ref={anchorRef}
      type="button"
      className={styles.credentialQuotaInfoButton}
      aria-label={t('usage_stats.credentials_quota_shared_usage')}
      aria-describedby={enabled && tooltip ? tooltipId : undefined}
      onMouseEnter={(event) => { if (enabled) showOnMouseEnter(lines, event.currentTarget) }}
      onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
      onFocus={(event) => { if (enabled) showOnFocus(lines, event.currentTarget) }}
      onBlur={(event) => hideOnBlur(event.currentTarget)}
      onClick={(event) => { if (enabled) showOnFocus(lines, event.currentTarget) }}
    >
      <IconInfo width="1em" height="1em" />
    </button>
    {/* 保留浮层位置，文本始终来自当前缓存快照，避免后台刷新后仍显示旧用量。 */}
    <PortalTooltip tooltip={enabled && tooltip ? { ...tooltip, lines } : null} id={tooltipId} />
  </>
}

function QuotaGroupLabel({ label, description }: { label: string; description?: string }) {
  const tooltipId = useId()
  const hasDescription = Boolean(description?.trim())
  return (
    <span
      className={styles.credentialQuotaGroupTooltipTarget}
      tabIndex={hasDescription ? 0 : undefined}
      aria-describedby={hasDescription ? tooltipId : undefined}
    >
      <span className={styles.credentialQuotaGroupLabel}>{label}</span>
      {hasDescription && (
        <span id={tooltipId} className={styles.credentialQuotaGroupTooltip} role="tooltip">
          {description}
        </span>
      )}
    </span>
  )
}

