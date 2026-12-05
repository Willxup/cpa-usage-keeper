import { useTranslation } from 'react-i18next'
import { PillSwitcher } from '@/components/ui/PillSwitcher'
import type { CredentialViewMode } from './credentialListPreferences'
import type { QuotaUsageMode } from './quota/CredentialQuotaPanel'

const iconProps = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const }

export function CredentialViewModeSwitch({ mode, onChange }: { mode: CredentialViewMode; onChange: (mode: CredentialViewMode) => void }) {
  const { t } = useTranslation()
  return (
    <PillSwitcher
      variant="icon"
      ariaLabel={t('usage_stats.credentials_view_layout')}
      value={mode}
      onChange={onChange}
      options={[
        {
          value: 'cards',
          ariaLabel: t('usage_stats.credentials_view_cards'),
          tooltipLabel: t('usage_stats.credentials_view_cards'),
          icon: <svg {...iconProps}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>,
        },
        {
          value: 'list',
          ariaLabel: t('usage_stats.credentials_view_list'),
          tooltipLabel: t('usage_stats.credentials_view_list'),
          icon: <svg {...iconProps}><path d="M9 5h12M9 12h12M9 19h12" /><path d="M3 5h.01M3 12h.01M3 19h.01" strokeWidth="3" /></svg>,
        },
      ]}
    />
  )
}

export function QuotaUsageModeSwitch({ mode, onChange }: { mode: QuotaUsageMode; onChange: (mode: QuotaUsageMode) => void }) {
  const { t } = useTranslation()
  return (
    <PillSwitcher
      variant="icon"
      ariaLabel={t('usage_stats.credentials_quota_usage_mode_aria')}
      value={mode}
      onChange={onChange}
      options={[
        {
          value: 'current',
          ariaLabel: t('usage_stats.credentials_quota_usage_current_full'),
          tooltipLabel: t('usage_stats.credentials_quota_usage_current_full'),
          icon: <svg {...iconProps}><path d="M4.9 19.1a10 10 0 1 1 14.2 0Z" /><path d="M12 4v2M4 12h2M18 12h2M6.35 6.35l1.4 1.4M17.65 6.35l-1.4 1.4M12 14l3-5" /><circle cx="12" cy="14" r="1" /></svg>,
        },
        {
          value: 'estimated',
          ariaLabel: t('usage_stats.credentials_quota_usage_estimated_full'),
          tooltipLabel: t('usage_stats.credentials_quota_usage_estimated_full'),
          icon: <svg {...iconProps}><rect x="5" y="2" width="14" height="20" rx="2" /><path d="M8 6h8M8 11h1M12 11h1M16 11h.01M8 15h1M12 15h1M8 19h1M12 19h1M16 15v4" /></svg>,
        },
      ]}
    />
  )
}
