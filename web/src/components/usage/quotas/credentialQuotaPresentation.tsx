import { useTranslation } from 'react-i18next'
import type { ViewerQuotaAccount, ViewerQuotaRow } from '@/lib/types'
import type { CredentialRow, DisplayQuota } from '../credentials/credentialViewModels'
import { CredentialQuotaPanel } from '../credentials/quota/CredentialQuotaPanel'
import { QuotaFreshness } from './QuotaFreshness'
import { QuotaPoolSection } from './QuotaPoolSection'
import { QuotaWindowTimeline } from './QuotaWindowTimeline'
import { quotaDisplayStatus } from './quotaDisplay'
import { useQuotaClock } from './useQuotaClock'
import styles from './QuotaFreshness.module.scss'

// Admin data is adapted only for shared presentation. Viewer data comes from
// the dedicated server-side allowlist, never from these credential rows.
function credentialQuotaAccount(row: CredentialRow): ViewerQuotaAccount {
  const hasDisplayQuota = row.displayQuotas.length > 0 || row.quota.some((item) => item.scope === 'balance')
  const unavailable = row.quotaLoading || row.quotaError || row.refreshStatus === 'queued' || row.refreshStatus === 'running' || row.refreshStatus === 'failed' || !hasDisplayQuota
  return {
    id: row.identity.id || row.identity.identity,
    label: row.displayName,
    provider: row.identity.type,
    status: unavailable ? 'unavailable' : row.quotaCache?.status ?? 'cached',
    updated_at: row.quotaCache?.updated_at,
    fresh_until: row.quotaCache?.fresh_until,
    rows: unavailable ? [] : row.displayQuotas.map(displayQuotaRow),
  }
}

function displayQuotaRow(quota: DisplayQuota): ViewerQuotaRow {
  return { id: quota.key, label: quota.label, limit_reached: quota.limitReached, remaining_percent: quota.barPercent ?? undefined, reset_at: quota.resetText, window_seconds: quota.windowSeconds }
}

export function CredentialQuotaFreshness({ row, clockOffset }: { row: CredentialRow; clockOffset?: number }) {
  const now = useQuotaClock(clockOffset)
  const account = credentialQuotaAccount(row)
  return <QuotaFreshness status={quotaDisplayStatus(account, now)} updatedAt={account.updated_at} now={now} />
}

export function CredentialQuotaPanelWithFreshness(props: Parameters<typeof CredentialQuotaPanel>[0]) {
  return <div>
    <CredentialQuotaFreshness row={props.row} clockOffset={props.clockOffset} />
    <CredentialQuotaPanel {...props} />
  </div>
}

export function CredentialQuotaTimeline({ rows, clockOffset, scheduledRefreshEnabled }: { rows: CredentialRow[]; clockOffset: number; scheduledRefreshEnabled?: boolean | null }) {
  const { t } = useTranslation()
  const now = useQuotaClock(clockOffset)
  const accounts = rows.filter((row) => !row.identity.is_deleted && row.identity.disabled !== true).map(credentialQuotaAccount)
  return <>
    {scheduledRefreshEnabled === false && <p className={styles.notice}>{t('key_quota.schedule_disabled')}</p>}
    <QuotaPoolSection clockOffset={clockOffset} />
    <QuotaWindowTimeline accounts={accounts} now={now} />
  </>
}
