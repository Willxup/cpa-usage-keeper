import type { CredentialRow, AiProviderCredentialRow } from './credentialViewModels'
import type { UsageQuotaResetResponse, UsageQuotaResetSelection } from '@/lib/types'
import type { QuotaUsageMode } from './quota/CredentialQuotaPanel'
import type { SubscriptionRenewal } from './CredentialSubscriptionTimer'

export interface CredentialViewProps {
  rows: CredentialRow[]
  timeZone?: string
  quotaUsageMode: QuotaUsageMode
  onRefreshQuotaForAuthIndex?: (authIndex: string) => Promise<void>
  quotaRefreshDisabled?: boolean
  onResetQuotaForAuthIndex?: (authIndex: string, selection?: UsageQuotaResetSelection) => Promise<UsageQuotaResetResponse | void>
  onEdit?: (row: CredentialRow) => void
  onOpenDetails?: (row: CredentialRow) => void
  statusPendingIdentityIds?: ReadonlySet<string>
  onToggleStatus?: (identityId: string, authIndex: string, disabled: boolean) => void
  onSavePriority?: (identityId: string, authIndex: string, priority: number) => Promise<void>
  /** 撤销窗口内的续订，按 identity id 索引。 */
  subscriptionRenewals?: Readonly<Record<string, SubscriptionRenewal>>
  onRenewSubscription?: (row: CredentialRow) => Promise<SubscriptionRenewal | null>
  onUndoSubscriptionRenewal?: (row: CredentialRow, renewal: SubscriptionRenewal) => Promise<void>
}
export interface AiProviderViewProps {
  rows: AiProviderCredentialRow[]
  onEdit?: (row: AiProviderCredentialRow) => void
  onOpenDetails?: (row: AiProviderCredentialRow) => void
  statusPendingIdentityIds?: ReadonlySet<string>
  onToggleStatus?: (identityId: string, authIndex: string, disabled: boolean) => void
  onSavePriority?: (identityId: string, authIndex: string, priority: number) => Promise<void>
}
