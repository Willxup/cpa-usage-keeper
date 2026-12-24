import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChartSurface, PortalTooltip, QuestionMarkHelp, usePortalTooltip, type PortalTooltipContent } from '@/components/ui'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import { resolveSourceBrand } from '@/lib/brands'
import type {
  SubscriptionQuotaAnalysisResponse,
  SubscriptionQuotaCycleItem,
  SubscriptionQuotaPoolItem,
} from '@/lib/types'
import { formatCompactNumber } from '@/utils/usage'
import {
  calculateSubscriptionAccountValuation,
  calculateSubscriptionQuotaSummary,
  formatSubscriptionPlanPriceUSD,
  formatSubscriptionQuotaUsd,
  formatSubscriptionReturnMultiple,
  resolveReturnMultipleTier,
  type SubscriptionAccountValuation,
} from '@/utils/usage/subscriptionPlanPrices'
import { createZonedPartsReader, getIntlTimeZone, type ZonedParts } from '@/utils/usage/timeLabels'
import { resolveSubscriptionBadge, SubscriptionBadge } from '../shared/SubscriptionBadge'
import styles from './SubscriptionQuotaValueCard.module.scss'

export interface SubscriptionQuotaValueCardProps {
  data: SubscriptionQuotaAnalysisResponse | null | undefined
  loading: boolean
  error?: string
}

interface DateYMD {
  year: number
  month: number
  day: number
}

const pad2 = (value: number) => String(value).padStart(2, '0')

function parseIsoDateLiteral(value: string): DateYMD | null {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

// 严格基于后端响应 timezone 格式化周期日期，确保 TZ=UTC 或跨时区浏览器下展示口径与项目时区一致。
function createCycleDateReader(timezone?: string): (iso: string) => DateYMD | null {
  const resolvedTimeZone = getIntlTimeZone(timezone)
  let readZonedParts: ((timestampMs: number) => ZonedParts) | null = null
  if (resolvedTimeZone) {
    try {
      readZonedParts = createZonedPartsReader(resolvedTimeZone)
    } catch {
      readZonedParts = null
    }
  }
  return (iso: string) => {
    if (!iso) return null
    if (readZonedParts) {
      const timestampMs = Date.parse(iso)
      if (Number.isFinite(timestampMs)) {
        const parts = readZonedParts(timestampMs)
        return { year: parts.year, month: parts.month, day: parts.day }
      }
    }
    return parseIsoDateLiteral(iso)
  }
}

function formatCycleDateRange(
  cycle: SubscriptionQuotaCycleItem,
  readDate: (iso: string) => DateYMD | null,
): string {
  const start = readDate(cycle.effective_started_at)
  const endSource = cycle.status === 'current'
    ? (cycle.reset_at || cycle.effective_ended_at)
    : cycle.effective_ended_at
  const end = readDate(endSource)
  if (!start || !end) {
    return `${cycle.effective_started_at || '—'} – ${endSource || '—'}`
  }
  if (start.year !== end.year) {
    return `${start.year}/${pad2(start.month)}/${pad2(start.day)} – ${end.year}/${pad2(end.month)}/${pad2(end.day)}`
  }
  return `${pad2(start.month)}/${pad2(start.day)} – ${pad2(end.month)}/${pad2(end.day)}`
}

interface TooltipController {
  tooltipId: string
  activeTargetId: string | null
  isOpen: boolean
  showOnMouseEnter: (content: PortalTooltipContent, anchor: HTMLElement, targetId: string) => void
  hideOnMouseLeave: (anchor: HTMLElement) => void
  showOnFocus: (content: PortalTooltipContent, anchor: HTMLElement, targetId: string) => void
  hideOnBlur: (anchor: HTMLElement) => void
  dismiss: () => boolean
}

function TooltipTriggerSpan({
  targetId,
  tooltipController,
  buildContent,
  className,
  ariaLabel,
  dataAttributes,
  children,
}: {
  targetId: string
  tooltipController: TooltipController
  buildContent: () => PortalTooltipContent
  className?: string
  ariaLabel?: string
  dataAttributes?: Record<string, string | undefined>
  children: ReactNode
}) {
  const pointerTypeRef = useRef<string | null>(null)
  const isTargetOpen = Boolean(tooltipController.isOpen && tooltipController.activeTargetId === targetId)

  return (
    <span
      className={className}
      tabIndex={0}
      aria-label={ariaLabel}
      aria-describedby={isTargetOpen ? tooltipController.tooltipId : undefined}
      {...dataAttributes}
      onPointerDown={(event) => {
        pointerTypeRef.current = event.pointerType
      }}
      onMouseEnter={(event) => {
        if (pointerTypeRef.current !== 'touch') {
          tooltipController.showOnMouseEnter(buildContent(), event.currentTarget, targetId)
        }
      }}
      onMouseLeave={(event) => {
        if (pointerTypeRef.current !== 'touch') {
          tooltipController.hideOnMouseLeave(event.currentTarget)
        }
      }}
      onFocus={(event) => {
        if (!pointerTypeRef.current) {
          tooltipController.showOnFocus(buildContent(), event.currentTarget, targetId)
        }
      }}
      onBlur={(event) => {
        pointerTypeRef.current = null
        tooltipController.hideOnBlur(event.currentTarget)
      }}
      onClick={(event) => {
        if (pointerTypeRef.current === 'touch' || pointerTypeRef.current === 'pen') {
          event.stopPropagation()
          if (isTargetOpen) {
            tooltipController.dismiss()
          } else {
            tooltipController.showOnFocus(buildContent(), event.currentTarget, targetId)
          }
        }
      }}
    >
      {children}
    </span>
  )
}

function IncompleteCostText({
  text,
  incomplete,
  targetId,
  tooltipController,
  className,
  incompleteHint,
  dataAttributes,
}: {
  text: string
  incomplete: boolean
  targetId: string
  tooltipController: TooltipController
  className?: string
  incompleteHint: string
  dataAttributes?: Record<string, string | undefined>
}) {
  if (!incomplete) {
    return (
      <span className={className} {...dataAttributes}>
        {text}
      </span>
    )
  }

  return (
    <TooltipTriggerSpan
      targetId={targetId}
      tooltipController={tooltipController}
      buildContent={() => [incompleteHint]}
      className={[styles.incompleteTarget, className ?? ''].filter(Boolean).join(' ')}
      ariaLabel={`${text} (${incompleteHint})`}
      dataAttributes={{ 'data-cost-incomplete': 'true', ...dataAttributes }}
    >
      {text}
      <span className={styles.costIncomplete} aria-hidden="true">*</span>
    </TooltipTriggerSpan>
  )
}

function resolveUsageFillClass(avgUsedPercent: number): string {
  if (avgUsedPercent >= 70) return styles.usageFillHigh
  if (avgUsedPercent >= 35) return styles.usageFillMedium
  return styles.usageFillLow
}

function resolveReturnBadgeClass(multiple: number): string {
  const tier = resolveReturnMultipleTier(multiple)
  if (tier === 'high') return styles.returnBadgeHigh
  if (tier === 'medium') return styles.returnBadgeMedium
  return styles.returnBadgeLow
}

function getPoolSectionLabel(pool: SubscriptionQuotaPoolItem, index: number): string {
  return pool.group_label || pool.group_key || `#${index + 1}`
}

export function SubscriptionQuotaValueCard({
  data,
  loading,
  error = '',
}: SubscriptionQuotaValueCardProps) {
  const { t } = useTranslation()
  const tooltipId = `subscription-quota-tooltip-${useId()}`
  const activeAnchorRef = useRef<HTMLElement | null>(null)
  const tableScrollerRef = useRef<HTMLDivElement | null>(null)
  const [activeTargetId, setActiveTargetId] = useState<string | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const {
    tooltip,
    showOnMouseEnter: rawShowOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus: rawShowOnFocus,
    hideOnBlur,
    dismiss: rawDismiss,
  } = usePortalTooltip({ trackAnchor: true, maxWidth: 360 })

  const showOnMouseEnter = useCallback((content: PortalTooltipContent, anchor: HTMLElement, targetId: string) => {
    activeAnchorRef.current = anchor
    setActiveTargetId(targetId)
    rawShowOnMouseEnter(content, anchor)
  }, [rawShowOnMouseEnter])

  const showOnFocus = useCallback((content: PortalTooltipContent, anchor: HTMLElement, targetId: string) => {
    activeAnchorRef.current = anchor
    setActiveTargetId(targetId)
    rawShowOnFocus(content, anchor)
  }, [rawShowOnFocus])

  const dismiss = useCallback(() => {
    activeAnchorRef.current = null
    setActiveTargetId(null)
    return rawDismiss()
  }, [rawDismiss])

  // 浮层内容是打开时的快照。账号换档或语言切换后，不能继续显示旧周期和金额。
  useEffect(() => () => {
    if (activeAnchorRef.current) dismiss()
  }, [data, t, dismiss])

  const tooltipOpen = tooltip !== null
  useEffect(() => {
    if (!tooltipOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (!activeAnchorRef.current?.contains(event.target as Node)) {
        dismiss()
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismiss()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [tooltipOpen, dismiss])

  const tooltipController = useMemo<TooltipController>(() => ({
    tooltipId,
    activeTargetId,
    isOpen: tooltipOpen,
    showOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus,
    hideOnBlur,
    dismiss,
  }), [tooltipId, activeTargetId, tooltipOpen, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss])

  const accountValuations = useMemo(
    () => (data?.items ?? []).map(calculateSubscriptionAccountValuation),
    [data],
  )
  const summary = useMemo(
    () => calculateSubscriptionQuotaSummary(accountValuations),
    [accountValuations],
  )
  const readCycleDate = useMemo(
    () => createCycleDateReader(data?.timezone),
    [data?.timezone],
  )

  const hasData = accountValuations.length > 0
  const hasPricingIssue = summary.hasIncompleteCost || summary.hasCostStale
  const costMissingText = t('usage_stats.credentials_quota_history_cost_missing')
  const costIncompleteHint = t('usage_stats.credentials_quota_history_cost_incomplete')

  const syncTableScrolled = useCallback((scroller: HTMLDivElement | null) => {
    const next = Boolean(scroller && scroller.scrollLeft > 1)
    setScrolled((prev) => (prev === next ? prev : next))
  }, [])

  useEffect(() => {
    const scroller = tableScrollerRef.current
    if (!hasData || !scroller) return
    const handleSync = () => syncTableScrolled(scroller)
    const frameId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(handleSync)
      : null
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(handleSync)
      observer.observe(scroller)
      if (scroller.firstElementChild) {
        observer.observe(scroller.firstElementChild)
      }
    }
    window.addEventListener('resize', handleSync)
    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId)
      }
      observer?.disconnect()
      window.removeEventListener('resize', handleSync)
    }
  }, [hasData, accountValuations, syncTableScrolled])

  const formatPoolSettledSummary = useCallback((pool: SubscriptionQuotaPoolItem): string | null => {
    if (pool.settled_points <= 0) return null
    if (pool.tokens_per_point != null) {
      return t('usage_stats.analysis_subscription_quota_tooltip_settled_summary', {
        points: pool.settled_points,
        tokens: formatCompactNumber(pool.tokens_per_point),
      })
    }
    return t('usage_stats.analysis_subscription_quota_tooltip_settled_points_only', {
      points: pool.settled_points,
    })
  }, [t])

  const renderPerPointPoolDetails = useCallback((pool: SubscriptionQuotaPoolItem): ReactNode => (
    <>
      {pool.cycles.length > 0 ? (
        <ul className={styles.tooltipList}>
          {pool.cycles.map((cycle) => {
            const isCurrent = cycle.status === 'current'
            const costLabel = cycle.cost_stale
              ? costMissingText
              : cycle.cost_per_point_usd != null
                ? `${formatSubscriptionQuotaUsd(cycle.cost_per_point_usd)}${cycle.cost_incomplete ? '*' : ''}`
                : '—'
            const tokenLabel = cycle.tokens_per_point != null
              ? `${formatCompactNumber(cycle.tokens_per_point)} Token/1%`
              : null
            return (
              <li key={cycle.id} className={styles.tooltipCycleRow}>
                <div className={styles.tooltipCycleMeta}>
                  <span className={styles.tooltipCycleRange}>
                    {formatCycleDateRange(cycle, readCycleDate)}
                  </span>
                  <span className={`${styles.tooltipCycleStatus} ${isCurrent ? styles.tooltipCycleStatusCurrent : ''}`}>
                    {isCurrent
                      ? t('usage_stats.analysis_subscription_quota_cycle_current')
                      : t('usage_stats.analysis_subscription_quota_cycle_completed')}
                  </span>
                </div>
                <div className={styles.tooltipCycleValues}>
                  <span className={styles.tooltipCycleSecondary}>
                    {cycle.settled_points > 0
                      ? t('usage_stats.analysis_subscription_quota_tooltip_cycle_points', { points: cycle.settled_points })
                      : '0%'}
                  </span>
                  <span className={styles.tooltipCyclePrimary}>{costLabel}</span>
                  {tokenLabel ? <span className={styles.tooltipCycleSecondary}>{tokenLabel}</span> : null}
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}
      {pool.settled_points <= 0 ? (
        <div className={styles.tooltipHint}>
          {pool.usage_ready
            ? t('usage_stats.analysis_subscription_quota_tooltip_no_drops')
            : t('usage_stats.analysis_subscription_quota_tooltip_calculating')}
        </div>
      ) : null}
      {pool.cost_stale ? <div className={styles.tooltipWarning}>{costMissingText}</div> : null}
      {pool.cost_incomplete ? <div className={styles.tooltipWarning}>{costIncompleteHint}</div> : null}
    </>
  ), [costIncompleteHint, costMissingText, readCycleDate, t])

  const buildPerPointTooltip = useCallback((accountValuation: SubscriptionAccountValuation): ReactNode => {
    const { account, pools, accountCostPerPointUSD, costStale, costIncomplete } = accountValuation
    if (pools.length === 0) {
      return (
        <div className={styles.tooltipBody} data-subscription-quota-tooltip="per-point">
          <div className={styles.tooltipTitle}>{account.display_name}</div>
          <div className={styles.tooltipHint}>{t('usage_stats.analysis_subscription_quota_tooltip_no_samples')}</div>
        </div>
      )
    }
    // 单池账号沿用紧凑明细结构；多池账号按池分段列出单点价值与周期明细，保留构成透明度。
    if (pools.length === 1) {
      const { pool } = pools[0]
      const title = pool.group_label ? `${account.display_name} · ${pool.group_label}` : account.display_name
      const settledSummary = formatPoolSettledSummary(pool)

      return (
        <div className={styles.tooltipBody} data-subscription-quota-tooltip="per-point">
          <div className={styles.tooltipHeader}>
            <div className={styles.tooltipTitle}>{title}</div>
            {settledSummary ? <div className={styles.tooltipSubtitle}>{settledSummary}</div> : null}
          </div>
          {renderPerPointPoolDetails(pool)}
        </div>
      )
    }

    const accountPerPointSummary = costStale
      ? costMissingText
      : accountCostPerPointUSD != null
        ? `${formatSubscriptionQuotaUsd(accountCostPerPointUSD)}/1%${costIncomplete ? '*' : ''}`
        : '—'

    return (
      <div className={styles.tooltipBody} data-subscription-quota-tooltip="per-point">
        <div className={styles.tooltipHeader}>
          <div className={styles.tooltipTitle}>{account.display_name}</div>
          <div className={styles.tooltipSubtitle}>
            {`${t('usage_stats.analysis_subscription_quota_col_per_point')}: ${accountPerPointSummary}`}
          </div>
        </div>
        {pools.map((poolValuation, poolIndex) => {
          const { pool } = poolValuation
          const sectionLabel = getPoolSectionLabel(pool, poolIndex)
          const poolRateLabel = pool.cost_stale
            ? costMissingText
            : poolValuation.costPerPointUSD != null
              ? `${formatSubscriptionQuotaUsd(poolValuation.costPerPointUSD)}/1%${pool.cost_incomplete ? '*' : ''}`
              : '—'
          const settledSummary = formatPoolSettledSummary(pool)

          return (
            <div
              key={`${pool.group_key || 'pool'}:${poolIndex}`}
              className={styles.tooltipPoolSection}
              data-tooltip-pool-section={pool.group_key || String(poolIndex)}
            >
              <div className={styles.tooltipPoolHeader}>
                <div className={styles.tooltipPoolTitle}>{`${sectionLabel} · ${poolRateLabel}`}</div>
                {settledSummary ? <div className={styles.tooltipPoolMeta}>{settledSummary}</div> : null}
              </div>
              {renderPerPointPoolDetails(pool)}
            </div>
          )
        })}
      </div>
    )
  }, [costMissingText, formatPoolSettledSummary, renderPerPointPoolDetails, t])

  const renderWeeklyUsagePoolCycles = useCallback((pool: SubscriptionQuotaPoolItem): ReactNode => {
    const completedCycles = pool.cycles.filter((cycle) => cycle.status !== 'current')
    const currentCycle = pool.cycles.find((cycle) => cycle.status === 'current')
    const currentUsedPercent = pool.current_used_percent ?? currentCycle?.used_percent ?? null

    return (
      <>
        {completedCycles.length > 0 || currentCycle ? (
          <ul className={styles.tooltipList}>
            {currentCycle ? (
              <li key={currentCycle.id} className={styles.tooltipCycleRow}>
                <div className={styles.tooltipCycleMeta}>
                  <span className={styles.tooltipCycleRange}>
                    {formatCycleDateRange(currentCycle, readCycleDate)}
                  </span>
                  <span className={`${styles.tooltipCycleStatus} ${styles.tooltipCycleStatusCurrent}`}>
                    {t('usage_stats.analysis_subscription_quota_cycle_current')}
                  </span>
                </div>
                <div className={styles.tooltipCycleValues}>
                  <span className={styles.tooltipCyclePrimary}>
                    {currentUsedPercent != null ? `${currentUsedPercent}%` : '—'}
                  </span>
                </div>
              </li>
            ) : null}
            {completedCycles.map((cycle) => (
              <li key={cycle.id} className={styles.tooltipCycleRow}>
                <div className={styles.tooltipCycleMeta}>
                  <span className={styles.tooltipCycleRange}>
                    {formatCycleDateRange(cycle, readCycleDate)}
                  </span>
                  <span className={styles.tooltipCycleStatus}>
                    {t('usage_stats.analysis_subscription_quota_cycle_completed')}
                  </span>
                </div>
                <div className={styles.tooltipCycleValues}>
                  <span className={styles.tooltipCyclePrimary}>
                    {cycle.used_percent != null ? `${cycle.used_percent}%` : '—'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {completedCycles.length === 0 ? (
          <div className={styles.tooltipHint}>
            {t('usage_stats.analysis_subscription_quota_tooltip_no_completed_weeks')}
          </div>
        ) : null}
      </>
    )
  }, [readCycleDate, t])

  // 顶部副标统一单次标明「周均已用 / Avg weekly used」，明细行仅保留纯净百分比数字，避免逐行重复前缀词。
  const buildWeeklyUsageTooltip = useCallback((accountValuation: SubscriptionAccountValuation): ReactNode => {
    const { account, pools, accountAvgUsedPercent } = accountValuation

    if (pools.length === 1) {
      const { pool } = pools[0]
      const title = pool.group_label ? `${account.display_name} · ${pool.group_label}` : account.display_name
      const avgPercentLabel = pool.avg_used_percent != null ? `${Math.round(pool.avg_used_percent)}%` : '—'

      return (
        <div className={styles.tooltipBody} data-subscription-quota-tooltip="weekly-usage">
          <div className={styles.tooltipHeader}>
            <div className={styles.tooltipTitle}>{title}</div>
            <div className={styles.tooltipSubtitle}>
              {t('usage_stats.analysis_subscription_quota_tooltip_avg_weekly_used', { percent: avgPercentLabel })}
            </div>
          </div>
          {renderWeeklyUsagePoolCycles(pool)}
        </div>
      )
    }

    const accountAvgLabel = accountAvgUsedPercent != null ? `${Math.round(accountAvgUsedPercent)}%` : '—'

    return (
      <div className={styles.tooltipBody} data-subscription-quota-tooltip="weekly-usage">
        <div className={styles.tooltipHeader}>
          <div className={styles.tooltipTitle}>{account.display_name}</div>
          <div className={styles.tooltipSubtitle}>
            {t('usage_stats.analysis_subscription_quota_tooltip_avg_weekly_used', { percent: accountAvgLabel })}
          </div>
        </div>
        {pools.map((poolValuation, poolIndex) => {
          const { pool } = poolValuation
          const sectionLabel = getPoolSectionLabel(pool, poolIndex)
          const poolAvgLabel = pool.avg_used_percent != null && Number.isFinite(pool.avg_used_percent)
            ? `${Math.round(pool.avg_used_percent)}%`
            : '—'

          return (
            <div
              key={`${pool.group_key || 'pool'}:${poolIndex}`}
              className={styles.tooltipPoolSection}
              data-tooltip-pool-section={pool.group_key || String(poolIndex)}
            >
              <div className={styles.tooltipPoolHeader}>
                <div className={styles.tooltipPoolTitle}>{`${sectionLabel} · ${poolAvgLabel}`}</div>
              </div>
              {renderWeeklyUsagePoolCycles(pool)}
            </div>
          )
        })}
      </div>
    )
  }, [renderWeeklyUsagePoolCycles, t])

  const helpIntro = t('usage_stats.analysis_subscription_quota_help_intro')
  const helpFormula = t('usage_stats.analysis_subscription_quota_help_formula')
  const helpReturn = t('usage_stats.analysis_subscription_quota_help_return')

  return (
    <section
      className={`${styles.card} keeper-card-surface`}
      data-subscription-quota-card="true"
    >
      <div className={`${styles.cardHeader} keeper-card-heading`}>
        <div className={`${styles.cardTitleLine} keeper-card-title-track`}>
          <div className={styles.titleGroup}>
            <h2 className="keeper-card-title">{t('usage_stats.analysis_subscription_quota_title')}</h2>
            <QuestionMarkHelp
              label={t('usage_stats.analysis_subscription_quota_help_label')}
              description={`${helpIntro} ${helpFormula} ${helpReturn}`}
              positioning={{ align: 'start', maxWidth: 360, offset: 8, viewportPadding: 16 }}
            >
              <span className={styles.helpTooltipParagraph}>{helpIntro}</span>
              <span className={styles.helpTooltipParagraph}>{helpFormula}</span>
              <span className={styles.helpTooltipParagraph}>{helpReturn}</span>
            </QuestionMarkHelp>
          </div>
          <small className={`${styles.headerHint} ${hasPricingIssue ? styles.headerHintWarning : ''}`}>
            {hasPricingIssue
              ? t('usage_stats.credentials_quota_history_cost_unavailable')
              : t('usage_stats.analysis_subscription_quota_subtitle')}
          </small>
        </div>
      </div>

      {error && hasData ? (
        <div className={styles.inlineNotice} role="status">{error}</div>
      ) : null}

      {loading && !data ? (
        <div className={styles.emptyState}>{t('common.loading')}</div>
      ) : error && !hasData ? (
        <div className={styles.emptyState} role="status">{error}</div>
      ) : !hasData ? (
        <div className={styles.emptyState}>{t('usage_stats.no_data')}</div>
      ) : (
        <>
          <dl className={styles.summary} data-subscription-quota-summary="true">
            <div>
              <dt>{t('usage_stats.analysis_subscription_quota_summary_monthly_spend')}</dt>
              <dd data-summary-metric="monthly-spend">
                {formatSubscriptionPlanPriceUSD(summary.monthlyPlanSpendUSD)}
              </dd>
            </div>
            <div>
              <dt>{t('usage_stats.analysis_subscription_quota_summary_full_monthly_value')}</dt>
              <dd data-summary-metric="full-monthly-value">
                {summary.fullMonthlyValueUSD != null ? (
                  <IncompleteCostText
                    text={formatSubscriptionQuotaUsd(summary.fullMonthlyValueUSD)}
                    incomplete={summary.hasIncompleteCost}
                    targetId="summary-full-monthly"
                    tooltipController={tooltipController}
                    incompleteHint={costIncompleteHint}
                  />
                ) : summary.hasCostStale ? (
                  <span className={styles.missingValue}>{costMissingText}</span>
                ) : (
                  <span className={styles.emptyValue}>—</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('usage_stats.analysis_subscription_quota_summary_actual_monthly_value')}</dt>
              <dd data-summary-metric="actual-monthly-value">
                {summary.actualMonthlyValueUSD != null ? (
                  <IncompleteCostText
                    text={formatSubscriptionQuotaUsd(summary.actualMonthlyValueUSD)}
                    incomplete={summary.hasIncompleteActualCost}
                    targetId="summary-actual-monthly"
                    tooltipController={tooltipController}
                    incompleteHint={costIncompleteHint}
                  />
                ) : summary.hasCostStale ? (
                  <span className={styles.missingValue}>{costMissingText}</span>
                ) : (
                  <span className={styles.emptyValue}>—</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('usage_stats.analysis_subscription_quota_summary_blended_return')}</dt>
              <dd data-summary-metric="blended-return">
                {summary.blendedReturnMultiple != null ? (
                  <IncompleteCostText
                    text={formatSubscriptionReturnMultiple(summary.blendedReturnMultiple)}
                    incomplete={summary.hasIncompleteActualCost}
                    targetId="summary-blended-return"
                    tooltipController={tooltipController}
                    className={styles.summaryReturnValue}
                    incompleteHint={costIncompleteHint}
                  />
                ) : summary.hasCostStale ? (
                  <span className={styles.missingValue}>{costMissingText}</span>
                ) : (
                  <span className={styles.emptyValue}>—</span>
                )}
              </dd>
            </div>
          </dl>

          <ChartSurface className={styles.tableSurface}>
            <div
              ref={tableScrollerRef}
              className={styles.tableScroller}
              data-scrolled={hasData && scrolled ? 'true' : undefined}
              onScroll={(event) => syncTableScrolled(event.currentTarget)}
            >
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col" className={styles.colAccount}>
                      {t('usage_stats.analysis_subscription_quota_col_account')}
                    </th>
                    <th scope="col" className={styles.colPlan}>
                      {t('usage_stats.analysis_subscription_quota_col_plan')}
                    </th>
                    <th scope="col" className={styles.colPerPoint}>
                      {t('usage_stats.analysis_subscription_quota_col_per_point')}
                    </th>
                    <th scope="col" className={styles.colWeek}>
                      {t('usage_stats.analysis_subscription_quota_col_week_100')}
                    </th>
                    <th scope="col" className={styles.colFullMonth}>
                      {t('usage_stats.analysis_subscription_quota_col_month_100')}
                    </th>
                    <th scope="col" className={styles.colUsage}>
                      {t('usage_stats.analysis_subscription_quota_col_avg_weekly_usage')}
                    </th>
                    <th scope="col" className={styles.colActualMonth}>
                      {t('usage_stats.analysis_subscription_quota_col_actual_month')}
                    </th>
                    <th scope="col" className={styles.colReturn}>
                      {t('usage_stats.analysis_subscription_quota_col_return')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {accountValuations.map((accountValuation) => {
                    const {
                      account,
                      planPriceUSD,
                      pools,
                      accountCostPerPointUSD,
                      accountWeek100USD,
                      accountFullMonthlyUSD,
                      accountAvgUsedPercent,
                      avgActualMonthUSD,
                      actualReturnMultiple,
                      costIncomplete,
                      costStale,
                    } = accountValuation
                    const badgeModel = resolveSubscriptionBadge(account.subscription)
                    const showIncomplete = costIncomplete && !costStale && accountCostPerPointUSD != null
                    const perPointDisplay = costStale
                      ? costMissingText
                      : accountCostPerPointUSD != null
                        ? formatSubscriptionQuotaUsd(accountCostPerPointUSD)
                        : pools.length === 0 ? t('usage_stats.analysis_subscription_quota_no_samples') : '—'
                    const avgUsagePct = accountAvgUsedPercent != null && Number.isFinite(accountAvgUsedPercent)
                      ? Math.max(0, Math.min(100, accountAvgUsedPercent))
                      : null
                    const hasUsageTooltip = pools.some(
                      ({ pool }) => pool.cycles.length > 0 || pool.avg_used_percent != null || pool.current_used_percent != null,
                    )

                    const brand = resolveSourceBrand(account.provider)

                    return (
                      <tr key={account.identity_id} data-identity-id={account.identity_id}>
                        <th scope="row" className={styles.accountStickyCell}>
                          <div className={styles.accountCellInner}>
                            {/* 与其他列表一致直接用圆形品牌头像；未识别的供应商留出同宽占位，账号名保持对齐。 */}
                            {brand
                              ? <ProviderBrandIcon brand={brand} size={24} />
                              : <span className={styles.providerIconPlaceholder} aria-hidden="true" />}
                            <span className={styles.accountName} title={account.display_name}>
                              {account.display_name}
                            </span>
                          </div>
                        </th>

                        <td className={styles.planCell}>
                          <div className={styles.planCellInner}>
                            {badgeModel ? (
                              <SubscriptionBadge model={badgeModel} />
                            ) : (
                              <span className={styles.poolChip}>{account.subscription.plan}</span>
                            )}
                            <span className={styles.planPrice}>
                              {planPriceUSD != null
                                ? t('usage_stats.analysis_subscription_quota_price_per_month', {
                                  price: formatSubscriptionPlanPriceUSD(planPriceUSD),
                                })
                                : '—'}
                            </span>
                          </div>
                        </td>

                        <td>
                          <TooltipTriggerSpan
                            targetId={`per-point-${account.identity_id}`}
                            tooltipController={tooltipController}
                            buildContent={() => buildPerPointTooltip(accountValuation)}
                            className={styles.perPointTrigger}
                            ariaLabel={showIncomplete
                              ? `${t('usage_stats.analysis_subscription_quota_col_per_point')}: ${perPointDisplay} (${costIncompleteHint})`
                              : `${t('usage_stats.analysis_subscription_quota_col_per_point')}: ${perPointDisplay}`}
                            dataAttributes={{
                              'data-per-point-trigger': 'true',
                              'data-cost-incomplete': showIncomplete ? 'true' : undefined,
                            }}
                          >
                            <span className={costStale ? styles.missingValue : accountCostPerPointUSD == null ? styles.emptyValue : undefined}>
                              {perPointDisplay}
                            </span>
                            {showIncomplete ? (
                              <span className={styles.costIncomplete} aria-hidden="true">*</span>
                            ) : null}
                          </TooltipTriggerSpan>
                        </td>

                        <td data-col="week-100">
                          {costStale ? (
                            <span className={styles.missingValue}>{costMissingText}</span>
                          ) : accountWeek100USD != null ? (
                            <IncompleteCostText
                              text={formatSubscriptionQuotaUsd(accountWeek100USD)}
                              incomplete={costIncomplete}
                              targetId={`week100-${account.identity_id}`}
                              tooltipController={tooltipController}
                              className={styles.weekValue}
                              incompleteHint={costIncompleteHint}
                            />
                          ) : (
                            <span className={styles.emptyValue}>—</span>
                          )}
                        </td>

                        <td data-col="month-100">
                          {costStale ? (
                            <span className={styles.missingValue}>{costMissingText}</span>
                          ) : accountFullMonthlyUSD != null ? (
                            <IncompleteCostText
                              text={formatSubscriptionQuotaUsd(accountFullMonthlyUSD)}
                              incomplete={costIncomplete}
                              targetId={`month100-${account.identity_id}`}
                              tooltipController={tooltipController}
                              className={styles.fullMonthValue}
                              incompleteHint={costIncompleteHint}
                            />
                          ) : (
                            <span className={styles.emptyValue}>—</span>
                          )}
                        </td>

                        <td className={styles.usageCell}>
                          {hasUsageTooltip ? (
                            <TooltipTriggerSpan
                              targetId={`weekly-usage-${account.identity_id}`}
                              tooltipController={tooltipController}
                              buildContent={() => buildWeeklyUsageTooltip(accountValuation)}
                              className={styles.usageTrigger}
                              ariaLabel={`${t('usage_stats.analysis_subscription_quota_col_avg_weekly_usage')}: ${avgUsagePct != null ? `${Math.round(avgUsagePct)}%` : '—'}`}
                              dataAttributes={{ 'data-weekly-usage-trigger': 'true' }}
                            >
                              {avgUsagePct != null ? (
                                <>
                                  <span className={styles.usageTrack} aria-hidden="true">
                                    <span
                                      className={`${styles.usageFill} ${resolveUsageFillClass(avgUsagePct)}`}
                                      style={{ width: `${avgUsagePct}%` }}
                                    />
                                  </span>
                                  <span className={styles.usagePercent}>{Math.round(avgUsagePct)}%</span>
                                </>
                              ) : (
                                <span className={styles.usagePendingDash}>—</span>
                              )}
                            </TooltipTriggerSpan>
                          ) : (
                            <span className={styles.emptyValue}>—</span>
                          )}
                        </td>

                        <td data-col="actual-month">
                          {costStale ? (
                            <span className={styles.missingValue}>{costMissingText}</span>
                          ) : avgActualMonthUSD != null ? (
                            <IncompleteCostText
                              text={formatSubscriptionQuotaUsd(avgActualMonthUSD)}
                              incomplete={costIncomplete}
                              targetId={`actual-month-${account.identity_id}`}
                              tooltipController={tooltipController}
                              className={styles.actualMonthValue}
                              incompleteHint={costIncompleteHint}
                            />
                          ) : (
                            <span className={styles.emptyValue}>—</span>
                          )}
                        </td>

                        <td className={styles.returnCell}>
                          {costStale ? (
                            <span className={styles.missingValue}>{costMissingText}</span>
                          ) : actualReturnMultiple != null ? (
                            <IncompleteCostText
                              text={formatSubscriptionReturnMultiple(actualReturnMultiple)}
                              incomplete={costIncomplete}
                              targetId={`return-${account.identity_id}`}
                              tooltipController={tooltipController}
                              className={`${styles.returnBadge} ${resolveReturnBadgeClass(actualReturnMultiple)}`}
                              incompleteHint={costIncompleteHint}
                              dataAttributes={{ 'data-return-multiple': 'true' }}
                            />
                          ) : (
                            <span className={styles.emptyValue}>—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </ChartSurface>
        </>
      )}

      <PortalTooltip id={tooltipId} tooltip={tooltip} className={styles.richTooltip} />
    </section>
  )
}
