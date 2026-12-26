import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip'
import type { CredentialRow } from './credentialViewModels'
import { CredentialKimiSiteBadge, kimiCredentialSite } from './CredentialKimiSiteBadge'
import { CredentialSubscriptionBadge } from './CredentialSubscriptionBadge'
import { CredentialPriorityEditor } from './CredentialPriorityEditor'
import type { CredentialViewProps } from './credentialViewProps'
import styles from './CredentialSections.module.scss'

const CREDENTIAL_EXPIRY_TOOLTIP_SAFE_WIDTH = 300

export function useCredentialExpiryTooltip(rows: CredentialRow[]) {
  const { t } = useTranslation()
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur } = usePortalTooltip({
    maxWidth: CREDENTIAL_EXPIRY_TOOLTIP_SAFE_WIDTH,
  })
  const hoverRowKeyRef = useRef<string | null>(null)
  const focusRowKeyRef = useRef<string | null>(null)
  const [activeRowKey, setActiveRowKey] = useState<string | null>(null)

  const activeExpiryRow = activeRowKey
    ? rows.find((row) => (row.identity.id || row.identity.identity) === activeRowKey)
    : undefined
  const activeExpiryTooltipText = activeExpiryRow?.expiresAtLabel
    ? t('usage_stats.credentials_expiry_tooltip', { value: activeExpiryRow.expiresAtLabel })
    : ''

  const badges = (row: CredentialRow, onSavePriority: CredentialViewProps['onSavePriority']) => {
    const rowKey = row.identity.id || row.identity.identity
    const expiryTooltipText = row.expiresAtLabel
      ? t('usage_stats.credentials_expiry_tooltip', { value: row.expiresAtLabel })
      : ''

    return (kimiCredentialSite(row.identity.type) || row.subscriptionBadge || row.remainingDaysLabel || row.priorityLabel || (onSavePriority && !row.identity.is_deleted) ? (
      <span className={styles.credentialIdentityBadges}>
        <CredentialKimiSiteBadge identityType={row.identity.type} />
        {row.subscriptionBadge && <CredentialSubscriptionBadge model={row.subscriptionBadge} />}
        {row.remainingDaysLabel && row.expiresAtLabel
          ? (
            <span
              className={styles.credentialRemainingDaysBadge}
              tabIndex={0}
              aria-label={`${row.remainingDaysLabel}; ${expiryTooltipText}`}
              onMouseEnter={(event) => {
                hoverRowKeyRef.current = rowKey
                setActiveRowKey(rowKey)
                showOnMouseEnter(expiryTooltipText, event.currentTarget)
              }}
              onMouseLeave={(event) => {
                if (hoverRowKeyRef.current === rowKey) {
                  hoverRowKeyRef.current = null
                }
                setActiveRowKey(hoverRowKeyRef.current ?? focusRowKeyRef.current)
                hideOnMouseLeave(event.currentTarget)
              }}
              onFocus={(event) => {
                focusRowKeyRef.current = rowKey
                setActiveRowKey(hoverRowKeyRef.current ?? rowKey)
                showOnFocus(expiryTooltipText, event.currentTarget)
              }}
              onBlur={(event) => {
                if (focusRowKeyRef.current === rowKey) {
                  focusRowKeyRef.current = null
                }
                setActiveRowKey(hoverRowKeyRef.current ?? focusRowKeyRef.current)
                hideOnBlur(event.currentTarget)
              }}
            >
              {row.remainingDaysLabel}
            </span>
          )
          : row.remainingDaysLabel && <span className={styles.credentialRemainingDaysBadge}>{row.remainingDaysLabel}</span>}
        <CredentialPriorityEditor
          priority={row.identity.priority}
          displayName={row.displayName}
          readOnly={!onSavePriority || row.identity.is_deleted}
          onSave={onSavePriority ? (priority) => onSavePriority(row.identity.id || row.identity.identity, row.identity.identity, priority) : undefined}
        />
      </span>
    ) : undefined)
  }

  const portal = (
    <PortalTooltip
      tooltip={activeExpiryTooltipText ? tooltip : null}
      className={styles.credentialExpiryTooltip}
    >
      {activeExpiryTooltipText}
    </PortalTooltip>
  )

  return { badges, portal }
}
