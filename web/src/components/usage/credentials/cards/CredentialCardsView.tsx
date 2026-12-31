import { useTranslation } from 'react-i18next'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { IconRefreshCw } from '@/components/ui/icons'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import { resolveCredentialBrand } from '@/lib/brands'
import styles from '../CredentialSections.module.scss'
import { credentialSIWCState, formatCredentialTimestamp, supportsQuotaRefresh } from '../credentialViewModels'
import { CredentialSIWCStatus } from '../CredentialSIWCStatus'
import { CredentialSubscriptionTimer } from '../CredentialSubscriptionTimer'
import cardStyles from './CredentialCards.module.scss'
import type { CredentialViewProps } from '../credentialViewProps'
import { CredentialAliasEditor, CredentialEditButton } from '../CredentialAliasEditor'
import { CredentialHealthPanel } from '../CredentialHealthPanel'
import { CredentialCardGrid, CredentialCardShell, MetricPill } from './CredentialCardShell'
import { CredentialCardActionTooltip } from './CredentialCardActionTooltip'
import { RequestMetric, TonePercent, cacheReadRateTone, formatCredentialNumber, successRateTone } from '../credentialMetrics'
import { CredentialStatusToggle } from '../CredentialStatusToggle'
import { useCredentialExpiryTooltip } from '../CredentialBadges'
import { QuotaResetAction } from '../quota/QuotaResetAction'
import { CredentialQuotaPanel } from '../quota/CredentialQuotaPanel'
import { credentialResetCapabilities, isRowRefreshing } from '../quota/credentialQuotaCapabilities'

export function CredentialCardsView({ rows, timeZone, quotaUsageMode, onRefreshQuotaForAuthIndex, quotaRefreshDisabled, onResetQuotaForAuthIndex, onEdit, onOpenDetails, statusPendingIdentityIds, onToggleStatus, onSavePriority, subscriptionRenewals, onRenewSubscription, onUndoSubscriptionRenewal }: CredentialViewProps) {
  const { t } = useTranslation()
  const { badges, portal } = useCredentialExpiryTooltip(rows)
  return <>
      <CredentialCardGrid>
      {rows.map((row) => {
        const rowRefreshing = isRowRefreshing(row)
        const { isClaude, resetCredits, canResetQuota } = credentialResetCapabilities(row)
        const rowKey = row.identity.id || row.identity.identity
        const siwcState = credentialSIWCState(row.identity)
        const brand = resolveCredentialBrand(row.identity.type)
        const openDetails = onOpenDetails ? () => onOpenDetails(row) : undefined
        const subscriptionBilling = row.identity.subscription_billing
        return (
          <CredentialCardShell
            key={rowKey}
            identityId={rowKey}
            icon={<ProviderBrandIcon brand={brand} size={30} />}
            status={!onToggleStatus ? (
              <span className={cardStyles.viewerStatus} data-disabled={row.identity.disabled}>
                {t(row.identity.disabled ? 'usage_stats.credentials_detail_disabled' : 'usage_stats.credentials_detail_enabled')}
              </span>
            ) : (
              // 认证文件沿用品牌类型的现有支持范围，不套用 AI Provider 的能力白名单。
              brand && (
                <CredentialStatusToggle
                  variant="switch"
                  brand={brand}
                  displayName={row.displayName}
                  disabled={row.identity.disabled}
                  pending={statusPendingIdentityIds?.has(row.identity.id || row.identity.identity) ?? false}
                  readOnly={row.identity.is_deleted}
                  onToggle={(disabled) => onToggleStatus?.(row.identity.id || row.identity.identity, row.identity.identity, disabled)}
                />
              )
            )}
            title={(
              <CredentialAliasEditor
                identityId={row.identity.id}
                displayName={row.displayName}
                showEditButton={false}
                disabled={row.identity.is_deleted}
                onOpenDetails={openDetails}
              />
            )}
            badges={badges(row, onSavePriority)}
            metricsTitle={row.identity.stats_reset_at ? t('usage_stats.credentials_stats_since', { time: formatCredentialTimestamp(row.identity.stats_reset_at) ?? row.identity.stats_reset_at }) : undefined}
            metrics={(
              <>
                <MetricPill label={t('usage_stats.credentials_metric_requests')} value={<RequestMetric total={row.totalRequests} success={row.successCount} failure={row.failureCount} />} />
                <MetricPill label={t('usage_stats.credentials_metric_success')} value={<TonePercent value={row.successRate} tone={successRateTone(row.successRate)} />} />
                <MetricPill label={t(row.tokensEstimated ? 'usage_stats.credentials_estimated_tokens' : 'usage_stats.credentials_metric_tokens')} value={formatCredentialNumber(row.totalTokens)} />
                <MetricPill label={t('usage_stats.credentials_metric_cache')} value={<TonePercent value={row.cacheReadRate} tone={cacheReadRateTone(row.cacheReadRate)} />} />
              </>
            )}
            health={<CredentialHealthPanel variant="compact" showCompactMeta displayName={row.displayName} health={row.credentialHealth} lastUsedAt={row.identity.last_used_at} windowCacheReadRate={row.windowCacheReadRate} />}
            quota={row.identity.plugin_quota_supported !== false && <CredentialQuotaPanel variant="compact" row={row} quotaUsageMode={quotaUsageMode} timeZone={timeZone} />}
            footerLeft={(siwcState || subscriptionBilling) && (
              // 底栏左侧是状态区：SIWC 与订阅到期并排，不占用右侧操作按钮的位置。
              <span className={cardStyles.credentialCardFooterMeta}>
                {siwcState && <CredentialSIWCStatus state={siwcState} />}
                {subscriptionBilling && (
                  <CredentialSubscriptionTimer
                    billing={subscriptionBilling}
                    displayName={row.displayName}
                    readOnly={!onRenewSubscription || row.identity.is_deleted}
                    renewal={subscriptionRenewals?.[row.identity.id] ?? null}
                    onRenew={onRenewSubscription ? () => onRenewSubscription(row) : undefined}
                    onUndo={onUndoSubscriptionRenewal ? (renewal) => onUndoSubscriptionRenewal(row, renewal) : undefined}
                  />
                )}
              </span>
            )}
            actions={(
              <>
                  {onEdit && <CredentialEditButton identityId={row.identity.id} disabled={row.identity.is_deleted} onEdit={() => onEdit(row)} cardTooltip />}
                  {/* 刷新固定在最右侧：重置只在有可用次数时出现，放在刷新左边不会改变刷新的位置。 */}
                  {onResetQuotaForAuthIndex && resetCredits > 0 && (
                    <QuotaResetAction
                      authIndex={row.identity.identity}
                      resetCredits={resetCredits}
                      disabled={!canResetQuota}
                      loading={row.quotaResetting === true}
                      provider={isClaude ? 'claude' : 'codex'}
                      key={`${row.identity.id}:${row.identity.identity}:${isClaude}`}
                      onConfirm={(selection) => onResetQuotaForAuthIndex(row.identity.identity, selection)}
                    />
                  )}
                  {onRefreshQuotaForAuthIndex && supportsQuotaRefresh(row.identity) && <CredentialCardActionTooltip label={t('usage_stats.credentials_quota_refresh_action')}>
                    {(tooltipId) => <button
                      type="button"
                      className={`${styles.credentialRowRefreshButton} ${styles.credentialCardActionButton} ${rowRefreshing ? styles.credentialRowRefreshButtonLoading : ''}`.trim()}
                      onClick={() => void onRefreshQuotaForAuthIndex(row.identity.identity)}
                      disabled={quotaRefreshDisabled || row.identity.is_deleted || rowRefreshing}
                      aria-label={t('usage_stats.credentials_refresh_single', { name: row.displayName })}
                      aria-describedby={tooltipId}
                      aria-busy={rowRefreshing}
                    >
                      {rowRefreshing ? <LoadingSpinner size={15} /> : <IconRefreshCw size={15} />}
                    </button>}
                  </CredentialCardActionTooltip>}
              </>
            )}
          />
        )
      })}
      </CredentialCardGrid>
      {portal}
  </>
}
