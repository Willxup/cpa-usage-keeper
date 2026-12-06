import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { FilterPillBar } from '@/components/ui/FilterPillBar'
import { IconFilterAll } from '@/components/ui/icons'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import type { UsageIdentityTypeCount } from '@/lib/types'
import { buildCredentialProviderFilterOptions, type CredentialProviderFilterKey, type CredentialProviderFilterScope } from './credentialProviderFilters'
import { credentialBrandOverride } from './credentialBrand'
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
      visibleOptions.map((option) => {
        const brand = scope === 'credentials' ? credentialBrandOverride(option.knownKey ?? option.key) : undefined
        return {
          key: option.key,
          label: t(brand?.filterLabelKey ?? option.labelKey),
          count: option.count,
          icon: option.key === 'all'
            ? <IconFilterAll size={30} />
            : <ProviderBrandIcon providerType={brand?.iconType ?? option.knownKey ?? option.key} size="100%" />,
        }
      }),
    [scope, t, visibleOptions],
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
