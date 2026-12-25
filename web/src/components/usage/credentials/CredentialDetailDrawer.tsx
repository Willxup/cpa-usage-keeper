import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { IconButton } from '@/components/ui/IconButton'
import { InlineNotice } from '@/components/ui/InlineNotice'
import { Modal } from '@/components/ui/Modal'
import { PortalTooltip, usePortalTooltip, useTooltipDismiss } from '@/components/ui/PortalTooltip'
import { Button } from '@/components/ui/Button'
import { IconRefreshCw } from '@/components/ui/icons'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import { brandLabel, resolveCredentialBrand, resolveSourceBrand } from '@/lib/brands'
import { RequestEventLogModal } from '@/components/usage/RequestEventLogModal'
import { ViewerDetailReads } from './credentialDetailReads'
import { ApiError, fetchErrorEvents, fetchUsageEvents, isCostsBusy } from '@/lib/api'
import type { ErrorEvent, UsageEvent, UsageEventRequestLogResponse, UsageIdentity } from '@/lib/types'
import { CredentialQuotaPanel } from './quota/CredentialQuotaPanel'
import { resolveCredentialQuotaHistoryProvider, supportsCredentialQuotaHistory } from './quota/credentialQuotaCapabilities'
import { CredentialErrorEventsList } from './CredentialErrorEventsList'
import { CredentialModelUsage } from './CredentialModelUsage'
import { CredentialRecentActivity } from './CredentialRecentActivity'
import { CredentialSubscriptionSection } from './CredentialSubscriptionSection'
import type { SubscriptionRenewal } from './CredentialSubscriptionTimer'
import { CredentialPriorityBadge } from './CredentialSectionShell'
import { cacheReadRateTone, credentialToneClassName, formatCredentialNumber, formatCredentialPercent, successRateTone } from './credentialMetrics'
import { CredentialSubscriptionBadge } from './CredentialSubscriptionBadge'
import { CredentialKimiSiteBadge } from './CredentialKimiSiteBadge'
import { CredentialRequestEventsList } from './CredentialRequestEventsList'
import { CodexQuotaHistoryPanel } from './CodexQuotaHistoryPanel'
import { formatCredentialTimestamp, type CredentialDetailSelection } from './credentialViewModels'
import styles from './CredentialDetailDrawer.module.scss'
import credentialStyles from './CredentialSections.module.scss'

const REQUEST_EVENTS_PAGE_SIZE = 50
const ERROR_EVENTS_PAGE_SIZE = 50

// Modal 在关闭动画期间保留内容快照；context 仍能通知快照内的请求立即停止。
const CredentialDetailOpenContext = createContext(false)

type CredentialDetailTab = 'overview' | 'quota-history' | 'requests' | 'errors'

interface CredentialDetailDrawerProps {
  open: boolean
  selection: CredentialDetailSelection | null
  timeZone?: string
  fallbackFocusRef?: RefObject<HTMLElement | null>
  onAuthRequired?: () => void
  onResetStats?: (id: string) => Promise<void>
  requestLogAccessEnabled?: boolean
  onRequestLogOpen?: (event: UsageEvent) => void
  requestLogLoadingEventId?: string | null
  requestLogResponse?: UsageEventRequestLogResponse | null
  requestLogError?: string
  onRequestLogClose?: () => void
  onRequestLogDownload?: (eventId: string) => void
  requestLogDownloading?: boolean
  /** 认证文件订阅：编辑打开页面层编辑弹框，续订和撤销走与卡片相同的接口。 */
  onEditSubscription?: () => void
  /** 撤销窗口内的续订，按 identity id 索引；与卡片共用，关闭抽屉后撤销入口仍在卡片上。 */
  subscriptionRenewals?: Readonly<Record<string, SubscriptionRenewal>>
  onRenewSubscription?: (identity: UsageIdentity) => Promise<SubscriptionRenewal | null>
  onUndoSubscriptionRenewal?: (identity: UsageIdentity, renewal: SubscriptionRenewal) => Promise<void>
  onClose: () => void
}

export function appendCredentialDetailEvents(
  currentEvents: readonly UsageEvent[],
  incomingEvents: readonly UsageEvent[],
): UsageEvent[] {
  const seen = new Set(currentEvents.map((event) => String(event.id ?? '').trim()).filter(Boolean))
  const merged = [...currentEvents]
  for (const event of incomingEvents) {
    const id = String(event.id ?? '').trim()
    if (id && seen.has(id)) continue
    if (id) seen.add(id)
    merged.push(event)
  }
  return merged
}

function appendCredentialErrorEvents(
  currentEvents: readonly ErrorEvent[],
  incomingEvents: readonly ErrorEvent[],
): ErrorEvent[] {
  const seen = new Set(currentEvents.map((event) => String(event.id ?? '').trim()).filter(Boolean))
  const merged = [...currentEvents]
  for (const event of incomingEvents) {
    const id = String(event.id ?? '').trim()
    if (id && seen.has(id)) continue
    if (id) seen.add(id)
    merged.push(event)
  }
  return merged
}

function resolveCredentialDetailAccountName(selection: CredentialDetailSelection): string | null {
  if (selection.kind !== 'credential') return null
  const { identity, displayName } = selection.row
  // 只有用户设置了别名时才补充原账号/邮箱名，避免与默认展示名、文件名或内部 auth_index 重复。
  if (!identity.alias?.trim()) return null
  const accountName = identity.name?.trim() ?? ''
  if (!accountName) return null
  const normalizedDisplayName = displayName.trim()
  const fileName = identity.file_name?.trim() ?? ''
  const authIndex = identity.identity.trim()
  if (accountName === normalizedDisplayName || accountName === fileName || accountName === authIndex) {
    return null
  }
  return accountName
}

export function CredentialDetailDrawer({
  open,
  selection,
  timeZone,
  fallbackFocusRef,
  onAuthRequired,
  onResetStats,
  requestLogAccessEnabled = false,
  onRequestLogOpen,
  requestLogLoadingEventId = null,
  requestLogResponse = null,
  requestLogError = '',
  onRequestLogClose,
  onRequestLogDownload,
  requestLogDownloading = false,
  onEditSubscription,
  subscriptionRenewals,
  onRenewSubscription,
  onUndoSubscriptionRenewal,
  onClose,
}: CredentialDetailDrawerProps) {
  const { t } = useTranslation()
  const openerRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (open) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    } else if (openerRef.current && !openerRef.current.isConnected) {
      // 正常回焦由 Modal 处理；刷新或筛选移走入口时回到当前区域的稳定筛选控件。
      fallbackFocusRef?.current?.focus()
    }
  }, [fallbackFocusRef, open])
  const overviewTabId = useId()
  const quotaHistoryTabId = useId()
  const requestsTabId = useId()
  const errorsTabId = useId()
  const overviewPanelId = useId()
  const quotaHistoryPanelId = useId()
  const requestsPanelId = useId()
  const errorsPanelId = useId()
  const overviewTabRef = useRef<HTMLButtonElement | null>(null)
  const quotaHistoryTabRef = useRef<HTMLButtonElement | null>(null)
  const requestsTabRef = useRef<HTMLButtonElement | null>(null)
  const errorsTabRef = useRef<HTMLButtonElement | null>(null)
  const [activeTab, setActiveTab] = useState<CredentialDetailTab>('overview')
  const [resetTarget, setResetTarget] = useState<{ id: string; name: string } | null>(null)
  const [resettingStats, setResettingStats] = useState(false)
  const [statsResetError, setStatsResetError] = useState('')
  const statsResetInFlight = useRef(false)
  const [events, setEvents] = useState<UsageEvent[]>([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [eventsLoadingMore, setEventsLoadingMore] = useState(false)
  const [eventsAutoLoadMore, setEventsAutoLoadMore] = useState(true)
  const [eventsError, setEventsError] = useState('')
  const [eventsNextCursor, setEventsNextCursor] = useState<string | null>(null)
  const firstPageControllerRef = useRef<AbortController | null>(null)
  const loadMoreControllerRef = useRef<AbortController | null>(null)
  const [errorEvents, setErrorEvents] = useState<ErrorEvent[]>([])
  const [errorEventsLoading, setErrorEventsLoading] = useState(false)
  const [errorEventsLoadingMore, setErrorEventsLoadingMore] = useState(false)
  const [errorEventsAutoLoadMore, setErrorEventsAutoLoadMore] = useState(true)
  const [errorEventsError, setErrorEventsError] = useState('')
  const [errorEventsNextCursor, setErrorEventsNextCursor] = useState<string | null>(null)
  const errorFirstPageControllerRef = useRef<AbortController | null>(null)
  const errorLoadMoreControllerRef = useRef<AbortController | null>(null)

  const row = selection?.row ?? null
  const identity = row?.identity ?? null
  const selectionKey = selection ? `${selection.kind}:${identity?.id || identity?.identity || ''}` : ''
  const viewer = useContext(ViewerDetailReads)
  const sourceFilter = identity?.identity?.trim() ?? ''
  const authTypeFilter = identity?.auth_type
  const identityId = String(identity?.id ?? '').trim()
  const confirmStatsReset = async () => {
    if (!resetTarget || !onResetStats || statsResetInFlight.current) return
    statsResetInFlight.current = true
    setResettingStats(true)
    setStatsResetError('')
    try {
      await onResetStats(resetTarget.id)
      setResetTarget(null)
    } catch {
      setStatsResetError(t('usage_stats.credentials_stats_reset_failed'))
    } finally {
      statsResetInFlight.current = false
      setResettingStats(false)
    }
  }
  const quotaHistoryProvider = selection?.kind === 'credential' ? resolveCredentialQuotaHistoryProvider(identity) : undefined
  const hasQuotaHistory = supportsCredentialQuotaHistory(selection)
  const availableTabs = useMemo<CredentialDetailTab[]>(() => hasQuotaHistory
    ? ['overview', 'quota-history', 'requests', 'errors']
    : ['overview', 'requests', 'errors'], [hasQuotaHistory])

  const resetRequestEvents = useCallback(() => {
    firstPageControllerRef.current?.abort()
    loadMoreControllerRef.current?.abort()
    firstPageControllerRef.current = null
    loadMoreControllerRef.current = null
    setEvents([])
    setEventsLoading(false)
    setEventsLoadingMore(false)
    setEventsAutoLoadMore(true)
    setEventsError('')
    setEventsNextCursor(null)
  }, [])

  const resetErrorEvents = useCallback(() => {
    errorFirstPageControllerRef.current?.abort()
    errorLoadMoreControllerRef.current?.abort()
    errorFirstPageControllerRef.current = null
    errorLoadMoreControllerRef.current = null
    setErrorEvents([])
    setErrorEventsLoading(false)
    setErrorEventsLoadingMore(false)
    setErrorEventsAutoLoadMore(true)
    setErrorEventsError('')
    setErrorEventsNextCursor(null)
  }, [])

  // 关闭动画继续使用 Modal 的内容快照；同步清理内部状态，保证下次打开不会提交上一凭证的数据。
  useLayoutEffect(() => {
    if (open) return
    setActiveTab('overview')
    resetRequestEvents()
    resetErrorEvents()
  }, [open, resetErrorEvents, resetRequestEvents])

  useEffect(() => {
    if (!open || !selectionKey) return
    setActiveTab('overview')
    resetRequestEvents()
    resetErrorEvents()
  }, [open, resetErrorEvents, resetRequestEvents, selectionKey])

  useEffect(() => {
    // 同一身份同步后可能切换类型；失去历史能力时立即退出标签。
    if (activeTab === 'quota-history' && !hasQuotaHistory) setActiveTab('overview')
  }, [activeTab, hasQuotaHistory])

  const loadFirstPage = useCallback(async () => {
    if (!open || activeTab !== 'requests' || !sourceFilter) return
    firstPageControllerRef.current?.abort()
    loadMoreControllerRef.current?.abort()
    loadMoreControllerRef.current = null
    const controller = new AbortController()
    firstPageControllerRef.current = controller
    setEventsLoading(true)
    setEventsLoadingMore(false)
    setEventsAutoLoadMore(true)
    setEventsError('')
    try {
      // 详情列表固定从当前凭证最近的原始事件开始，不继承外层页面的查询条件。
      const response = await (viewer?.requests ?? fetchUsageEvents)(undefined, controller.signal, {
        authType: authTypeFilter,
        pageSize: REQUEST_EVENTS_PAGE_SIZE,
        cursorMode: true,
        source: sourceFilter,
      })
      if (firstPageControllerRef.current !== controller) return
      setEvents(response.events)
      setEventsNextCursor(response.has_more === true ? response.next_cursor?.trim() || null : null)
    } catch (error) {
      if (controller.signal.aborted) return
      // 同一凭证的费用请求暂缓时保留最后一页；切换凭证会由 selectionKey 清空旧数据。
      if (!isCostsBusy(error)) {
        setEvents([])
        setEventsNextCursor(null)
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.()
        return
      }
      setEventsError(isCostsBusy(error) ? t('usage_stats.costs_busy')
        : error instanceof Error ? error.message : t('usage_stats.credentials_detail_requests_load_failed'))
    } finally {
      if (firstPageControllerRef.current === controller) {
        firstPageControllerRef.current = null
        setEventsLoading(false)
      }
    }
  }, [activeTab, authTypeFilter, onAuthRequired, open, sourceFilter, t, viewer])

  useEffect(() => {
    if (!open || activeTab !== 'requests') return
    void loadFirstPage()
    return () => {
      firstPageControllerRef.current?.abort()
      firstPageControllerRef.current = null
      loadMoreControllerRef.current?.abort()
      loadMoreControllerRef.current = null
    }
  }, [activeTab, loadFirstPage, open])

  const loadFirstErrorPage = useCallback(async () => {
    if (!open || activeTab !== 'errors' || !identityId) return
    errorFirstPageControllerRef.current?.abort()
    errorLoadMoreControllerRef.current?.abort()
    errorLoadMoreControllerRef.current = null
    const controller = new AbortController()
    errorFirstPageControllerRef.current = controller
    setErrorEventsLoading(true)
    setErrorEventsLoadingMore(false)
    setErrorEventsAutoLoadMore(true)
    setErrorEventsError('')
    try {
      // Errors API 使用 Keeper Identity ID 定位凭证，前端不接触 CPA auth_index 等敏感关联字段。
      const response = await (viewer?.errors ?? fetchErrorEvents)(identityId, controller.signal, undefined, ERROR_EVENTS_PAGE_SIZE)
      if (errorFirstPageControllerRef.current !== controller) return
      setErrorEvents(response.events)
      setErrorEventsNextCursor(response.has_more === true ? response.next_cursor?.trim() || null : null)
    } catch (error) {
      if (controller.signal.aborted) return
      setErrorEvents([])
      setErrorEventsNextCursor(null)
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.()
        return
      }
      setErrorEventsError(error instanceof Error ? error.message : t('usage_stats.credentials_detail_errors_load_failed'))
    } finally {
      if (errorFirstPageControllerRef.current === controller) {
        errorFirstPageControllerRef.current = null
        setErrorEventsLoading(false)
      }
    }
  }, [activeTab, identityId, onAuthRequired, open, t, viewer])

  useEffect(() => {
    if (!open || activeTab !== 'errors') return
    void loadFirstErrorPage()
    return () => {
      errorFirstPageControllerRef.current?.abort()
      errorFirstPageControllerRef.current = null
      errorLoadMoreControllerRef.current?.abort()
      errorLoadMoreControllerRef.current = null
    }
  }, [activeTab, loadFirstErrorPage, open])

  useEffect(() => () => {
    firstPageControllerRef.current?.abort()
    loadMoreControllerRef.current?.abort()
    errorFirstPageControllerRef.current?.abort()
    errorLoadMoreControllerRef.current?.abort()
  }, [])

  const activateTab = useCallback((tab: CredentialDetailTab, focus = false) => {
    if (tab !== 'requests') onRequestLogClose?.()
    setActiveTab(tab)
    if (focus) {
      const target = {
        overview: overviewTabRef.current,
        'quota-history': quotaHistoryTabRef.current,
        requests: requestsTabRef.current,
        errors: errorsTabRef.current,
      }[tab]
      target?.focus()
    }
  }, [onRequestLogClose])

  const handleTabKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const currentTab: CredentialDetailTab = event.currentTarget === quotaHistoryTabRef.current
      ? 'quota-history'
      : event.currentTarget === requestsTabRef.current
        ? 'requests'
        : event.currentTarget === errorsTabRef.current
          ? 'errors'
          : 'overview'
    const currentIndex = availableTabs.indexOf(currentTab)
    let nextTab: CredentialDetailTab | null = null
    switch (event.key) {
      case 'ArrowLeft':
        nextTab = availableTabs[(currentIndex - 1 + availableTabs.length) % availableTabs.length]
        break
      case 'ArrowRight':
        nextTab = availableTabs[(currentIndex + 1) % availableTabs.length]
        break
      case 'Home':
        nextTab = availableTabs[0]
        break
      case 'End':
        nextTab = availableTabs[availableTabs.length - 1]
        break
      default:
        return
    }
    event.preventDefault()
    activateTab(nextTab, true)
  }, [activateTab, availableTabs])

  const loadMore = useCallback(async () => {
    const cursor = eventsNextCursor?.trim()
    if (!cursor || loadMoreControllerRef.current || eventsLoading || eventsLoadingMore || !sourceFilter) return
    const controller = new AbortController()
    loadMoreControllerRef.current = controller
    setEventsLoadingMore(true)
    setEventsError('')
    try {
      const response = await (viewer?.requests ?? fetchUsageEvents)(undefined, controller.signal, {
        authType: authTypeFilter,
        pageSize: REQUEST_EVENTS_PAGE_SIZE,
        cursorMode: true,
        cursor,
        source: sourceFilter,
      })
      if (loadMoreControllerRef.current !== controller) return
      setEvents((current) => appendCredentialDetailEvents(current, response.events))
      setEventsAutoLoadMore(true)
      setEventsNextCursor(response.has_more === true ? response.next_cursor?.trim() || null : null)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.()
        return
      }
      setEventsAutoLoadMore(false)
      setEventsError(isCostsBusy(error) ? t('usage_stats.costs_busy')
        : error instanceof Error ? error.message : t('usage_stats.credentials_detail_requests_load_failed'))
    } finally {
      if (loadMoreControllerRef.current === controller) {
        loadMoreControllerRef.current = null
        setEventsLoadingMore(false)
      }
    }
  }, [authTypeFilter, eventsLoading, eventsLoadingMore, eventsNextCursor, onAuthRequired, sourceFilter, t, viewer])

  const loadMoreErrorEvents = useCallback(async () => {
    const cursor = errorEventsNextCursor?.trim()
    if (!cursor || errorLoadMoreControllerRef.current || errorEventsLoading || errorEventsLoadingMore || !identityId) return
    const controller = new AbortController()
    errorLoadMoreControllerRef.current = controller
    setErrorEventsLoadingMore(true)
    setErrorEventsError('')
    try {
      const response = await (viewer?.errors ?? fetchErrorEvents)(identityId, controller.signal, cursor, ERROR_EVENTS_PAGE_SIZE)
      if (errorLoadMoreControllerRef.current !== controller) return
      setErrorEvents((current) => appendCredentialErrorEvents(current, response.events))
      setErrorEventsAutoLoadMore(true)
      setErrorEventsNextCursor(response.has_more === true ? response.next_cursor?.trim() || null : null)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.()
        return
      }
      // 分页失败保留已展示的数据，并暂停滚动自动重试，等待用户主动点击重试。
      setErrorEventsAutoLoadMore(false)
      setErrorEventsError(error instanceof Error ? error.message : t('usage_stats.credentials_detail_errors_load_failed'))
    } finally {
      if (errorLoadMoreControllerRef.current === controller) {
        errorLoadMoreControllerRef.current = null
        setErrorEventsLoadingMore(false)
      }
    }
  }, [errorEventsLoading, errorEventsLoadingMore, errorEventsNextCursor, identityId, onAuthRequired, t, viewer])

  if (!selection || !row || !identity) return null
  // 订阅信息只属于认证文件；AI Provider 即使响应里有该字段也不展示。
  const subscriptionBilling = selection.kind === 'credential' ? identity.subscription_billing ?? null : null

  const accountName = resolveCredentialDetailAccountName(selection)
  const subtitleText = selection.kind === 'credential'
    ? identity.file_name?.trim() || '-'
    : `${selection.row.providerLabel} · ${selection.row.typeLabel} · ${selection.row.authTypeLabel}`

  // 认证文件按凭证语境识别（meta 是 Muse），AI 供应商按原始来源类型识别；图标的无障碍名称用品牌名。
  const brand = selection.kind === 'credential' ? resolveCredentialBrand(identity.type) : resolveSourceBrand(identity.type)
  const title = (
    <div className={styles.drawerTitle}>
      <ProviderBrandIcon brand={brand} size={36} ariaLabel={brand ? brandLabel(brand, t) : undefined} />
      <div className={styles.drawerTitleText}>
        {accountName ? (
          <div className={styles.drawerTitlePrimary}>
            <DrawerOverflowText as="strong" text={row.displayName} className={styles.drawerTitleName} />
            <DrawerOverflowText text={accountName} className={styles.drawerTitleAccount} data-credential-detail-account="" />
          </div>
        ) : (
          <DrawerOverflowText as="strong" text={row.displayName} className={styles.drawerTitleName} />
        )}
        <DrawerOverflowText
          text={subtitleText}
          tooltipEnabled={subtitleText !== '-'}
          className={accountName ? `${styles.drawerTitleSubtitle} ${styles.drawerTitleSubtitleMuted}` : styles.drawerTitleSubtitle}
          data-credential-detail-subtitle=""
        />
      </div>
      <div className={styles.drawerTitleBadges}>
        {selection.kind === 'credential' && <CredentialKimiSiteBadge identityType={identity.type} />}
        {selection.kind === 'credential' && selection.row.subscriptionBadge
          ? <CredentialSubscriptionBadge model={selection.row.subscriptionBadge} />
          : null}
        <CredentialPriorityBadge>{row.priorityLabel || 'P0'}</CredentialPriorityBadge>
        <span className={identity.disabled || identity.is_deleted ? styles.statusDisabled : styles.statusEnabled}>
          {identity.is_deleted
            ? t('usage_stats.deleted')
            : identity.disabled
              ? t('usage_stats.credentials_detail_disabled')
              : t('usage_stats.credentials_detail_enabled')}
        </span>
      </div>
    </div>
  )

  return (
    <>
      <CredentialDetailOpenContext.Provider value={open}>
      <Modal
        open={open}
        title={title}
        variant="drawer"
        width={920}
        headerClassName={styles.drawerHeader}
        bodyPadding="flush"
        bodyClassName={styles.drawerBody}
        onClose={onClose}
        closeDisabled={resettingStats}
      >
        <div className={styles.tabBar} data-credential-detail-tab-bar>
          <div className={styles.tabs} role="tablist" aria-label={t('usage_stats.credentials_detail_tabs')}>
            <button
              ref={overviewTabRef}
              id={overviewTabId}
              type="button"
              role="tab"
              className={styles.tabButton}
              aria-selected={activeTab === 'overview'}
              aria-controls={overviewPanelId}
              tabIndex={activeTab === 'overview' ? 0 : -1}
              data-credential-detail-tab="overview"
              onClick={() => activateTab('overview')}
              onKeyDown={handleTabKeyDown}
            >
              {t('usage_stats.credentials_detail_overview_tab')}
            </button>
            {hasQuotaHistory ? (
              <button
                ref={quotaHistoryTabRef}
                id={quotaHistoryTabId}
                type="button"
                role="tab"
                className={styles.tabButton}
                aria-selected={activeTab === 'quota-history'}
                aria-controls={quotaHistoryPanelId}
                tabIndex={activeTab === 'quota-history' ? 0 : -1}
                data-credential-detail-tab="quota-history"
                onClick={() => activateTab('quota-history')}
                onKeyDown={handleTabKeyDown}
              >
                {t('usage_stats.credentials_quota_history_tab')}
              </button>
            ) : null}
            <button
              ref={requestsTabRef}
              id={requestsTabId}
              type="button"
              role="tab"
              className={styles.tabButton}
              aria-selected={activeTab === 'requests'}
              aria-controls={requestsPanelId}
              tabIndex={activeTab === 'requests' ? 0 : -1}
              data-credential-detail-tab="requests"
              onClick={() => activateTab('requests')}
              onKeyDown={handleTabKeyDown}
            >
              {t('usage_stats.credentials_detail_requests_tab')}
            </button>
            <button
              ref={errorsTabRef}
              id={errorsTabId}
              type="button"
              role="tab"
              className={styles.tabButton}
              aria-selected={activeTab === 'errors'}
              aria-controls={errorsPanelId}
              tabIndex={activeTab === 'errors' ? 0 : -1}
              data-credential-detail-tab="errors"
              onClick={() => activateTab('errors')}
              onKeyDown={handleTabKeyDown}
            >
              {t('usage_stats.credentials_detail_errors_tab')}
            </button>
          </div>
          {((activeTab === 'requests' && eventsError && events.length === 0 && !eventsLoading)
            || (activeTab === 'errors' && errorEventsError && errorEvents.length === 0 && !errorEventsLoading)) ? (
            <IconButton
              type="button"
              variant="secondary"
              size="xs"
              className={styles.retryButton}
              data-credential-detail-retry
              ariaLabel={t('common.retry')}
              onClick={() => void (activeTab === 'requests' ? loadFirstPage() : loadFirstErrorPage())}
            >
              <IconRefreshCw size={13} />
            </IconButton>
          ) : null}
        </div>

        {activeTab === 'overview' ? (
          <section key={activeTab} id={overviewPanelId} role="tabpanel" aria-labelledby={overviewTabId} className={`${styles.overviewPanel} ${styles.tabPanelEnter}`}>
          <section className={styles.overviewSection} data-credential-overview-section="cumulative">
          <div className={styles.summaryToolbar}>
            <h3>{t('usage_stats.credentials_detail_cumulative')}</h3>
            {identity.stats_reset_at ? <span>{t('usage_stats.credentials_stats_since', { time: formatCredentialTimestamp(identity.stats_reset_at) ?? identity.stats_reset_at })}</span> : null}
            {onResetStats ? (
              <Button type="button" variant="ghost" size="sm" elevation="flat" className={styles.statsResetButton} disabled={resettingStats} onClick={() => {
                setStatsResetError('')
                setResetTarget({ id: identityId, name: row.displayName })
              }}>
                <span className={styles.statsResetButtonContent}>
                  <IconRefreshCw size={13} />
                  {t('usage_stats.credentials_stats_reset')}
                </span>
              </Button>
            ) : null}
          </div>
          <div className={styles.summaryGrid}>
            <DetailMetric
              label={t('usage_stats.total_requests')}
              value={formatCredentialNumber(row.totalRequests)}
              detail={(
                <>
                  <span className={credentialStyles.credentialMetricValueSuccess}>{t('usage_stats.success')} {formatCredentialNumber(row.successCount)}</span>
                  {' · '}
                  <span className={credentialStyles.credentialMetricValueDanger}>{t('usage_stats.failure')} {formatCredentialNumber(row.failureCount)}</span>
                </>
              )}
            />
            {/* 四格都给第二行，避免只有请求总数下面有内容导致高低不齐。 */}
            <DetailMetric
              valueTone={successRateTone(row.successRate)}
              label={t('usage_stats.success_rate')}
              value={formatCredentialPercent(row.successRate)}
              detail={row.successRate === null ? undefined : (
                <span className={styles.summaryRateBar} aria-hidden="true" data-credential-detail-success-bar="">
                  <span style={{ width: `${Math.min(100, Math.max(0, row.successRate))}%` }} />
                </span>
              )}
            />
            <DetailMetric
              label={t(selection.kind === 'credential' && selection.row.tokensEstimated ? 'usage_stats.credentials_plugin_estimate' : 'usage_stats.total_tokens')}
              value={formatCredentialNumber(row.totalTokens)}
              detail={<>{t('usage_stats.input_tokens')} <span className={styles.summaryDetailValue}>{formatCredentialNumber(row.inputTokens)}</span></>}
            />
            <DetailMetric
              valueTone={cacheReadRateTone(row.cacheReadRate)}
              label={t('usage_stats.cache_rate')}
              value={formatCredentialPercent(row.cacheReadRate)}
              detail={<>{t('usage_stats.cache_read_tokens')} <span className={styles.summaryDetailValue}>{formatCredentialNumber(row.cacheReadTokens)}</span></>}
            />
          </div>
          </section>
          {/* 累计统计下方一行：订阅（仅认证文件且已设置）与最近运行并排，没有订阅时最近运行占满整行。 */}
          <div className={subscriptionBilling ? `${styles.overviewRow} ${styles.overviewRowSplit}` : styles.overviewRow} data-credential-overview-row="">
            {subscriptionBilling && (
              <CredentialSubscriptionSection
                billing={subscriptionBilling}
                displayName={row.displayName}
                readOnly={!!viewer || Boolean(identity.is_deleted)}
                renewal={subscriptionRenewals?.[identity.id] ?? null}
                onEdit={onEditSubscription}
                onRenew={onRenewSubscription ? () => onRenewSubscription(identity) : undefined}
                onUndo={onUndoSubscriptionRenewal ? (renewal) => onUndoSubscriptionRenewal(identity, renewal) : undefined}
              />
            )}
            <CredentialRecentActivity displayName={row.displayName} health={row.credentialHealth} windowCacheReadRate={row.windowCacheReadRate} />
          </div>
          {selection.kind === 'credential' && identity.plugin_quota_supported !== false ? (
            <section className={styles.overviewSection} data-credential-overview-section="quota">
              <h3>{t('usage_stats.credentials_detail_quota')}</h3>
              <div className={styles.quotaRows}><DrawerQuotaPanel key={selectionKey} row={selection.row} variant="detail" quotaUsageMode="current" timeZone={timeZone} /></div>
            </section>
          ) : null}
          <DrawerModelUsage identityId={identityId} onAuthRequired={onAuthRequired} />
          </section>
        ) : activeTab === 'quota-history' && hasQuotaHistory ? (
          <section key={activeTab} id={quotaHistoryPanelId} role="tabpanel" aria-labelledby={quotaHistoryTabId} className={`${styles.quotaHistoryPanel} ${styles.tabPanelEnter}`}>
            <CodexQuotaHistoryPanel key={`${sourceFilter}:${quotaHistoryProvider}`} authIndex={sourceFilter} onAuthRequired={onAuthRequired} />
          </section>
        ) : activeTab === 'requests' ? (
          <section key={activeTab} id={requestsPanelId} role="tabpanel" aria-labelledby={requestsTabId} className={`${styles.requestsPanel} ${styles.tabPanelEnter}`}>
            {eventsError ? <InlineNotice variant="danger" role="status" className={styles.requestError}>{eventsError}</InlineNotice> : null}
            {eventsError && events.length === 0 ? null : (
              <CredentialRequestEventsList
                events={events}
                loading={eventsLoading}
                hasMore={Boolean(eventsNextCursor)}
                loadingMore={eventsLoadingMore}
                autoLoadMore={eventsAutoLoadMore}
                onLoadMore={() => void loadMore()}
                requestLogAccessEnabled={requestLogAccessEnabled}
                onRequestLogOpen={onRequestLogOpen}
                requestLogLoadingEventId={requestLogLoadingEventId}
              />
            )}
          </section>
        ) : (
          <section key={activeTab} id={errorsPanelId} role="tabpanel" aria-labelledby={errorsTabId} className={`${styles.errorsPanel} ${styles.tabPanelEnter}`}>
            {errorEventsError ? <InlineNotice variant="danger" role="status" className={styles.requestError}>{errorEventsError}</InlineNotice> : null}
            {errorEventsError && errorEvents.length === 0 ? null : (
              <CredentialErrorEventsList
                events={errorEvents}
                loading={errorEventsLoading}
                hasMore={Boolean(errorEventsNextCursor)}
                loadingMore={errorEventsLoadingMore}
                autoLoadMore={errorEventsAutoLoadMore}
                onLoadMore={() => void loadMoreErrorEvents()}
              />
            )}
          </section>
        )}
      </Modal>
      </CredentialDetailOpenContext.Provider>
      <ConfirmModal
        open={open && resetTarget?.id === identityId}
        title={t('usage_stats.credentials_stats_reset')}
        description={t('usage_stats.credentials_stats_reset_body', { name: resetTarget?.name ?? '' })}
        cancelText={t('common.cancel')}
        confirmText={t('usage_stats.credentials_stats_reset_confirm')}
        confirmVariant="danger"
        loading={resettingStats}
        width={440}
        onClose={() => setResetTarget(null)}
        onConfirm={confirmStatsReset}
      >
        {statsResetError ? <InlineNotice variant="danger" role="alert" className={styles.statsResetError}>{statsResetError}</InlineNotice> : null}
      </ConfirmModal>
      {open ? (
        <RequestEventLogModal
          loadingEventId={requestLogLoadingEventId}
          response={requestLogResponse}
          error={requestLogError}
          onClose={onRequestLogClose}
          onDownload={onRequestLogDownload}
          downloading={requestLogDownloading}
        />
      ) : null}
    </>
  )
}

function DrawerOverflowText({
  as = 'span',
  text,
  className,
  tooltipEnabled = true,
  ...rest
}: {
  as?: 'strong' | 'span'
  text: string
  className?: string
  tooltipEnabled?: boolean
  'data-credential-detail-account'?: string
  'data-credential-detail-subtitle'?: string
}) {
  const open = useContext(CredentialDetailOpenContext)
  const enabled = open && tooltipEnabled
  const anchor = useRef<HTMLElement>(null)
  const pointerType = useRef<string | null>(null)
  const [overflowing, setOverflowing] = useState(false)
  const id = `credential-detail-text-${useId()}`
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, dismiss } = usePortalTooltip({ trackAnchor: true })
  const interactive = enabled && overflowing

  const measureOverflow = useCallback(() => {
    const node = anchor.current
    if (!node) return
    // 只有真实被省略号截断时才启用自定义 Tooltip，未截断文本不弹多余提示。
    const next = enabled && node.scrollWidth > node.clientWidth
    if (!next) dismiss()
    setOverflowing((current) => (current === next ? current : next))
  }, [dismiss, enabled])

  useLayoutEffect(() => {
    const node = anchor.current
    if (!node) return
    const frame = window.requestAnimationFrame(measureOverflow)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measureOverflow)
    observer?.observe(node)
    window.addEventListener('resize', measureOverflow)
    document.fonts?.addEventListener('loadingdone', measureOverflow)
    return () => {
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', measureOverflow)
      document.fonts?.removeEventListener('loadingdone', measureOverflow)
    }
  }, [measureOverflow, text])

  useEffect(() => {
    // 抽屉进入关闭动画快照或切换凭证/文本时立即收起浮层，避免旧提示残留或继续拦截 Escape。
    dismiss()
    pointerType.current = null
  }, [enabled, text, dismiss])

  useTooltipDismiss({ open: interactive && tooltip !== null, dismiss, outsidePointer: { anchorRef: anchor, capture: true } })

  const sharedProps = {
    ...rest,
    className,
    tabIndex: interactive ? 0 : undefined,
    'aria-describedby': interactive && tooltip ? id : undefined,
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (interactive) pointerType.current = event.pointerType
    },
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      if (interactive && event.pointerType !== 'touch' && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
        showOnMouseEnter([text], event.currentTarget)
      }
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'touch') hideOnMouseLeave(event.currentTarget)
    },
    onFocus: (event: ReactFocusEvent<HTMLElement>) => {
      if (interactive && !pointerType.current && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
        showOnFocus([text], event.currentTarget)
      }
    },
    onBlur: () => {
      pointerType.current = null
      dismiss()
    },
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      const currentPointerType = pointerType.current
      pointerType.current = null
      if (interactive && (currentPointerType === 'touch' || currentPointerType === 'pen') && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
        if (tooltip) dismiss()
        else showOnFocus([text], event.currentTarget)
      }
    },
  }

  return (
    <>
      {as === 'strong' ? <strong ref={anchor} {...sharedProps}>{text}</strong> : <span ref={anchor} {...sharedProps}>{text}</span>}
      <PortalTooltip id={id} tooltip={interactive ? tooltip : null} />
    </>
  )
}

function DrawerQuotaPanel(props: Omit<Parameters<typeof CredentialQuotaPanel>[0], 'tooltipEnabled'>) {
  // 关闭动画保留详情快照时，context 仍会立即隐藏并清理配额提示。
  const enabled = useContext(CredentialDetailOpenContext)
  return <CredentialQuotaPanel {...props} tooltipEnabled={enabled} />
}

function DrawerModelUsage(props: Omit<Parameters<typeof CredentialModelUsage>[0], 'enabled'>) {
  const enabled = useContext(CredentialDetailOpenContext)
  return <CredentialModelUsage {...props} enabled={enabled} />
}

type DetailMetricTone = 'success' | 'warning' | 'danger' | 'neutral'

function DetailMetric({ valueTone, label, value, detail }: { valueTone?: DetailMetricTone; label: string; value: string; detail?: ReactNode }) {
  const resolvedValueTone = valueTone ?? 'neutral'

  return (
    <div className={styles.summaryMetric} data-credential-detail-metric-tone={valueTone}>
      <span>{label}</span>
      <strong className={credentialToneClassName('credentialMetricValue', resolvedValueTone)}>{value}</strong>
      {detail ? <small>{detail}</small> : null}
    </div>
  )
}
