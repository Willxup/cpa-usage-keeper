import { Badge } from '@/components/ui/Badge'
import type { CacheWriteDurationLabel } from './cacheWriteTier'
import styles from './PricingSettings.module.scss'

interface PricingFieldHeadingProps {
  label: string
  duration?: CacheWriteDurationLabel
}

// 时长与标题共同命名输入框，视觉上保持在同一行而不覆盖标题。
export function PricingFieldHeading({ label, duration }: PricingFieldHeadingProps) {
  if (!duration) return <span>{label}</span>
  return <span className={styles.priceFieldHeading}>
    <span>{label}</span>{' '}<Badge className={styles.priceDurationBadge}>{duration}</Badge>
  </span>
}
