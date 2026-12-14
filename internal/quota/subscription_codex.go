package quota

import "cpa-usage-keeper/internal/helper"

func resolveCodexSubscription(result any) *SubscriptionInfo {
	switch value := result.(type) {
	case CodexResult:
		return codexUsageSubscription(value.Usage)
	case *CodexResult:
		if value == nil {
			return nil
		}
		return codexUsageSubscription(value.Usage)
	default:
		return nil
	}
}

func codexUsageSubscription(usage *CodexUsagePayload) *SubscriptionInfo {
	if usage == nil {
		return nil
	}
	return newCodexSubscription(usage.PlanType)
}

func newCodexSubscription(rawPlan string) *SubscriptionInfo {
	plan := helper.NormalizeCodexSubscriptionPlan(rawPlan)
	if plan == "" {
		return nil
	}
	return &SubscriptionInfo{Provider: "codex", Plan: plan}
}
