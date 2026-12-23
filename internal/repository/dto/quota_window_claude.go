package dto

var claudeQuotaHistoryProviderSpec = QuotaHistoryProviderSpec{
	Provider:                "claude",
	SubscriptionPlanOptions: []string{"free", "pro", "team", "max-5x", "max-20x"},
	Windows: []QuotaWindowSpec{
		{WindowRole: "primary", QuotaKey: "five_hour", Order: 0},
		{WindowRole: "secondary", QuotaKey: "seven_day", Order: 1},
	},
}
