package dto

import "time"

type SubscriptionInfo struct {
	Provider string `json:"provider"`
	Plan     string `json:"plan"`
	TierID   string `json:"tierId,omitempty"`
	TierName string `json:"tierName,omitempty"`
}

type SubscriptionQuotaAnalysis struct {
	GeneratedAt time.Time                  `json:"generated_at"`
	Timezone    string                     `json:"timezone"`
	Items       []SubscriptionQuotaAccount `json:"items"`
}

type SubscriptionQuotaAccount struct {
	IdentityID   int64                   `json:"identity_id,string"`
	DisplayName  string                  `json:"display_name"`
	Provider     string                  `json:"provider"`
	Subscription SubscriptionInfo        `json:"subscription"`
	Pools        []SubscriptionQuotaPool `json:"pools"`
}

type SubscriptionQuotaPool struct {
	GroupKey           string                   `json:"group_key"`
	GroupLabel         string                   `json:"group_label"`
	SettledTokens      int64                    `json:"settled_tokens"`
	SettledCostUSD     float64                  `json:"settled_cost_usd"`
	AvgUsedPercent     *float64                 `json:"avg_used_percent"`
	CurrentUsedPercent *int                     `json:"current_used_percent"`
	Cycles             []SubscriptionQuotaCycle `json:"cycles"`
	SubscriptionQuotaMetrics
}

type SubscriptionQuotaCycle struct {
	ID                 int64     `json:"id"`
	Status             string    `json:"status"`
	EffectiveStartedAt time.Time `json:"effective_started_at"`
	EffectiveEndedAt   time.Time `json:"effective_ended_at"`
	ResetAt            time.Time `json:"reset_at"`
	UsedPercent        *int      `json:"used_percent"`
	SubscriptionQuotaMetrics
}

type SubscriptionQuotaMetrics struct {
	UsageReady      bool     `json:"usage_ready"`
	CostStale       bool     `json:"cost_stale"`
	CostIncomplete  bool     `json:"cost_incomplete"`
	SettledPoints   int      `json:"settled_points"`
	TokensPerPoint  *float64 `json:"tokens_per_point"`
	CostPerPointUSD *float64 `json:"cost_per_point_usd"`
}
