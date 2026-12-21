package dto

var codexQuotaHistoryProviderSpec = QuotaHistoryProviderSpec{
	Provider:                "codex",
	SubscriptionPlanOptions: []string{"free", "go", "plus", "team", "pro-10x", "pro-20x", "pro-50x"},
	Windows: []QuotaWindowSpec{
		{WindowRole: "primary", QuotaKey: "rate_limit.primary_window", Order: 0},
		{WindowRole: "secondary", QuotaKey: "rate_limit.secondary_window", Order: 1},
	},
}
