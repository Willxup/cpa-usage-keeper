import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyCredentialDetail } from '@/features/key-viewer/KeyCredentialDetail'
import { KeyViewerShell } from '@/features/key-viewer'
import type { KeyViewerPageProps } from '@/features/key-viewer/KeyViewerShell'
import { CredentialsSection } from '@/components/usage/credentials/CredentialsSection'
import { CredentialProviderFilterBar } from '@/components/usage/credentials/CredentialProviderFilterBar'
import { buildCredentialProviderSearch, credentialProviderFilterTypes, resolveCredentialProviderFilterFromSearch } from '@/components/usage/credentials/credentialProviderFilters'
import { defaultCredentialListPreferences } from '@/components/usage/credentials/credentialListPreferences'
import { buildCredentialRows, selectQuotaEligibleAuthIndexes } from '@/components/usage/credentials/credentialViewModels'
import { ApiError, fetchKeyCredentials, fetchKeyQuotaCache, isCostsBusy } from '@/lib/api'
import { useQuotaRefreshTasks, type QuotaState } from '@/components/usage/credentials/useQuotaRefreshTasks'
import type { KeyCredentialsPageResponse, UsageQuotaCheckResponse } from '@/lib/types'
import { applyQuotaUpdates, cachedQuotaUpdates, type QuotaSnapshot } from '@/components/usage/credentials/useQuotaCache'
import { buildCredentialQuotaStateMap } from '@/components/usage/credentials/useCredentialsTabData'

const readFailure = {
  page: 'usage_stats.key_credentials_failed',
  cache: 'usage_stats.key_credentials_cache_failed',
  detail: 'usage_stats.key_credentials_detail_failed',
} as const

interface Props extends KeyViewerPageProps {
  reloadSession: () => Promise<unknown>
}

export function KeyCredentialsPage({ reloadSession, ...shell }: Props) {
  const { t } = useTranslation()
  const { onAuthRequired } = shell
  const [filters, setFilters] = useState(() => ({
    ...defaultCredentialListPreferences('credentials'),
    providerFilter: resolveCredentialProviderFilterFromSearch('credentials', window.location.search) ?? 'all',
    page: 1, activeOnly: false,
  }))
  const { viewMode, page, pageSize, activeOnly, providerFilter } = filters
  const [data, setData] = useState<KeyCredentialsPageResponse>()
  const [snapshot, setSnapshot] = useState<QuotaSnapshot>({ quotas: {}, states: {} })
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const refresh = useCallback(() => setVersion(value => value + 1), [])

  const handleFailure = useCallback((error: unknown, source: keyof typeof readFailure = 'detail') => {
    if (error instanceof ApiError && error.status === 401) return onAuthRequired?.()
    const accessChanged = error instanceof ApiError && [403, 404].includes(error.status)
    if (source !== 'cache' || accessChanged) setSelectedId('')
    setFailure(isCostsBusy(error) ? 'usage_stats.costs_busy' : readFailure[source])
    // 列表请求失败时清空旧筛选结果；缓存或详情读取失败时保留列表。
    if (source === 'page' || accessChanged) {
      setData(undefined)
      setSnapshot({ quotas: {}, states: {} })
    }
    if (accessChanged) {
      void reloadSession().catch(() => setFailure('usage_stats.key_credentials_failed'))
      if (source !== 'page') refresh()
    }
  }, [refresh, reloadSession, onAuthRequired])
  const loadFailed = useEffectEvent(handleFailure)
  const viewer = useMemo(() => ({ onAccessChange: (error: ApiError) => handleFailure(error, 'cache') }), [handleFailure])
  const applyRefreshUpdates = useCallback((updates: Record<string, QuotaState>, quotas: Record<string, UsageQuotaCheckResponse> = {}) => {
    setSnapshot(current => applyQuotaUpdates(current, updates, quotas, 'refresh'))
  }, [])
  const { quotaRefreshError, refreshQuotaForAuthIndex, resetQuotaRefreshTasks } = useQuotaRefreshTasks({
    enabled: !!data?.canRefreshQuota && !loading, viewer,
    quotaStateByAuthIndex: snapshot.states, applyRefreshUpdates, onAuthRequired,
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setLoading(true)
      resetQuotaRefreshTasks()
      let source: 'page' | 'cache' = 'page'
      try {
        const result = await fetchKeyCredentials(signal, { page, pageSize, activeOnly, types: credentialProviderFilterTypes('credentials', providerFilter) })
        if (signal.aborted) return
        if (page > Math.max(1, result.total_pages)) {
          setFilters(current => ({ ...current, page: Math.max(1, result.total_pages) }))
          return
        }
        source = 'cache'
        setSelectedId(id => result.canViewDetail && result.identities.some(item => item.id === id) ? id : '')
        setData(result)
        setSnapshot({ quotas: {}, states: {} })
        const indexes = selectQuotaEligibleAuthIndexes(result.identities)
        if (!indexes.length) { setFailure(''); return }
        const { items } = await fetchKeyQuotaCache(indexes, signal)
        if (signal.aborted) return
        setFailure('')
        setSnapshot(cachedQuotaUpdates(indexes, items))
      } catch (error) {
        if (!signal.aborted) loadFailed(error, source)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [version, page, pageSize, activeOnly, providerFilter, resetQuotaRefreshTasks])

  const cache = new Map(Object.entries(snapshot.quotas))
  const quotaStates = buildCredentialQuotaStateMap(snapshot.states)
  const rows = buildCredentialRows(data?.identities ?? [], cache, quotaStates)
  return <KeyViewerShell {...shell} activePage="credentials" refreshing={loading} onRefresh={refresh}>
    <CredentialProviderFilterBar scope="credentials" typeCounts={data?.type_counts ?? []} value={providerFilter} onChange={value => {
      window.history.replaceState(null, '', window.location.pathname + buildCredentialProviderSearch(window.location.search, value))
      setFilters({ ...filters, providerFilter: value, page: 1 })
    }} />
    <CredentialsSection rows={rows} timeZone={data?.timezone} total={data?.total_count ?? 0} page={page}
      totalPages={Math.max(1, data?.total_pages ?? 1)} pageSize={pageSize} activeOnly={activeOnly}
      loading={loading} viewMode={viewMode} quotaRefreshing={false} quotaRefreshDisabled={loading}
      quotaRefreshError={failure ? t(failure) : quotaRefreshError}
      onRefreshQuotaForAuthIndex={data?.canRefreshQuota ? refreshQuotaForAuthIndex : undefined}
      onOpenDetails={data?.canViewDetail ? row => {
        setFailure(current => current === readFailure.detail ? '' : current)
        setSelectedId(row.identity.id)
      } : undefined}
      onViewModeChange={value => setFilters({ ...filters, viewMode: value })}
      onPageChange={value => setFilters({ ...filters, page: value })}
      onPageSizeChange={value => setFilters({ ...filters, pageSize: value, page: 1 })}
      onActiveOnlyChange={value => setFilters({ ...filters, activeOnly: value, page: 1 })} />
    {data?.canViewDetail && selectedId && <KeyCredentialDetail key={selectedId} id={selectedId} cache={cache} quotaStates={quotaStates}
      timeZone={data.timezone} onAuthRequired={onAuthRequired} onClose={() => setSelectedId('')} onError={handleFailure} />}
  </KeyViewerShell>
}
