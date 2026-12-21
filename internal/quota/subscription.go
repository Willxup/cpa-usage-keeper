package quota

import (
	"strings"

	"cpa-usage-keeper/internal/entities"
)

type subscriptionResolver func(result any) *SubscriptionInfo

var subscriptionResolvers = map[string]subscriptionResolver{
	"antigravity": resolveAntigravitySubscription,
	"claude":      resolveClaudeSubscription,
	"codex":       resolveCodexSubscription,
	"meta":        resolveMetaSubscription,
	"zcode":       pluginSubscription("zcode"),
	"workbuddy":   pluginSubscription("workbuddy"),
	"doubaowork":  pluginSubscription("doubaowork"),
	"qoder":       pluginSubscription("qoder"),
	"trae":        pluginSubscription("trae"),
}

// NormalizeSubscription 将 provider 已取得的原始结果转换为响应级订阅，不执行任何外部请求。
func NormalizeSubscription(output ProviderOutput) *SubscriptionInfo {
	provider := normalizeIdentityType(output.Provider)
	resolver, ok := subscriptionResolvers[provider]
	if !ok {
		return nil
	}
	subscription := resolver(output.Result)
	if subscription == nil {
		return nil
	}
	subscription.Provider = normalizeIdentityType(subscription.Provider)
	subscription.Plan = strings.TrimSpace(subscription.Plan)
	subscription.TierID = strings.TrimSpace(subscription.TierID)
	subscription.TierName = strings.TrimSpace(subscription.TierName)
	if subscription.Provider == "" || subscription.Provider != provider || subscription.Plan == "" {
		return nil
	}
	return subscription
}

// ResolveIdentitySubscription 优先读取已持久化的套餐，兼容 Codex 旧 metadata。
func ResolveIdentitySubscription(identity entities.UsageIdentity) *SubscriptionInfo {
	if identity.AuthType != entities.UsageIdentityAuthTypeCredential {
		return nil
	}
	provider := firstNonEmpty(normalizeIdentityType(identity.Type), normalizeIdentityType(identity.Provider))
	if plan := subscriptionField(identity.SubscriptionPlan); plan != "" {
		// 套餐规范化统一收敛在 NormalizeSubscription 写入口；读库层原样透传已存值（仅对 Codex 保持别名归一化）。
		subscription := &SubscriptionInfo{Provider: provider, Plan: plan}
		if provider == "codex" {
			subscription = newCodexSubscription(plan)
		}
		subscription.TierID = subscriptionField(identity.SubscriptionTierID)
		subscription.TierName = subscriptionField(identity.SubscriptionTierName)
		return subscription
	}
	if provider != "codex" && normalizeIdentityType(identity.Provider) != "codex" {
		return nil
	}
	if identity.PlanType == nil {
		return nil
	}
	return newCodexSubscription(*identity.PlanType)
}

func subscriptionField(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}
