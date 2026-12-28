import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LoadState } from '@/components/ui/LoadState'
import { Button } from '@/components/ui/Button'
import { useScopedToast } from '@/hooks/useScopedToast'
import { notify } from '@/stores'
import { Input } from '@/components/ui/Input'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { SwitchControl } from '@/components/ui/SwitchControl'
import { IconCheck } from '@/components/ui/icons'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import { resolveCredentialBrand } from '@/lib/brands'
import { ApiError, fetchCredentialAccess, saveCredentialAccess } from '@/lib/api'
import type { CredentialAccess, CredentialAccessResponse } from '@/lib/types'
import styles from './CredentialAccessModal.module.scss'

interface Props {
  id: string
  name: string
  onClose: () => void
  onSaved: () => void
  onAuthRequired?: () => void
}

export function CredentialAccessModal({ id, name, onClose, onSaved, onAuthRequired }: Props) {
  const { t } = useTranslation()
  const [data, setData] = useState<CredentialAccessResponse>()
  const [draft, setDraft] = useState<CredentialAccess>()
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const loading = !data && !error
  useScopedToast(error, { retry: () => { setError(''); setAttempt(n => n + 1) } })
  const list = useRef<HTMLDivElement>(null)
  const loadFailed = useEffectEvent((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onAuthRequired?.()
    else setError(t('usage_stats.key_access_load_failed'))
  })
  useEffect(() => {
    const controller = new AbortController()
    void fetchCredentialAccess(id, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setData(result)
      setDraft(result.access)
    }).catch(err => {
      if (!controller.signal.aborted) loadFailed(err)
    })
    return () => controller.abort()
  }, [id, attempt])

  const selected = new Set(draft?.identityIds)
  const query = search.trim().toLowerCase()
  const results = data?.options.filter(item =>
    [item.name, item.displayName, item.type, item.fileName].some(value => value?.toLowerCase().includes(query))) ?? []
  const all = results.length > 0 && results.every(item => selected.has(item.id))
  const dirty = data && draft && (draft.canViewDetail !== data.access.canViewDetail || draft.canRefreshQuota !== data.access.canRefreshQuota ||
    selected.size !== data.access.identityIds.length || data.access.identityIds.some(key => !selected.has(key)))

  // 搜索只影响本次勾选的范围，不丢弃其他搜索结果中已选的文件。
  function change(ids: string[], checked: boolean) {
    if (!draft) return
    const next = new Set(selected)
    for (const key of ids) {
      if (checked) next.add(key)
      else next.delete(key)
    }
    setDraft({ identityIds: [...next], canViewDetail: next.size > 0 && draft.canViewDetail, canRefreshQuota: next.size > 0 && draft.canRefreshQuota })
  }
  function permission(field: 'canViewDetail' | 'canRefreshQuota', title: string, hint: string) {
    const label = <><strong>{title}</strong><small>{hint}</small></>
    if (!draft) return <div className={styles.permission}>
      <span className={styles.permissionText}>{label}</span>
      <span className={styles.switchPlaceholder} aria-hidden="true" />
    </div>
    return <SwitchControl className={styles.permission} labelClassName={styles.permissionText} checked={draft[field]}
      disabled={!selected.size} onChange={checked => setDraft({ ...draft, [field]: checked })}
      ariaLabel={title} label={label} />
  }
  async function save() {
    if (!data || !draft || saving) return
    setSaving(true)
    try {
      await saveCredentialAccess(id, data, draft)
      onSaved()
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onAuthRequired?.()
      else notify.error(t(err instanceof ApiError && err.status === 409 ? 'usage_stats.key_access_conflict' : 'usage_stats.key_access_failed'), { key: 'key-access' })
    } finally {
      setSaving(false)
    }
  }
  return <Modal open width={566} className={styles.dialog} onClose={onClose} closeDisabled={saving}
    headerClassName={styles.header} bodyClassName={styles.body} footerClassName={styles.footer}
    title={<span className={styles.title}>{t('usage_stats.key_access_title')}<small>{name}</small></span>}
    footer={<>
      {loading ? <LoadState compact className={styles.count} /> : (
        <span className={styles.count} role="status">
          {data && t('usage_stats.key_access_selected', { count: selected.size, total: data.options.length })}
        </span>
      )}
      <Button variant="secondary" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
      <Button onClick={() => void save()} loading={saving} disabled={!dirty}>{t('common.save')}</Button>
    </>}>
    <fieldset disabled={saving} className={styles.fields}>
      <div className={styles.tools}>
        <strong>{t('usage_stats.key_access_visible')}</strong>
        <button disabled={!results.length} onClick={() => change(results.map(item => item.id), !all)}>
          {t(all ? 'usage_stats.key_access_unselect' : 'usage_stats.key_access_select')}
        </button>
      </div>
      <Input type="search" variant="subtle" value={search} disabled={!data} aria-label={t('usage_stats.key_access_search')}
        placeholder={t('usage_stats.key_access_search')} onChange={e => { setSearch(e.target.value); list.current?.scrollTo?.(0, 0) }} />
      <div ref={list} className={styles.options} aria-busy={loading}>
        {loading && <div className={styles.skeleton} aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => <span key={i} />)}
        </div>}
        {!data && error && <EmptyState variant="plain" className={styles.failure} title={t('common.data_unavailable')} />}
        {data && !results.length && <p>{t('usage_stats.key_access_empty')}</p>}
        {results.map(item => <label key={item.id}>
          <input type="checkbox" checked={selected.has(item.id)} onChange={e => change([item.id], e.target.checked)} />
          <span className={styles.tick}><IconCheck size={13} /></span>
          <ProviderBrandIcon brand={resolveCredentialBrand(item.type)} size={23} />
          <span className={styles.file}><strong>{item.displayName}</strong><small>{item.fileName || item.type}</small></span>
          {item.disabled && <small>{t('usage_stats.credentials_detail_disabled')}</small>}
        </label>)}
      </div>
      <div className={styles.permissions}>
        {permission('canViewDetail', t('usage_stats.key_access_allow_details'), t('usage_stats.key_access_detail_hint'))}
        {permission('canRefreshQuota', t('usage_stats.key_access_allow_refresh'), t('usage_stats.key_access_refresh_hint'))}
      </div>
    </fieldset>
  </Modal>
}
