package test

import (
	"testing"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
)

func TestNormalizeCodexSubscription(t *testing.T) {
	tests := []struct {
		name string
		plan string
		want string
	}{
		{name: "free", plan: "free", want: "free"},
		{name: "plus", plan: "Plus", want: "plus"},
		{name: "team", plan: "team", want: "team"},
		{name: "pro", plan: " PRO ", want: "pro-20x"},
		{name: "prolite", plan: "prolite", want: "pro-10x"},
		{name: "pro-dash-lite", plan: "pro-lite", want: "pro-10x"},
		{name: "pro-underscore-lite", plan: "pro_lite", want: "pro-10x"},
		{name: "legacy pro-5x", plan: "pro-5x", want: "pro-10x"},
		{name: "promax", plan: " ProMax ", want: "pro-50x"},
		{name: "pro-dash-max", plan: "PRO-MAX", want: "pro-50x"},
		{name: "pro-underscore-max", plan: " pro_max ", want: "pro-50x"},
		{name: "business is not personal Pro", plan: "self_serve_business_prolite", want: "self_serve_business_prolite"},
		{name: "pro-10x", plan: "PRO-10X", want: "pro-10x"},
		{name: "pro-50x", plan: "PRO-50X", want: "pro-50x"},
		{name: "business", plan: " Business ", want: "business"},
		{name: "go", plan: "GO", want: "go"},
		{name: "edu", plan: "Edu", want: "edu"},
		{name: "enterprise", plan: "enterprise", want: "enterprise"},
		{name: "unknown", plan: " ChatGPT-Pro-Monthly ", want: "ChatGPT-Pro-Monthly"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := quota.NormalizeSubscription(quota.ProviderOutput{
				Provider: " CoDeX ",
				Result: quota.CodexResult{Usage: &quota.CodexUsagePayload{
					PlanType: test.plan,
				}},
			})
			if got == nil || got.Provider != "codex" || got.Plan != test.want || got.TierID != "" || got.TierName != "" {
				t.Fatalf("NormalizeSubscription() = %#v, want provider=codex plan=%s", got, test.want)
			}
		})
	}
}

func TestNormalizeClaudeSubscription(t *testing.T) {
	tests := []struct {
		name    string
		profile *quota.ClaudeProfileResponse
		want    string
	}{
		{
			name: "max wins over every lower tier",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(true), HasClaudePro: new(true)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_team", SubscriptionStatus: "active"},
			},
			want: "max",
		},
		{
			name: "max 5x rate limit tier",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(true)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_max", RateLimitTier: "default_claude_max_5x"},
			},
			want: "max-5x",
		},
		{
			name: "max 20x rate limit tier",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(true)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_max", RateLimitTier: " DEFAULT_CLAUDE_MAX_20X "},
			},
			want: "max-20x",
		},
		{
			name: "max without rate limit tier keeps plain max",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(true)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_max"},
			},
			want: "max",
		},
		{
			name: "pro wins over team",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(false), HasClaudePro: new(true)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_team", SubscriptionStatus: "active"},
			},
			want: "pro",
		},
		{
			name: "active team wins over free",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(false), HasClaudePro: new(false)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: " CLAUDE_TEAM ", SubscriptionStatus: " ACTIVE "},
			},
			want: "team",
		},
		{
			name: "free requires both explicit false values",
			profile: &quota.ClaudeProfileResponse{
				Account: &quota.ClaudeProfileAccount{HasClaudeMax: new(false), HasClaudePro: new(false)},
			},
			want: "free",
		},
		{
			name: "explicit free organization remains free",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(false), HasClaudePro: new(false)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_free"},
			},
			want: "free",
		},
		{
			name: "enterprise organization is not free",
			profile: &quota.ClaudeProfileResponse{
				Account:      &quota.ClaudeProfileAccount{HasClaudeMax: new(false), HasClaudePro: new(false)},
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_enterprise"},
			},
		},
		{
			name: "team does not require account flags",
			profile: &quota.ClaudeProfileResponse{
				Organization: &quota.ClaudeProfileOrganization{OrganizationType: "claude_team", SubscriptionStatus: "active"},
			},
			want: "team",
		},
		{
			name: "one missing flag is not free",
			profile: &quota.ClaudeProfileResponse{
				Account: &quota.ClaudeProfileAccount{HasClaudePro: new(false)},
			},
		},
		{name: "missing profile"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := quota.NormalizeSubscription(quota.ProviderOutput{
				Provider: " Claude ",
				Result:   quota.ClaudeResult{Usage: &quota.ClaudeUsagePayload{}, Profile: test.profile},
			})
			if test.want == "" {
				if got != nil {
					t.Fatalf("NormalizeSubscription() = %#v, want nil", got)
				}
				return
			}
			if got == nil || got.Provider != "claude" || got.Plan != test.want || got.TierID != "" || got.TierName != "" {
				t.Fatalf("NormalizeSubscription() = %#v, want provider=claude plan=%s", got, test.want)
			}
		})
	}
}

func TestNormalizeAntigravitySubscription(t *testing.T) {
	tests := []struct {
		name         string
		subscription *quota.AntigravitySubscriptionPayload
		wantPlan     string
		wantTierID   string
		wantTierName string
	}{
		{
			name: "paid tier wins over current tier",
			subscription: &quota.AntigravitySubscriptionPayload{
				CurrentTier: &quota.GeminiCliUserTier{ID: "free-tier", Name: "Free"},
				PaidTier:    &quota.GeminiCliUserTier{ID: "g1-ultra-tier", Name: "Ultra"},
			},
			wantPlan: "ultra", wantTierID: "g1-ultra-tier", wantTierName: "Ultra",
		},
		{
			name: "paid tier without id falls back to current tier",
			subscription: &quota.AntigravitySubscriptionPayload{
				CurrentTier: &quota.GeminiCliUserTier{ID: "g1-pro-tier", Name: "Pro"},
				PaidTier:    &quota.GeminiCliUserTier{Name: "Paid preview"},
			},
			wantPlan: "pro", wantTierID: "g1-pro-tier", wantTierName: "Pro",
		},
		{name: "free", subscription: &quota.AntigravitySubscriptionPayload{CurrentTier: &quota.GeminiCliUserTier{ID: "free-tier", Name: "Free"}}, wantPlan: "free", wantTierID: "free-tier", wantTierName: "Free"},
		{name: "ultra lite", subscription: &quota.AntigravitySubscriptionPayload{CurrentTier: &quota.GeminiCliUserTier{ID: "g1-ultra-lite-tier", Name: "Ultra Lite"}}, wantPlan: "ultra-lite", wantTierID: "g1-ultra-lite-tier", wantTierName: "Ultra Lite"},
		{name: "tier id wins over display name", subscription: &quota.AntigravitySubscriptionPayload{PaidTier: &quota.GeminiCliUserTier{ID: " G1-PRO-TIER ", Name: "Ultra"}}, wantPlan: "pro", wantTierID: "G1-PRO-TIER", wantTierName: "Ultra"},
		{name: "unknown id", subscription: &quota.AntigravitySubscriptionPayload{CurrentTier: &quota.GeminiCliUserTier{ID: "future-tier", Name: "Future"}}, wantPlan: "unknown", wantTierID: "future-tier", wantTierName: "Future"},
		{name: "Ultra name does not infer unknown id", subscription: &quota.AntigravitySubscriptionPayload{CurrentTier: &quota.GeminiCliUserTier{ID: "future-tier", Name: "Google AI Ultra"}}, wantPlan: "unknown", wantTierID: "future-tier", wantTierName: "Google AI Ultra"},
		{name: "name only", subscription: &quota.AntigravitySubscriptionPayload{CurrentTier: &quota.GeminiCliUserTier{Name: "Preview"}}, wantPlan: "unknown", wantTierName: "Preview"},
		{name: "missing tiers", subscription: &quota.AntigravitySubscriptionPayload{}},
		{name: "missing subscription"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := quota.NormalizeSubscription(quota.ProviderOutput{
				Provider: " Antigravity ",
				Result:   quota.AntigravityResult{Subscription: test.subscription},
			})
			if test.wantPlan == "" {
				if got != nil {
					t.Fatalf("NormalizeSubscription() = %#v, want nil", got)
				}
				return
			}
			if got == nil || got.Provider != "antigravity" || got.Plan != test.wantPlan || got.TierID != test.wantTierID || got.TierName != test.wantTierName {
				t.Fatalf("NormalizeSubscription() = %#v, want plan=%q tierId=%q tierName=%q", got, test.wantPlan, test.wantTierID, test.wantTierName)
			}
		})
	}
}

func TestNormalizeSubscriptionRejectsMissingOrUnregisteredValues(t *testing.T) {
	for _, output := range []quota.ProviderOutput{
		{},
		{Provider: "codex", Result: quota.CodexResult{}},
		{Provider: "codex", Result: quota.CodexResult{Usage: &quota.CodexUsagePayload{PlanType: "   "}}},
		{Provider: "claude", Result: quota.ClaudeResult{}},
		{Provider: "gemini-cli", Result: quota.GeminiCLIResult{}},
		{Provider: "xai", Result: quota.XAIResult{}},
	} {
		if got := quota.NormalizeSubscription(output); got != nil {
			t.Fatalf("NormalizeSubscription(%#v) = %#v, want nil", output, got)
		}
	}
}

func TestResolveIdentitySubscriptionOnlyPublishesCodexMetadata(t *testing.T) {
	pro := " pro "
	got := quota.ResolveIdentitySubscription(entities.UsageIdentity{
		AuthType: entities.UsageIdentityAuthTypeCredential,
		Type:     "codex",
		Provider: "Codex",
		PlanType: &pro,
	})
	if got == nil || got.Provider != "codex" || got.Plan != "pro-20x" {
		t.Fatalf("ResolveIdentitySubscription() = %#v, want codex pro-20x", got)
	}

	for _, identity := range []entities.UsageIdentity{
		{AuthType: entities.UsageIdentityAuthTypeCredential, Type: "claude", Provider: "Claude", PlanType: &pro},
		{AuthType: entities.UsageIdentityAuthTypeAIProvider, Type: "codex", Provider: "Codex", PlanType: &pro},
		{AuthType: entities.UsageIdentityAuthTypeCredential, Type: "codex", Provider: "Codex"},
	} {
		if got := quota.ResolveIdentitySubscription(identity); got != nil {
			t.Fatalf("ResolveIdentitySubscription(%#v) = %#v, want nil", identity, got)
		}
	}
}

func TestResolveIdentitySubscriptionPreservesPersistedPlanCasing(t *testing.T) {
	metaGot := quota.ResolveIdentitySubscription(entities.UsageIdentity{
		AuthType:         entities.UsageIdentityAuthTypeCredential,
		Type:             "meta",
		Provider:         "Meta",
		SubscriptionPlan: new(" High Usage "),
	})
	if metaGot == nil || metaGot.Provider != "meta" || metaGot.Plan != "High Usage" {
		t.Fatalf("ResolveIdentitySubscription(meta) = %#v, want meta High Usage", metaGot)
	}

	agGot := quota.ResolveIdentitySubscription(entities.UsageIdentity{
		AuthType:             entities.UsageIdentityAuthTypeCredential,
		Type:                 "antigravity",
		Provider:             "Antigravity",
		SubscriptionPlan:     new("ultra"),
		SubscriptionTierID:   new(" g1-ultra-tier "),
		SubscriptionTierName: new(" Google AI Ultra "),
	})
	if agGot == nil || agGot.Provider != "antigravity" || agGot.Plan != "ultra" ||
		agGot.TierID != "g1-ultra-tier" || agGot.TierName != "Google AI Ultra" {
		t.Fatalf("ResolveIdentitySubscription(antigravity) = %#v, want antigravity ultra with tier metadata", agGot)
	}
}

func TestNormalizeSubscriptionSupportsPointerResults(t *testing.T) {
	for _, tc := range []struct {
		provider, plan string
		result         any
	}{
		{"codex", "plus", &quota.CodexResult{Usage: &quota.CodexUsagePayload{PlanType: "plus"}}},
		{"claude", "max", &quota.ClaudeResult{Profile: &quota.ClaudeProfileResponse{Account: &quota.ClaudeProfileAccount{HasClaudeMax: new(true)}}}},
		{"antigravity", "ultra", &quota.AntigravityResult{Subscription: &quota.AntigravitySubscriptionPayload{CurrentTier: &quota.GeminiCliUserTier{ID: "g1-ultra-tier", Name: "Ultra"}}}},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			got := quota.NormalizeSubscription(quota.ProviderOutput{Provider: tc.provider, Result: tc.result})
			if got == nil || got.Provider != tc.provider || got.Plan != tc.plan {
				t.Fatalf("unexpected pointer result subscription: %#v", got)
			}
		})
	}
}
