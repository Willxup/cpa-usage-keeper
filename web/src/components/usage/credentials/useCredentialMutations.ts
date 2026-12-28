import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, clearUsageIdentitySubscriptionBilling, renewUsageIdentitySubscriptionBilling, setCredentialDisabled, setCredentialPriority, undoUsageIdentitySubscriptionBillingRenewal, updateUsageIdentityAlias, updateUsageIdentitySubscriptionBilling, type CredentialStatusKind } from '@/lib/api'
import type { UsageIdentity } from '@/lib/types'
import { notify } from '@/stores'
import i18n from '@/i18n'
import type { CredentialEditChange } from './credentialViewModels'
import { SUBSCRIPTION_RENEW_UNDO_WINDOW_MS, type SubscriptionRenewal } from './CredentialSubscriptionTimer'

export interface CredentialStatusFailureHandling {
  /** 401 需要页面重新登录，其它状态只提示。 */
  authRequired: boolean
  /** 顶层提示使用的 i18n key。 */
  noticeKey: string
  /** 只有列表确实过期（404）才值得重新拉取；409 是凭证本身不可单独操作。 */
  refresh: boolean
}

/**
 * 把凭证开关失败映射为提示与刷新决策。
 * 409 分两种来源：凭证的插件多账号子行，以及不支持启停的供应商类型。
 */
export function resolveCredentialStatusFailure(kind: CredentialStatusKind, error: unknown): CredentialStatusFailureHandling {
  if (error instanceof ApiError && error.status === 401) {
    return { authRequired: true, noticeKey: 'usage_stats.credentials_status_update_failed', refresh: false }
  }
  if (error instanceof ApiError && error.status === 404) {
    return { authRequired: false, noticeKey: 'usage_stats.credentials_status_stale_target', refresh: true }
  }
  if (error instanceof ApiError && error.status === 412) {
    return { authRequired: false, noticeKey: 'usage_stats.credentials_config_changed', refresh: false }
  }
  if (error instanceof ApiError && error.status === 409) {
    return {
      authRequired: false,
      noticeKey: kind === 'credential' ? 'usage_stats.credentials_status_conflict_credential' : 'usage_stats.credentials_status_conflict_ai_provider',
      refresh: false,
    }
  }
  return { authRequired: false, noticeKey: 'usage_stats.credentials_status_update_failed', refresh: false }
}

export function useCredentialMutations({ refreshCredentialPages, replaceUsageIdentity, onAuthRequired, onPrioritySaved }: {
  refreshCredentialPages: () => Promise<void>
  replaceUsageIdentity: (identity: UsageIdentity) => void
  onAuthRequired?: () => void
  onPrioritySaved?: () => void
}) {
  const [credentialStatusPending, setCredentialStatusPending] = useState<Record<string, boolean>>({})
  // 开关请求返回时页面参数可能已经变化，ref 始终指向最新 refresh，避免用旧页码或旧筛选覆盖用户当前视图。
  const refreshCredentialPagesRef = useRef(refreshCredentialPages)
  useEffect(() => {
    refreshCredentialPagesRef.current = refreshCredentialPages
  }, [refreshCredentialPages])
  // 开关按钮改用 aria-disabled 后不再由浏览器拦截重复点击，这里用 ref 做与渲染时序无关的兜底。
  const credentialStatusInFlightRef = useRef<Set<string>>(new Set())
  const credentialStatusPendingIdentityIds = useMemo(
    () => new Set(Object.keys(credentialStatusPending).filter((identityId) => credentialStatusPending[identityId])),
    [credentialStatusPending],
  )

  const toggleStatusByKind = useCallback(async (kind: CredentialStatusKind, identityId: string, authIndex: string, disabled: boolean) => {
    // Keeper identity id 是全局唯一的本地主键；auth_index 只用于后端调用，不参与两个列表的 pending 隔离。
    const pendingIdentityId = identityId || authIndex
    if (credentialStatusInFlightRef.current.has(pendingIdentityId)) {
      return
    }
    credentialStatusInFlightRef.current.add(pendingIdentityId)
    setCredentialStatusPending((current) => ({ ...current, [pendingIdentityId]: true }))
    try {
      await setCredentialDisabled(kind, authIndex, disabled)
      // 上游成功后刷新列表，让 enabled only 过滤与图标状态都来自后端结果。
      await refreshCredentialPagesRef.current()
      notify.success(i18n.t(disabled ? 'usage_stats.credentials_status_disable_success' : 'usage_stats.credentials_status_enable_success'), { key: 'credential-status' })
    } catch (error) {
      const failure = resolveCredentialStatusFailure(kind, error)
      if (failure.authRequired) {
        onAuthRequired?.()
        return
      }
      notify.error(i18n.t(failure.noticeKey), { key: 'credential-status' })
      // 404 说明本地列表已经过期，用最新筛选与页码重新拉取，让用户看到真实状态。
      if (failure.refresh) {
        await refreshCredentialPagesRef.current()
      }
    } finally {
      credentialStatusInFlightRef.current.delete(pendingIdentityId)
      setCredentialStatusPending((current) => {
        if (!current[pendingIdentityId]) {
          return current
        }
        const next = { ...current }
        delete next[pendingIdentityId]
        return next
      })
    }
    // 刷新只经由 refreshCredentialPagesRef，避免把点击时的旧闭包固化进依赖列表。
  }, [onAuthRequired])

  const toggleCredentialStatus = useCallback((identityId: string, authIndex: string, disabled: boolean) => {
    void toggleStatusByKind('credential', identityId, authIndex, disabled)
  }, [toggleStatusByKind])

  const toggleAiProviderStatus = useCallback((identityId: string, authIndex: string, disabled: boolean) => {
    void toggleStatusByKind('ai-provider', identityId, authIndex, disabled)
  }, [toggleStatusByKind])

  const savePriorityByKind = useCallback(async (kind: CredentialStatusKind, _identityId: string, authIndex: string, priority: number) => {
    try {
      await setCredentialPriority(kind, authIndex, priority)
      // 重新读取当前筛选和排序；OpenAI provider 的其它 key 也通过服务端结果对齐。
      await refreshCredentialPagesRef.current()
      onPrioritySaved?.()
      notify.success(i18n.t('usage_stats.credentials_priority_save_success'), { key: 'credential-priority' })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onAuthRequired?.()
      if (error instanceof ApiError && error.status === 404) {
        await refreshCredentialPagesRef.current()
      }
      const key = error instanceof ApiError && error.status === 404
        ? 'usage_stats.credentials_priority_stale_target'
        : error instanceof ApiError && error.status === 412
          ? 'usage_stats.credentials_config_changed'
          : error instanceof ApiError && error.status === 409 && kind === 'credential'
            ? 'usage_stats.credentials_priority_conflict_credential'
            : 'usage_stats.credentials_priority_save_failed'
      // 具体原因交给仍打开的浮层显示，这里不再另弹提示。
      throw new Error(i18n.t(key), { cause: error })
    }
  }, [onAuthRequired, onPrioritySaved])

  const saveCredentialPriority = useCallback((identityId: string, authIndex: string, priority: number) =>
    savePriorityByKind('credential', identityId, authIndex, priority), [savePriorityByKind])
  const saveAiProviderPriority = useCallback((identityId: string, authIndex: string, priority: number) =>
    savePriorityByKind('ai-provider', identityId, authIndex, priority), [savePriorityByKind])

  const saveCredentialField = useCallback(async (kind: CredentialStatusKind, id: string, authIndex: string, change: CredentialEditChange) => {
    try {
      if (change.field === 'alias') {
        const updated = await updateUsageIdentityAlias(id, change.value)
        replaceUsageIdentity(updated)
      } else if (change.field === 'priority') {
        await setCredentialPriority(kind, authIndex, change.value)
      } else if (change.field === 'subscription_billing') {
        // 订阅信息是 Keeper 本地字段：写接口直接返回最新身份，先替换本行再随其他字段统一刷新。
        const updated = change.value
          ? await updateUsageIdentitySubscriptionBilling(id, change.value, change.expectedPeriodEnd ?? null)
          : await clearUsageIdentitySubscriptionBilling(id)
        replaceUsageIdentity(updated)
      } else {
        await setCredentialDisabled(kind, authIndex, change.value)
      }
      // 每项成功立即对齐列表和详情；弹框在页面层保留，不随当前行卸载。
      await refreshCredentialPagesRef.current()
      onPrioritySaved?.()
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onAuthRequired?.()
      // 404 和订阅冲突都说明本地看到的已过时，重新拉取后用户关闭再打开即可看到最新状态。
      const stale = error instanceof ApiError && (error.status === 404 || (error.status === 409 && change.field === 'subscription_billing'))
      if (stale) await refreshCredentialPagesRef.current()
      throw error
    }
  }, [replaceUsageIdentity, onAuthRequired, onPrioritySaved])

  // 续订和撤销失败的共同处理：409/404 说明本地看到的到期时间已过期，提示后按当前筛选重新拉取。
  const handleSubscriptionFailure = useCallback(async (error: unknown, failedKey: string) => {
    if (error instanceof ApiError && error.status === 401) {
      onAuthRequired?.()
      return
    }
    const stale = error instanceof ApiError && (error.status === 409 || error.status === 404)
    notify.error(i18n.t(stale ? 'usage_stats.credentials_subscription_billing_conflict' : failedKey), { key: 'credential-subscription' })
    if (stale) await refreshCredentialPagesRef.current()
  }, [onAuthRequired])

  // 撤销窗口按凭证保存在页面层：切换卡片/列表视图或开关详情抽屉时组件会卸载，撤销入口仍保留到窗口结束。
  const [subscriptionRenewals, setSubscriptionRenewals] = useState<Readonly<Record<string, SubscriptionRenewal>>>({})
  const subscriptionRenewalTimersRef = useRef(new Map<string, number>())
  const forgetSubscriptionRenewal = useCallback((identityId: string) => {
    window.clearTimeout(subscriptionRenewalTimersRef.current.get(identityId))
    subscriptionRenewalTimersRef.current.delete(identityId)
    setSubscriptionRenewals((current) => {
      if (!(identityId in current)) return current
      const next = { ...current }
      delete next[identityId]
      return next
    })
  }, [])
  useEffect(() => {
    const timers = subscriptionRenewalTimersRef.current
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer))
      timers.clear()
    }
  }, [])

  const renewCredentialSubscription = useCallback(async (identity: UsageIdentity): Promise<SubscriptionRenewal | null> => {
    const billing = identity.subscription_billing
    if (!billing) return null
    notify.dismiss('credential-subscription')
    try {
      // 带上当前看到的到期时间，双击或多人同时续订时只有第一次生效。
      const result = await renewUsageIdentitySubscriptionBilling(identity.id, billing.current_period_end)
      // 与编辑保存一致：先替换本行，再按当前页码、筛选和排序重新拉取（同时作废在途的旧列表请求）。
      replaceUsageIdentity(result.identity)
      void refreshCredentialPagesRef.current()
      const renewedEnd = result.identity.subscription_billing?.current_period_end
      if (!renewedEnd) return null
      const renewal = { expectedPeriodEnd: renewedEnd, previous: result.undo }
      window.clearTimeout(subscriptionRenewalTimersRef.current.get(identity.id))
      subscriptionRenewalTimersRef.current.set(identity.id, window.setTimeout(() => forgetSubscriptionRenewal(identity.id), SUBSCRIPTION_RENEW_UNDO_WINDOW_MS))
      setSubscriptionRenewals((current) => ({ ...current, [identity.id]: renewal }))
      return renewal
    } catch (error) {
      await handleSubscriptionFailure(error, 'usage_stats.credentials_subscription_billing_renew_failed')
      return null
    }
  }, [forgetSubscriptionRenewal, handleSubscriptionFailure, replaceUsageIdentity])

  const undoCredentialSubscriptionRenewal = useCallback(async (identity: UsageIdentity, renewal: SubscriptionRenewal) => {
    notify.dismiss('credential-subscription')
    try {
      replaceUsageIdentity(await undoUsageIdentitySubscriptionBillingRenewal(identity.id, renewal.expectedPeriodEnd, renewal.previous))
      void refreshCredentialPagesRef.current()
    } catch (error) {
      await handleSubscriptionFailure(error, 'usage_stats.credentials_subscription_billing_undo_failed')
    } finally {
      forgetSubscriptionRenewal(identity.id)
    }
  }, [forgetSubscriptionRenewal, handleSubscriptionFailure, replaceUsageIdentity])

  return { credentialStatusPendingIdentityIds, toggleCredentialStatus, toggleAiProviderStatus,
    saveCredentialPriority, saveAiProviderPriority, saveCredentialField,
    subscriptionRenewals, renewCredentialSubscription, undoCredentialSubscriptionRenewal }
}
