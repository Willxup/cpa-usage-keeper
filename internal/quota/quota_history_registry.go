package quota

import (
	"strings"
	"time"

	repositorydto "cpa-usage-keeper/internal/repository/dto"
)

// QuotaHistoryExtractor 从单渠道原始 ProviderOutput 提取可持久化限额历史观测。
type QuotaHistoryExtractor func(authIndex string, output ProviderOutput, observedAt time.Time) []repositorydto.CodexMainQuotaObservation

var quotaHistoryExtractors = map[string]QuotaHistoryExtractor{
	"codex":       extractCodexQuotaHistoryObservations,
	"claude":      extractClaudeQuotaHistoryObservations,
	"antigravity": extractAntigravityQuotaHistoryObservations,
	"xai":         extractXAIQuotaHistoryObservations,
	"zcode":       extractZCodeQuotaHistoryObservations,
}

// BuildQuotaHistoryObservations 按权威 provider 身份分发到对应渠道提取器，并过滤任何不匹配的观测。
func BuildQuotaHistoryObservations(provider string, authIndex string, output ProviderOutput, observedAt time.Time) []repositorydto.CodexMainQuotaObservation {
	return buildQuotaHistoryObservations(provider, authIndex, output, observedAt, NormalizeSubscription(output))
}

func buildQuotaHistoryObservations(provider string, authIndex string, output ProviderOutput, observedAt time.Time, subscription *SubscriptionInfo) []repositorydto.CodexMainQuotaObservation {
	provider = normalizeIdentityType(provider)
	authIndex = strings.TrimSpace(authIndex)
	if provider == "" || authIndex == "" || observedAt.IsZero() {
		return nil
	}
	extractor := quotaHistoryExtractors[provider]
	if _, ok := repositorydto.LookupQuotaHistoryProvider(provider); !ok || extractor == nil {
		return nil
	}
	observations := extractor(authIndex, output, observedAt)
	if len(observations) == 0 {
		return nil
	}
	// 主动刷新复用同次响应的套餐。Header 只在异步身份校验时读取本地套餐。
	var plan string
	if subscription != nil && subscription.Provider == provider {
		switch provider {
		case "codex", "claude", "antigravity":
			plan = subscription.Plan
		}
	}
	filtered := observations[:0]
	for _, observation := range observations {
		if normalizeIdentityType(observation.Provider) != provider {
			continue
		}
		observation.SubscriptionPlan = plan
		filtered = append(filtered, observation)
	}
	if len(filtered) == 0 {
		return nil
	}
	return filtered
}
