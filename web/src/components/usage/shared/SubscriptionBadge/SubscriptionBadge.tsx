import { useTranslation } from 'react-i18next'
import styles from './SubscriptionBadge.module.scss'
import type { SubscriptionBadgeKind, SubscriptionBadgeModel } from './subscriptionPresentation'

type BadgePresentation = {
  className: string
  hasPremiumMotion: boolean
}

const BADGE_PRESENTATIONS: Record<SubscriptionBadgeKind, BadgePresentation> = {
  neutral: { className: '', hasPremiumMotion: false },
  'codex-free': { className: styles.credentialPlanBadgeFree, hasPremiumMotion: false },
  'codex-plus': { className: styles.credentialPlanBadgePlus, hasPremiumMotion: true },
  'codex-team': { className: styles.credentialPlanBadgeTeam, hasPremiumMotion: true },
  'codex-pro10x': { className: styles.credentialPlanBadgePro5x, hasPremiumMotion: true },
  'codex-pro50x': { className: styles.credentialPlanBadgeEnterprise, hasPremiumMotion: true },
  'codex-business': { className: styles.credentialPlanBadgeTeam, hasPremiumMotion: true },
  'codex-go': { className: styles.credentialPlanBadgePlus, hasPremiumMotion: true },
  'codex-edu': { className: styles.credentialPlanBadgePlus, hasPremiumMotion: true },
  'codex-pro20x': { className: styles.credentialPlanBadgeEnterprise, hasPremiumMotion: true },
  'codex-enterprise': { className: styles.credentialPlanBadgeTeam, hasPremiumMotion: true },
  'claude-free': { className: styles.credentialPlanBadgeFree, hasPremiumMotion: false },
  'claude-pro': { className: styles.credentialPlanBadgePlus, hasPremiumMotion: true },
  'claude-max': { className: styles.credentialPlanBadgePro20x, hasPremiumMotion: true },
  'claude-max5x': { className: styles.credentialPlanBadgePro5x, hasPremiumMotion: true },
  'claude-max20x': { className: styles.credentialPlanBadgeEnterprise, hasPremiumMotion: true },
  'claude-team': { className: styles.credentialPlanBadgeTeam, hasPremiumMotion: true },
  'antigravity-free': { className: styles.credentialPlanBadgeFree, hasPremiumMotion: false },
  'antigravity-pro': { className: styles.credentialPlanBadgePlus, hasPremiumMotion: true },
  'antigravity-ultra-lite': { className: styles.credentialPlanBadgePro5x, hasPremiumMotion: true },
  'antigravity-ultra': { className: styles.credentialPlanBadgeEnterprise, hasPremiumMotion: true },
}

export interface SubscriptionBadgeProps {
  model: SubscriptionBadgeModel
  className?: string
}

export function SubscriptionBadge({ model, className }: SubscriptionBadgeProps) {
  const { t } = useTranslation()
  const presentation = BADGE_PRESENTATIONS[model.kind]
  const label = model.labelKey ? t(model.labelKey, { plan: model.fallbackLabel }) : model.fallbackLabel
  if (!label) {
    return null
  }

  return (
    <span className={[styles.credentialPlanBadge, presentation.className, className ?? ''].filter(Boolean).join(' ')}>
      {/* 所有高级套餐复用同一组 transform 动画层，provider 只选择既有 presentation。 */}
      {presentation.hasPremiumMotion && <span className={styles.credentialPlanBadgeFlow} aria-hidden="true" />}
      {presentation.hasPremiumMotion && <span className={styles.credentialPlanBadgeCorona} aria-hidden="true" />}
      <span className={styles.credentialPlanBadgeLabel}>{label}</span>
    </span>
  )
}
