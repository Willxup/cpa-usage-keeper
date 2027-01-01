import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useCredentialEnterSave } from './useCredentialEnterSave'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { notify } from '@/stores'
import { Input } from '@/components/ui/Input'
import { SwitchControl } from '@/components/ui/SwitchControl'
import { ApiError } from '@/lib/api'
import { parseCredentialPriority } from './CredentialPriorityEditor'
import { isCredentialStatusToggleSupported } from './CredentialStatusToggle'
import type { CredentialDetailSelection, CredentialEditChange } from './credentialViewModels'
import { CredentialSubscriptionEditor, subscriptionBillingDraftInput, subscriptionBillingDraftOf } from './CredentialSubscriptionEditor'
import styles from './CredentialSections.module.scss'

interface CredentialEditModalProps {
  selection: CredentialDetailSelection
  onClose: () => void
  onSaveField: (change: CredentialEditChange) => Promise<void>
  onSaved: () => void
  fallbackFocusRef?: RefObject<HTMLElement | null>
  /** 项目时区，订阅到期时间按它理解和展示。 */
  timeZone?: string
}

// 弹框挂在页面层，保存导致列表重新排序或过滤掉当前行时仍保留草稿。
export function CredentialEditModal({ selection, onClose, onSaveField, onSaved, fallbackFocusRef, timeZone }: CredentialEditModalProps) {
  const { t, i18n } = useTranslation()
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 入口在另一个仍打开的弹层（例如详情抽屉）里时，入口随保存卸载后焦点留在该弹层，不落到被遮住的页面。
    const openerDialog = opener?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') ?? null
    const fallback = fallbackFocusRef?.current
    // 在公共 Modal 转移焦点之前记住入口；等卸载所在的提交完成后再判断入口是否仍存在。
    return () => {
      queueMicrotask(() => {
        const target = opener?.isConnected ? opener : openerDialog?.isConnected ? openerDialog : fallback?.isConnected ? fallback : null
        target?.focus()
      })
    }
  }, [fallbackFocusRef])
  const { identity, displayName } = selection.row
  const subscriptionSupported = selection.kind === 'credential'
  const [saved, setSaved] = useState({
    alias: identity.alias ?? '',
    priority: identity.priority ?? 0,
    disabled: identity.disabled ?? false,
    subscription_billing: subscriptionBillingDraftInput(subscriptionBillingDraftOf(identity.subscription_billing)) ?? null,
  })
  const [subscriptionDraft, setSubscriptionDraft] = useState(() => subscriptionBillingDraftOf(identity.subscription_billing))
  // 草稿所依据的到期时间（未设置为 null）；保存时带回，他人已续订、修改或首次设置时后端拒绝，旧草稿不会覆盖对方的结果。
  const [subscriptionExpectedPeriodEnd] = useState(() => identity.subscription_billing?.current_period_end ?? null)
  const [alias, setAlias] = useState(saved.alias)
  const [priority, setPriority] = useState(String(saved.priority))
  const [enabled, setEnabled] = useState(!saved.disabled)
  const [saving, setSaving] = useState(false)
  const partial = useRef(false)
  const priorityInput = useRef<HTMLInputElement>(null)
  const [priorityInvalid, setPriorityInvalid] = useState(false)
  // 自定义天数刚切换出来时先不标红，提交被拦下后再标出问题字段。
  const [cycleSubmitRejected, setCycleSubmitRejected] = useState(false)
  const busyRef = useRef(false)
  const statusSupported = selection.kind === 'credential' || isCredentialStatusToggleSupported(identity.type)
  const readOnly = Boolean(identity.is_deleted)
  const parsedPriority = parseCredentialPriority(priority)
  // undefined 表示自定义天数无效：算作有改动，保存时给出提示而不是静默忽略。
  const subscriptionInput = subscriptionBillingDraftInput(subscriptionDraft)
  const subscriptionDirty = subscriptionSupported && (subscriptionInput === undefined || JSON.stringify(subscriptionInput) !== JSON.stringify(saved.subscription_billing))
  const dirty = alias.trim() !== saved.alias.trim() || parsedPriority !== saved.priority || (statusSupported && !enabled !== saved.disabled) || subscriptionDirty

  const save = async () => {
    if (busyRef.current || readOnly || !dirty) return
    if (parsedPriority === null) {
      setPriorityInvalid(true)
      priorityInput.current?.focus()
      notify.error(t('usage_stats.credentials_priority_invalid'), { key: 'credential-edit' })
      return
    }
    if (subscriptionDirty && subscriptionInput === undefined) {
      setCycleSubmitRejected(true)
      notify.error(t('usage_stats.credentials_subscription_billing_invalid_cycle'), { key: 'credential-edit' })
      return
    }
    const changes: CredentialEditChange[] = []
    if (alias.trim() !== saved.alias.trim()) changes.push({ field: 'alias', value: alias.trim() })
    if (parsedPriority !== saved.priority) changes.push({ field: 'priority', value: parsedPriority })
    if (statusSupported && !enabled !== saved.disabled) changes.push({ field: 'disabled', value: !enabled })
    if (subscriptionDirty && subscriptionInput !== undefined) changes.push({ field: 'subscription_billing', value: subscriptionInput, expectedPeriodEnd: subscriptionInput ? subscriptionExpectedPeriodEnd : undefined })
    busyRef.current = true
    setSaving(true)
    let completed = 0
    let failedField: CredentialEditChange['field'] | null = null
    try {
      // 各字段使用现有独立接口，逐项记住成功结果；失败后只重试未保存部分。
      for (const change of changes) {
        failedField = change.field
        await onSaveField(change)
        setSaved((current) => ({ ...current, [change.field]: change.value }))
        completed += 1
      }
      onSaved()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) return
      partial.current ||= completed > 0
      const key = failedField === 'subscription_billing' && cause instanceof ApiError && cause.status === 409
        ? 'usage_stats.credentials_subscription_billing_conflict'
        : cause instanceof ApiError && cause.status === 404
        ? 'usage_stats.credentials_priority_stale_target'
        : cause instanceof ApiError && cause.status === 412
          ? 'usage_stats.credentials_config_changed'
          : cause instanceof ApiError && cause.status === 409
            ? selection.kind === 'credential' ? 'usage_stats.credentials_priority_conflict_credential' : 'usage_stats.credentials_edit_unsupported'
            : 'usage_stats.credentials_edit_failed'
      // 部分成功时省去泛化的「保存失败」，保留需要用户处理的具体原因。
      const message = partial.current
        ? [t('usage_stats.credentials_edit_partial'), key !== 'usage_stats.credentials_edit_failed' && t(key)].filter(Boolean).join(' · ')
        : t(key)
      notify.show(partial.current ? 'warning' : 'error', message, { key: 'credential-edit' })
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }

  const enterSave = useCredentialEnterSave(save)

  return (
    <Modal open title={t('usage_stats.credentials_edit_title')} width={600} closeDisabled={saving}
      onClose={() => { if (!busyRef.current) onClose() }}
      footer={<>
        <Button variant="secondary" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
        <Button loading={saving} disabled={!dirty || readOnly} onClick={() => void save()}>{t('common.save')}</Button>
      </>}>
      <form {...enterSave} className={styles.credentialEditForm} onSubmit={(event) => { event.preventDefault(); void save() }}>
        <p className={styles.credentialEditName}>{displayName}</p>
        <Input label={t('usage_stats.credentials_edit_alias')} variant="subtle" value={alias} maxLength={50} disabled={saving || readOnly}
          placeholder={t('usage_stats.credentials_alias_placeholder')}
          hint={t('usage_stats.credentials_edit_alias_hint')} onChange={(event) => setAlias(event.target.value)} />
        <div className={styles.credentialEditStatusRow}>
          <span>{t('usage_stats.credentials_edit_status')}</span>
          <SwitchControl
            checked={enabled}
            disabled={!statusSupported || saving || readOnly}
            label={t(enabled ? 'usage_stats.credentials_edit_enabled' : 'usage_stats.credentials_edit_disabled')}
            ariaLabel={t('usage_stats.credentials_edit_status')}
            variant="pill"
            onChange={setEnabled}
          />
        </div>
        {!statusSupported && <p className={styles.credentialEditHint}>{t('usage_stats.credentials_edit_unsupported')}</p>}
        <Input ref={priorityInput} invalid={priorityInvalid} label={t('usage_stats.credentials_edit_priority')} variant="subtle" type="text" value={priority} disabled={saving || readOnly}
          hint={t('usage_stats.credentials_priority_order_hint')} onChange={(event) => { setPriority(event.target.value); setPriorityInvalid(false) }} />
        {selection.kind === 'ai-provider' && identity.type.trim().toLowerCase() === 'openai' &&
          <p className={styles.credentialEditHint}>{t('usage_stats.credentials_priority_openai_scope')}</p>}
        {subscriptionSupported && (
          <CredentialSubscriptionEditor
            draft={subscriptionDraft}
            onChange={(draft) => {
              setSubscriptionDraft(draft)
              setCycleSubmitRejected(false)
            }}
            showCycleError={cycleSubmitRejected}
            disabled={saving || readOnly}
            timeZone={timeZone}
            locale={i18n.language}
          />
        )}
      </form>
    </Modal>
  )
}
