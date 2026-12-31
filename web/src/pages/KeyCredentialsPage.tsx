import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { KeyCredentialDetail } from '@/features/key-viewer/KeyCredentialDetail'
import { KeyViewerShell } from '@/features/key-viewer'
import type { KeyViewerPageProps } from '@/features/key-viewer/KeyViewerShell'
import { CredentialsSection } from '@/components/usage/credentials/CredentialsSection'
import { CredentialProviderFilterBar } from '@/components/usage/credentials/CredentialProviderFilterBar'
import { buildCredentialProviderSearch, credentialProviderFilterTypes, resolveCredentialProviderFilterFromSearch } from '@/components/usage/credentials/credentialProviderFilters'
import { defaultCredentialListPreferences } from '@/components/usage/credentials/credentialListPreferences'
import { buildCredentialRows, selectQuotaEligibleAuthIndexes } from '@/components/usage/credentials/credentialViewModels'
import { RefreshStatusChip, resolveRefreshStatus } from '@/components/usage/RefreshStatusChip'
import i18n from '@/i18n'
import { notify } from '@/stores'
import { ApiError, fetchKeyCredentials, fetchKeyQuotaCache, isCostsBusy } from '@/lib/api'
import { useQuotaRefreshTasks, type QuotaState } from '@/components/usage/credentials/useQuotaRefreshTasks'
import type { KeyCredentialsPageResponse, UsageQuotaCheckResponse } from '@/lib/types'
import { applyQuotaUpdates, cachedQuotaUpdates, type QuotaSnapshot } from '@/components/usage/credentials/useQuotaCache'
import { buildCredentialQuotaStateMap } from '@/components/usage/credentials/useCredentialsTabData'

type ReadSource = 'page' | 'cache' | 'detail'
const readError = (error: unknown) => isCostsBusy(error) ? 'COSTS_BUSY' : 'LOAD_FAILED'

interface Props extends KeyViewerPageProps {
  reloadSession: () => Promise<unknown>
}

export function KeyCredentialsPage({ reloadSession, ...shell }: Props) {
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
  // 列表失败只对应当时的查询；缓存失败不影响已显示的凭证。
  const [listFailure, setListFailure] = useState({ query: '', error: '' })
  const [cacheError, setCacheError] = useState('')
  const query = JSON.stringify([page, pageSize, activeOnly, providerFilter])
  const loadedQueryRef = useRef('')
  const [selectedId, setSelectedId] = useState('')
  const refresh = useCallback(() => setVersion(value => value + 1), [])

  const handleFailure = useCallback((error: unknown, source: ReadSource = 'detail') => {
    if (error instanceof ApiError && error.status === 401) return onAuthRequired?.()
    const accessChanged = error instanceof ApiError && [403, 404].includes(error.status)
    if (source === 'detail') {
      if (isCostsBusy(error)) notify.info(i18n.t('notification.costs_updating'), { key: 'credential-detail' })
      else notify.error(i18n.t('usage_stats.key_credentials_detail_failed'), { key: 'credential-detail' })
      setSelectedId('')
    } else if (source === 'cache') setCacheError(readError(error))
    else setListFailure({ query, error: readError(error) })
    // 同一查询刷新失败时保留列表；换了查询或授权已变化则不能继续显示旧结果。
    if (accessChanged || (source === 'page' && loadedQueryRef.current !== query)) {
      loadedQueryRef.current = ''
      setSelectedId('')
      setData(undefined)
      setCacheError('')
      setSnapshot({ quotas: {}, states: {} })
    }
    if (accessChanged) {
      void reloadSession().catch(() => setListFailure({ query, error: 'LOAD_FAILED' }))
      if (source !== 'page') refresh()
    }
  }, [query, refresh, reloadSession, onAuthRequired])
  const loadFailed = useEffectEvent(handleFailure)
  const viewer = useMemo(() => ({ onAccessChange: (error: ApiError) => handleFailure(error, 'cache') }), [handleFailure])
  const applyRefreshUpdates = useCallback((updates: Record<string, QuotaState>, quotas: Record<string, UsageQuotaCheckResponse> = {}) => {
    setSnapshot(current => applyQuotaUpdates(current, updates, quotas, 'refresh'))
  }, [])
  const { refreshQuotaForAuthIndex, pollCostsBusy } = useQuotaRefreshTasks({
    enabled: !!data?.canRefreshQuota && !loading, viewer,
    quotaStateByAuthIndex: snapshot.states, applyRefreshUpdates, onAuthRequired,
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setLoading(true)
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
        loadedQueryRef.current = query
        setData(result)
        setListFailure({ query: '', error: '' })
        // 缓存读到之前保留已有额度，读取失败时才不会显示成没有数据；刷新中的任务继续轮询。
        const indexes = selectQuotaEligibleAuthIndexes(result.identities)
        if (!indexes.length) { setCacheError(''); return }
        const { items } = await fetchKeyQuotaCache(indexes, signal)
        if (signal.aborted) return
        setCacheError('')
        setSnapshot(cachedQuotaUpdates(indexes, items))
      } catch (error) {
        if (!signal.aborted) loadFailed(error, source)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [version, query, page, pageSize, activeOnly, providerFilter])

  const cache = new Map(Object.entries(snapshot.quotas))
  const quotaStates = buildCredentialQuotaStateMap(snapshot.states)
  const rows = buildCredentialRows(data?.identities ?? [], cache, quotaStates, Boolean(cacheError))
  const listError = listFailure.query === query ? listFailure.error : ''
  const refreshStatus = resolveRefreshStatus([listError, pollCostsBusy ? 'COSTS_BUSY' : cacheError])
  return <KeyViewerShell {...shell} activePage="credentials" refreshing={loading} onRefresh={refresh}
    status={refreshStatus && <RefreshStatusChip status={refreshStatus} />}>
    <CredentialProviderFilterBar scope="credentials" typeCounts={data?.type_counts ?? []} value={providerFilter} onChange={value => {
      window.history.replaceState(null, '', window.location.pathname + buildCredentialProviderSearch(window.location.search, value))
      setFilters({ ...filters, providerFilter: value, page: 1 })
    }} />
    <CredentialsSection rows={rows} timeZone={data?.timezone} total={data?.total_count ?? 0} page={page}
      totalPages={Math.max(1, data?.total_pages ?? 1)} pageSize={pageSize} activeOnly={activeOnly}
      loading={loading || (listError === 'COSTS_BUSY' && !rows.length)} failed={Boolean(listError) && listError !== 'COSTS_BUSY'}
      viewMode={viewMode} quotaRefreshing={false} quotaRefreshDisabled={loading}
      onRefreshQuotaForAuthIndex={data?.canRefreshQuota ? refreshQuotaForAuthIndex : undefined}
      onOpenDetails={data?.canViewDetail ? row => { notify.dismiss('credential-detail'); setSelectedId(row.identity.id) } : undefined}
      onViewModeChange={value => setFilters({ ...filters, viewMode: value })}
      onPageChange={value => setFilters({ ...filters, page: value })}
      onPageSizeChange={value => setFilters({ ...filters, pageSize: value, page: 1 })}
      onActiveOnlyChange={value => setFilters({ ...filters, activeOnly: value, page: 1 })} />
    {data?.canViewDetail && selectedId && <KeyCredentialDetail key={selectedId} id={selectedId} cache={cache} cacheFailed={Boolean(cacheError)} quotaStates={quotaStates}
      timeZone={data.timezone} onAuthRequired={onAuthRequired} onClose={() => setSelectedId('')} onError={handleFailure} />}
  </KeyViewerShell>
}
