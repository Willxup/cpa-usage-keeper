import { useTranslation } from 'react-i18next'
import { PillSwitcher } from '@/components/ui/PillSwitcher'
import { IconShield, IconChartLine } from '@/components/ui/icons'
import type { CredentialListContentMode } from '../credentialListPreferences'
import styles from './CredentialList.module.scss'

export function CredentialListContentModeSwitch({ mode, onChange }: { mode: CredentialListContentMode; onChange: (mode: CredentialListContentMode) => void }) {
  const { t } = useTranslation()

  return (
    <div className={styles.credentialDisplayModeControl}>
      <PillSwitcher
        variant="icon"
        ariaLabel={t('usage_stats.credentials_display_mode_aria')}
        value={mode}
        onChange={onChange}
        options={[
          {
            value: 'quota',
            ariaLabel: t('usage_stats.credentials_display_mode_quota'),
            tooltipLabel: t('usage_stats.credentials_display_mode_quota'),
            icon: <IconShield size={16} />,
          },
          {
            value: 'health',
            ariaLabel: t('usage_stats.credentials_display_mode_health'),
            tooltipLabel: t('usage_stats.credentials_display_mode_health'),
            icon: <IconChartLine size={16} />,
          },
        ]}
      />
    </div>
  )
}
