import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { FilterPillBar } from '@/components/ui/FilterPillBar'
import { IconFilterAll } from '@/components/ui/icons'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import type { UsageIdentityTypeCount } from '@/lib/types'
import { brandLabel } from '@/lib/brands'
import { buildCredentialProviderFilterOptions, type CredentialProviderFilterKey, type CredentialProviderFilterScope } from './credentialProviderFilters'
import styles from './CredentialSections.module.scss'

interface CredentialProviderFilterBarProps {
  scope: CredentialProviderFilterScope
  typeCounts: UsageIdentityTypeCount[]
  value: CredentialProviderFilterKey
  onChange: (value: CredentialProviderFilterKey) => void
}

export function CredentialProviderFilterBar({ scope, typeCounts, value, onChange }: CredentialProviderFilterBarProps) {
  const { t } = useTranslation()
  const visibleOptions = useMemo(() => buildCredentialProviderFilterOptions(scope, typeCounts, value), [scope, typeCounts, value])

  const filterOptions = useMemo(
    () =>
      visibleOptions.map((option) => ({
        key: option.key,
        label: option.brand ? brandLabel(option.brand, t) : t('usage_stats.credentials_filter_all'),
        count: option.count,
        icon: option.brand ? <ProviderBrandIcon brand={option.brand} size="100%" /> : <IconFilterAll size={30} />,
      })),
    [t, visibleOptions],
  )

  return (
    <FilterPillBar
      className={styles.credentialFilterBarEnter}
      ariaLabel={t('usage_stats.credentials_filter_aria_label')}
      options={filterOptions}
      value={value}
      onChange={onChange}
    />
  )
}
