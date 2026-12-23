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

// BuildQuotaHistoryObservations 按凭证渠道提取额度历史。主动刷新传入同次响应的套餐，Header 传 nil。
func BuildQuotaHistoryObservations(provider, authIndex string, output ProviderOutput, observedAt time.Time, subscription *SubscriptionInfo) []repositorydto.CodexMainQuotaObservation {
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
