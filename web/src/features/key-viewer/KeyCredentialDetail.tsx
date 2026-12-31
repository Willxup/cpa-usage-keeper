import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { CredentialDetailDrawer } from '@/components/usage/credentials/CredentialDetailDrawer'
import { ViewerDetailReads, type CredentialDetailReads } from '@/components/usage/credentials/credentialDetailReads'
import { buildCredentialRows } from '@/components/usage/credentials/credentialViewModels'
import type { CredentialQuotaState } from '@/components/usage/credentials/useCredentialsTabData'
import { ApiError, fetchCodexQuotaHistory, fetchErrorEvents, fetchKeyCredential, fetchKeyCredentialRequests, fetchUsageIdentityModels } from '@/lib/api'
import type { UsageIdentity, UsageQuotaCheckResponse } from '@/lib/types'

interface Props {
  id: string
  timeZone: string
  cache: Map<string, UsageQuotaCheckResponse>
  cacheFailed: boolean
  quotaStates: Map<string, CredentialQuotaState>
  onAuthRequired?: () => void
  onClose: () => void
  onError: (error: unknown) => void
}

export function KeyCredentialDetail({ id, cache, cacheFailed, quotaStates, timeZone, onClose, onAuthRequired, onError }: Props) {
  const [detail, setDetail] = useState<UsageIdentity>()
  const failed = useEffectEvent(onError)
  useEffect(() => {
    const controller = new AbortController()
    void fetchKeyCredential(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result)
    }).catch(error => { if (!controller.signal.aborted) failed(error) })
    return () => controller.abort()
  }, [id])

  const reads = useMemo<CredentialDetailReads>(() => {
    async function scoped<T>(result: Promise<T>, signal?: AbortSignal) {
      try { return await result } catch (error) {
        if (!signal?.aborted && error instanceof ApiError && [403, 404].includes(error.status)) onError(error)
        throw error
      }
    }
    return {
      models: (_, range, signal) => scoped(fetchUsageIdentityModels(id, range, signal, true), signal),
      history: (index, options, signal) => scoped(fetchCodexQuotaHistory(index, options, signal, id), signal),
      requests: (_, signal, options) => scoped(fetchKeyCredentialRequests(id, signal, options?.cursor, options?.pageSize), signal),
      errors: (_, signal, cursor, size) => scoped(fetchErrorEvents(id, signal, cursor, size, true), signal),
    }
  }, [id, onError])
  if (!detail) return null
  const [row] = buildCredentialRows([detail], cache, quotaStates, cacheFailed)
  return <ViewerDetailReads.Provider value={reads}>
    <CredentialDetailDrawer open selection={{ kind: 'credential', row }} timeZone={timeZone} onClose={onClose} onAuthRequired={onAuthRequired} />
  </ViewerDetailReads.Provider>
}
