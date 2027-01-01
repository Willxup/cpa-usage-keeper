import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, fetchUsageQuotaRefreshTask, isCostsBusy, refreshUsageQuotas } from '@/lib/api'
import i18n from '@/i18n'
import type { UsageQuotaCheckResponse, UsageQuotaRefreshResponse } from '@/lib/types'
import { notify } from '@/stores'

export interface QuotaState {
  loading?: boolean
  error?: string
  refreshStatus?: 'queued' | 'running' | 'completed' | 'failed'
}

export interface PendingRefreshTask {
  authIndex: string
  source: 'batch' | 'row'
}

interface UseQuotaRefreshTasksOptions {
  enabled: boolean
  viewer?: { onAccessChange: (error: ApiError) => void }
  currentAuthIndexes?: string[]
  quotaStateByAuthIndex: Record<string, QuotaState>
  applyRefreshUpdates: (states: Record<string, QuotaState>, quotas?: Record<string, UsageQuotaCheckResponse>) => void
  onAuthRequired?: () => void
}

export interface QuotaRefreshTasksState {
  quotaStateByAuthIndex: Record<string, QuotaState>
  quotaRefreshing: boolean
  pollCostsBusy: boolean
  refreshQuotaForCurrentCredentialPage: () => Promise<void>
  refreshQuotaForAuthIndex: (authIndex: string) => Promise<void>
  resetQuotaRefreshTasks: () => void
}

export function useQuotaRefreshTasks({ enabled, currentAuthIndexes, quotaStateByAuthIndex, applyRefreshUpdates, onAuthRequired, viewer }: UseQuotaRefreshTasksOptions): QuotaRefreshTasksState {
  const [pendingRefreshTasks, setPendingRefreshTasks] = useState<PendingRefreshTask[]>([])
  const [pollCostsBusy, setPollCostsBusy] = useState(false)
  const [batchRefreshSubmitting, setBatchRefreshSubmitting] = useState(false)
  const requestGenerationRef = useRef(0)
  const pollControllerRef = useRef<AbortController | null>(null)
  const resetQuotaRefreshTasks = useCallback(() => {
    // 已受理的上游 POST 不取消；只让旧提交和轮询失去页面状态写入权。
    requestGenerationRef.current += 1
    pollControllerRef.current?.abort()
    pollControllerRef.current = null
    setPollCostsBusy(false)
    setPendingRefreshTasks([])
    setBatchRefreshSubmitting(false)
  }, [])
  const quotaRefreshing = useMemo(
    // 右上角批量按钮只跟批量任务相关；单行刷新不占用全局刷新状态。
    () => batchRefreshSubmitting || pendingRefreshTasks.some((task) => task.source === 'batch'),
    [batchRefreshSubmitting, pendingRefreshTasks],
  )

  useEffect(() => () => {
    // 组件卸载后仅退休旧提交响应，不取消服务端已受理的额度刷新任务。
    requestGenerationRef.current += 1
    pollControllerRef.current?.abort()
    pollControllerRef.current = null
  }, [])

  useEffect(() => {
    if (!enabled || pendingRefreshTasks.length === 0) {
      return
    }
    let cancelled = false
    let timer: number | undefined
    const controller = new AbortController()
    const generation = requestGenerationRef.current
    pollControllerRef.current = controller
    const isCurrent = () => !cancelled && !controller.signal.aborted && requestGenerationRef.current === generation
    const poll = async () => {
      // 一轮轮询内同时查询所有未完成 task，再统一合并状态和 quota 缓存。
      let costsBusy = false
      const settledAuthIndexes = new Set<string>()
      const stateUpdates: Record<string, QuotaState> = {}
      const quotaResponseUpdates: Record<string, UsageQuotaCheckResponse> = {}

      await Promise.all(pendingRefreshTasks.map(async (task) => {
        try {
          const response = viewer
            ? await fetchUsageQuotaRefreshTask(task.authIndex, controller.signal, true)
            : await fetchUsageQuotaRefreshTask(task.authIndex, controller.signal)
          if (!isCurrent()) {
            return
          }
          stateUpdates[task.authIndex] = {
            refreshStatus: response.status,
            error: response.status === 'failed' ? quotaRefreshDisplayError(response.error) : undefined,
          }
          if (response.status === 'completed' || response.status === 'failed') {
            settledAuthIndexes.add(task.authIndex)
          }
          if (response.status === 'completed' && response.quota) {
            quotaResponseUpdates[task.authIndex] = response.quota
          }
        } catch (nextError) {
          if (!isCurrent()) {
            return
          }
          if (viewer && nextError instanceof ApiError && [403, 404].includes(nextError.status)) {
            resetQuotaRefreshTasks()
            viewer.onAccessChange(nextError)
            return
          }
          // 费用读取暂时被锁住，任务本身仍有效，沿用本轮之后的状态查询，不重新提交。
          if (isCostsBusy(nextError)) {
            costsBusy = true
            return
          }
          const errorUpdate = buildQuotaRefreshTaskErrorUpdate(task.authIndex, nextError, onAuthRequired)
          if (errorUpdate.settled) {
            settledAuthIndexes.add(task.authIndex)
          }
          if (errorUpdate.stateUpdate) {
            stateUpdates[task.authIndex] = errorUpdate.stateUpdate
          } else {
            // 404 表示任务已从后端消失，清除队列和旧额度，不伪造失败或完成。
            stateUpdates[task.authIndex] = {}
          }
        }
      }))

      if (!isCurrent()) {
        return
      }
      setPollCostsBusy(costsBusy)
      applyRefreshUpdates(stateUpdates, quotaResponseUpdates)
      if (settledAuthIndexes.size > 0) {
        setPendingRefreshTasks((current) => current.filter((task) => !settledAuthIndexes.has(task.authIndex)))
      }
      // 当前轮完成后再延迟下一轮，避免请求慢时多个轮询批次重叠。
      timer = window.setTimeout(() => {
        void poll()
      }, 5_000)
    }

    void poll()

    return () => {
      cancelled = true
      controller.abort()
      if (pollControllerRef.current === controller) {
        pollControllerRef.current = null
      }
      if (timer !== undefined) {
        window.clearTimeout(timer)
      }
    }
  }, [enabled, onAuthRequired, pendingRefreshTasks, applyRefreshUpdates, resetQuotaRefreshTasks, viewer])

  const startQuotaRefresh = useCallback(async (authIndexes: string[], source: PendingRefreshTask['source']) => {
    if (authIndexes.length === 0) {
      return
    }
    const generation = requestGenerationRef.current
    notify.dismiss('quota-refresh')
    if (source === 'batch') {
      setBatchRefreshSubmitting(true)
    }
    try {
      const response = viewer ? await refreshUsageQuotas(authIndexes, undefined, true) : await refreshUsageQuotas(authIndexes)
      if (requestGenerationRef.current !== generation) return
      const submission = buildQuotaRefreshSubmissionUpdate(response, source)
      // 后端返回的是每个 auth_index 对应的独立 task，前端按 auth_index 去重保存。
      setPendingRefreshTasks((current) => {
        const nextByAuthIndex = new Map(current.map((task) => [task.authIndex, task]))
        for (const task of submission.pendingTasks) {
          nextByAuthIndex.set(task.authIndex, task)
        }
        return Array.from(nextByAuthIndex.values())
      })
      applyRefreshUpdates(submission.stateUpdates)
    } catch (nextError) {
      if (requestGenerationRef.current !== generation) return
      if (nextError instanceof ApiError && nextError.status === 401) {
        onAuthRequired?.()
        return
      }
      if (viewer && nextError instanceof ApiError && [403, 404].includes(nextError.status)) {
        resetQuotaRefreshTasks()
        viewer.onAccessChange(nextError)
        return
      }
      // 提交失败时没有任何凭证进入刷新，不属于某一行；已受理任务的失败仍显示在对应限额位置。
      if (isCostsBusy(nextError)) notify.info(i18n.t('notification.costs_updating'), { key: 'quota-refresh' })
      else notify.error(quotaRefreshDisplayError(), { key: 'quota-refresh' })
    } finally {
      if (source === 'batch' && requestGenerationRef.current === generation) {
        setBatchRefreshSubmitting(false)
      }
    }
  }, [onAuthRequired, applyRefreshUpdates, resetQuotaRefreshTasks, viewer])

  const refreshQuotaForCurrentCredentialPage = useCallback(async () => {
    if (!currentAuthIndexes) return
    // 批量刷新只提交当前页且未在工作的条目，单行刷新中的任务不会重复入队。
    const refreshableAuthIndexes = currentAuthIndexes.filter((authIndex) => !isQuotaRefreshWorking(quotaStateByAuthIndex[authIndex]))
    await startQuotaRefresh(refreshableAuthIndexes, 'batch')
  }, [currentAuthIndexes, quotaStateByAuthIndex, startQuotaRefresh])

  const refreshQuotaForAuthIndex = useCallback(async (authIndex: string) => {
    if (isQuotaRefreshWorking(quotaStateByAuthIndex[authIndex])) {
      return
    }
    await startQuotaRefresh([authIndex], 'row')
  }, [quotaStateByAuthIndex, startQuotaRefresh])

  return {
    quotaStateByAuthIndex,
    quotaRefreshing,
    pollCostsBusy: enabled && pollCostsBusy,
    refreshQuotaForCurrentCredentialPage,
    refreshQuotaForAuthIndex,
    resetQuotaRefreshTasks,
  }
}

export function buildQuotaRefreshSubmissionUpdate(response: UsageQuotaRefreshResponse, source: PendingRefreshTask['source']): { pendingTasks: PendingRefreshTask[]; stateUpdates: Record<string, QuotaState> } {
  const pendingTasks: PendingRefreshTask[] = []
  const stateUpdates: Record<string, QuotaState> = {}
  for (const task of response.tasks) {
    // 新建成功的 task 进入轮询列表，后续由 /quota/refresh/:auth_index 收敛到 completed/failed。
    pendingTasks.push({ authIndex: task.authIndex, source })
    stateUpdates[task.authIndex] = {
      refreshStatus: 'queued',
      error: undefined,
    }
  }
  for (const rejected of response.rejected ?? []) {
    if (rejected.error === 'duplicate') {
      // duplicate 表示后端已有同 auth_index 的 queued/running 任务，前端继续轮询这条现有任务即可。
      pendingTasks.push({ authIndex: rejected.authIndex, source })
      stateUpdates[rejected.authIndex] = {
        refreshStatus: 'queued',
        error: undefined,
      }
      continue
    }
    // 其它拒绝是确定性业务错误，不会有后台任务产出结果，直接展示失败原因。
    stateUpdates[rejected.authIndex] = {
      refreshStatus: 'failed',
      error: quotaRefreshDisplayError(rejected.error),
    }
  }
  return { pendingTasks, stateUpdates }
}

export function buildQuotaRefreshTaskErrorUpdate(authIndex: string, error: unknown, onAuthRequired?: () => void): { authIndex: string; settled: boolean; stateUpdate?: QuotaState } {
  if (error instanceof ApiError && error.status === 404) {
    return { authIndex, settled: true }
  }
  if (error instanceof ApiError && error.status === 401) {
    // 认证失效时结束当前行轮询，避免页面停留在 queued/running 假状态。
    onAuthRequired?.()
    return {
      authIndex,
      settled: true,
      stateUpdate: {
        refreshStatus: 'failed',
        error: i18n.t('usage_stats.credentials_refresh_error_unauthorized', { defaultValue: 'Please sign in again to refresh quota.' }),
      },
    }
  }
  return {
    authIndex,
    settled: true,
    stateUpdate: {
      refreshStatus: 'failed',
      error: quotaErrorMessage(error),
    },
  }
}

function isQuotaRefreshWorking(state: QuotaState | undefined): boolean {
  return state?.refreshStatus === 'queued' || state?.refreshStatus === 'running'
}

export function quotaRefreshDisplayError(error?: string): string {
  switch (error) {
    case 'duplicate':
      return i18n.t('usage_stats.credentials_refresh_error_duplicate', { defaultValue: 'Quota refresh is already running for this credential.' })
    case 'duplicate_request':
      return i18n.t('usage_stats.credentials_refresh_error_duplicate_request', { defaultValue: 'This credential was already included in the refresh request.' })
    case 'not_credential':
      return i18n.t('usage_stats.credentials_refresh_error_not_credential', { defaultValue: 'Quota refresh only supports local credentials.' })
    case 'unsupported':
      return i18n.t('usage_stats.credentials_refresh_error_unsupported', { defaultValue: 'Quota refresh is not supported for this credential type.' })
    case 'not_found':
      return i18n.t('usage_stats.credentials_refresh_error_not_found', { defaultValue: 'This credential is no longer available.' })
    case 'invalid':
      return i18n.t('usage_stats.credentials_refresh_error_invalid', { defaultValue: 'This credential cannot be refreshed.' })
  }
  return error || i18n.t('usage_stats.credentials_refresh_error_failed', { defaultValue: 'Quota refresh failed' })
}

function quotaErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return 'Quota request failed'
}
