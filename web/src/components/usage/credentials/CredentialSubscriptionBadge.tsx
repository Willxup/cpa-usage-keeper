import { SubscriptionBadge, type SubscriptionBadgeModel } from '../shared/SubscriptionBadge'

export function CredentialSubscriptionBadge({ model }: { model: SubscriptionBadgeModel }) {
  return <SubscriptionBadge model={model} />
}
