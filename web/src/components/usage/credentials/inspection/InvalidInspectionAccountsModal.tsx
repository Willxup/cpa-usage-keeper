import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { notify } from '@/stores'
import { deleteCredentials, setCredentialsDisabled } from '@/lib/api'
import styles from './QuotaInspection.module.scss'
import { selectAllInvalidInspectionAccountFileNames, invertInvalidInspectionAccountFileNames } from './quotaInspectionModel'

export type InvalidInspectionAccountSession = { action: 'disable' | 'delete'; fileNamesSnapshot: string[] }
export function InvalidInspectionAccountsModal({ session, onClose, onRefreshStatus, onAfterInvalidAccountAction }: {
  session: InvalidInspectionAccountSession
  onClose: () => void
  onRefreshStatus: () => Promise<void>
  onAfterInvalidAccountAction?: () => Promise<void>
}) {
  const { t } = useTranslation()
  const { action, fileNamesSnapshot: fileNames } = session
  const [selectedFileNames, setSelectedFileNames] = useState(() => [...fileNames])
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  useScrollBoundaryContainment(listRef)
  const onCancel = () => { if (!submittingRef.current) onClose() }
  const onToggleFileName = (fileName: string, checked: boolean) => setSelectedFileNames((current) => checked
    ? current.includes(fileName) ? current : [...current, fileName]
    : current.filter((name) => name !== fileName))
  const onSelectAll = () => setSelectedFileNames(selectAllInvalidInspectionAccountFileNames(fileNames))
  const onInvertSelection = () => setSelectedFileNames((current) => invertInvalidInspectionAccountFileNames(fileNames, current))
  const onConfirm = async () => {
    if (submittingRef.current || selectedFileNames.length === 0) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      if (action === 'disable') await setCredentialsDisabled(selectedFileNames, true)
      else await deleteCredentials(selectedFileNames)
      await Promise.all([onRefreshStatus(), onAfterInvalidAccountAction?.()])
      onClose()
      notify.success(t(action === 'disable' ? 'usage_stats.credentials_inspection_accounts_disabled' : 'usage_stats.credentials_inspection_accounts_deleted', { total: selectedFileNames.length }), { key: 'inspection-accounts' })
    } catch {
      notify.error(t('usage_stats.credentials_inspection_invalid_accounts_failed'), { key: 'inspection-accounts' })
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }
  const actionLabel = action === 'delete' ? t('usage_stats.credentials_inspection_delete_action') : t('usage_stats.credentials_inspection_disable_action')
  return (
    <ConfirmModal
      open
      title={t('usage_stats.credentials_inspection_invalid_accounts_title', { action: actionLabel })}
      cancelText={t('common.cancel')}
      confirmText={t('usage_stats.credentials_inspection_invalid_accounts_confirm', { action: actionLabel })}
      confirmVariant={action === 'delete' ? 'danger' : 'primary'}
      confirmDisabled={selectedFileNames.length === 0}
      loading={submitting}
      width={600}
      className={styles.credentialInvalidAccountModal}
      onClose={onCancel}
      onConfirm={onConfirm}
    >
      <div className={styles.credentialInvalidAccountPanel}>
        <p>{t(action === 'delete' ? 'usage_stats.credentials_inspection_delete_invalid_confirm' : 'usage_stats.credentials_inspection_disable_invalid_confirm')}</p>
        <div className={styles.credentialInvalidAccountTip}>{t('usage_stats.credentials_inspection_invalid_accounts_sync_tip')}</div>
        <div className={styles.credentialInvalidAccountToolbar}>
          <span>{selectedFileNames.length} / {fileNames.length}</span>
          <div className={styles.credentialInvalidAccountToolbarActions}>
            <button type="button" onClick={onSelectAll} disabled={submitting || fileNames.length === 0}>
              {t('usage_stats.credentials_inspection_invalid_accounts_select_all')}
            </button>
            <button type="button" onClick={onInvertSelection} disabled={submitting || fileNames.length === 0}>
              {t('usage_stats.credentials_inspection_invalid_accounts_invert_selection')}
            </button>
          </div>
        </div>
        <div ref={listRef} className={styles.credentialInvalidAccountList}>
          {fileNames.map((fileName) => (
            <label key={fileName} className={styles.credentialInvalidAccountItem}>
              <input
                type="checkbox"
                checked={selectedFileNames.includes(fileName)}
                onChange={(event) => onToggleFileName(fileName, event.target.checked)}
                disabled={submitting}
              />
              <span>{fileName}</span>
            </label>
          ))}
        </div>
      </div>
    </ConfirmModal>
  )
}
