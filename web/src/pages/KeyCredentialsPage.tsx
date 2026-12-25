import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyViewerShell } from '@/features/key-viewer'
import type { KeyViewerPageProps } from '@/features/key-viewer/KeyViewerShell'
import { CredentialsSection } from '@/components/usage/credentials/CredentialsSection'
import { CredentialProviderFilterBar } from '@/components/usage/credentials/CredentialProviderFilterBar'
import { buildCredentialProviderSearch, credentialProviderFilterTypes, resolveCredentialProviderFilterFromSearch } from '@/components/usage/credentials/credentialProviderFilters'
import { defaultCredentialListPreferences } from '@/components/usage/credentials/credentialListPreferences'
import { buildCredentialRows, selectQuotaEligibleAuthIndexes } from '@/components/usage/credentials/credentialViewModels'
import { ApiError, fetchKeyCredentials, fetchKeyQuotaCache, isCostsBusy } from '@/lib/api'
import type { KeyCredentialsPageResponse } from '@/lib/types'
import { cachedQuotaUpdates, type QuotaSnapshot } from '@/components/usage/credentials/useQuotaCache'
import { buildCredentialQuotaStateMap } from '@/components/usage/credentials/useCredentialsTabData'

interface Props extends KeyViewerPageProps {
  reloadSession: () => Promise<unknown>
}

export function KeyCredentialsPage({ reloadSession, ...shell }: Props) {
  const { t } = useTranslation()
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
  const refresh = () => setVersion(value => value + 1)

  const handleFailure = useEffectEvent((error: unknown, pageLoaded: boolean) => {
    if (error instanceof ApiError && error.status === 401) return shell.onAuthRequired?.()
    setFailure(isCostsBusy(error) ? 'usage_stats.costs_busy' : pageLoaded ? 'usage_stats.key_credentials_cache_failed' : 'usage_stats.key_credentials_failed')
    const accessChanged = error instanceof ApiError && [403, 404].includes(error.status)
    // 列表请求失败时清空旧筛选结果；仅缓存读取失败时保留新列表。
    if (!pageLoaded || accessChanged) {
      setData(undefined)
      setSnapshot({ quotas: {}, states: {} })
    }
    if (accessChanged) {
      void reloadSession().catch(() => setFailure('usage_stats.key_credentials_failed'))
      if (pageLoaded) refresh()
    }
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setLoading(true)
      let pageLoaded = false
      try {
        const result = await fetchKeyCredentials(signal, { page, pageSize, activeOnly, types: credentialProviderFilterTypes('credentials', providerFilter) })
        if (signal.aborted) return
        if (page > Math.max(1, result.total_pages)) {
          setFilters(current => ({ ...current, page: Math.max(1, result.total_pages) }))
          return
        }
        pageLoaded = true
        setData(result)
        setSnapshot({ quotas: {}, states: {} })
        const indexes = selectQuotaEligibleAuthIndexes(result.identities)
        if (!indexes.length) { setFailure(''); return }
        const { items } = await fetchKeyQuotaCache(indexes, signal)
        if (signal.aborted) return
        setFailure('')
        setSnapshot(cachedQuotaUpdates(indexes, items))
      } catch (error) {
        if (!signal.aborted) handleFailure(error, pageLoaded)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [version, page, pageSize, activeOnly, providerFilter])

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
      loading={loading} viewMode={viewMode} quotaRefreshing={false}
      quotaRefreshError={failure ? t(failure) : ''}
      onViewModeChange={value => setFilters({ ...filters, viewMode: value })}
      onPageChange={value => setFilters({ ...filters, page: value })}
      onPageSizeChange={value => setFilters({ ...filters, pageSize: value, page: 1 })}
      onActiveOnlyChange={value => setFilters({ ...filters, activeOnly: value, page: 1 })} />
  </KeyViewerShell>
}
