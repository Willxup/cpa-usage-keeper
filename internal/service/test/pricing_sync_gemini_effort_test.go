package test

import (
	"encoding/json"
	"maps"
	"math"
	"slices"
	"testing"

	"cpa-usage-keeper/internal/pricing"
	servicedto "cpa-usage-keeper/internal/service/dto"
)

type effortQuote struct {
	provider, id string
	input        float64
}

func effortCatalog(t *testing.T, source string, quotes []effortQuote) string {
	t.Helper()
	catalog := map[string]any{}
	modelsByProvider := map[string]map[string]any{}
	for _, q := range quotes {
		if source == "models-dev" {
			if modelsByProvider[q.provider] == nil {
				modelsByProvider[q.provider] = map[string]any{}
				catalog[q.provider] = map[string]any{"models": modelsByProvider[q.provider]}
			}
			modelsByProvider[q.provider][q.id] = map[string]any{"cost": map[string]float64{"input": q.input, "output": 8}}
		} else {
			provider := q.provider
			switch provider {
			case "google":
				provider = "gemini"
			case "google-vertex":
				provider = "vertex_ai"
			}
			catalog[q.id] = map[string]any{"litellm_provider": provider, "mode": "chat", "input_cost_per_token": q.input / 1e6, "output_cost_per_token": 8e-6}
		}
	}
	body, err := json.Marshal(catalog)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func TestPricingSyncGeminiEffortMatchesBaseAndRegion(t *testing.T) {
	const preview = "gemini-3.1-pro-preview"
	const regional = "vertex_ai/eu/" + preview
	var quotes []effortQuote
	want := map[string]effortQuote{}
	for _, tc := range []struct {
		id     string
		models []string
	}{
		{"gemini-3.5-flash", []string{"gemini-3.5-flash-minimal"}},
		{preview, []string{preview + "-low", "custom/" + preview + "-high"}},
		{regional, []string{regional + "-high", "custom/" + regional + "-high", "Ⱥ/" + regional + "-high", "İstanbul/" + regional + "-high"}},
		{"gemini-4-carbon", []string{"gemini-4-carbon-medium", "gemini-4-carbon-high", "GEMINI-4-CARBON-HIGH", "gemini_4_carbon_high", "cliproxyapi/gemini-4-carbon-high", "İstanbul/gemini-4-carbon-high"}},
		{"gemini-4-neon", []string{"gemini-4-neon-xhigh", "custom:gemini-4-neon-xhigh", "Ⱥ/gemini-4-neon-xhigh"}},
		{"gemini-2.5-pro", []string{"gemini-2.5-pro-max"}},
		{"gemini2-pro", []string{"gemini2-pro-low"}}, {"gemini.pro", []string{"gemini.pro_max"}},
	} {
		q := effortQuote{"google-vertex", tc.id, float64(len(quotes) + 1)}
		quotes = append(quotes, q)
		for _, model := range tc.models {
			want[model] = q
		}
	}
	for _, source := range []string{"models-dev", "litellm"} {
		t.Run(source, func(t *testing.T) {
			got := previewReviewCatalog(t, source, effortCatalog(t, source, quotes), slices.Sorted(maps.Keys(want))...)
			if len(got.Matches) != len(want) {
				t.Fatalf("unmatched: %v", got.UnmatchedModels)
			}
			for _, match := range got.Matches {
				q := want[match.Model]
				if match.MatchedModel != q.id || match.Provider != q.provider || math.Abs(match.BasePrices.Input-q.input) > 1e-10 {
					t.Errorf("%s: got %+v, want %+v", match.Model, match, q)
				}
			}
		})
	}
}

func TestPricingSyncGeminiEffortIsolation(t *testing.T) {
	// 每个请求都提供一个可能误选的目录项（含反向命中），而不是用空目录验证未匹配。
	cases := map[string]string{
		"mistral-medium": "mistral", "magistral-medium": "magistral", "qwen3-max": "qwen3",
		"gpt-5.1-codex-max": "gpt-5.1-codex", "gpt-5.4-high": "gpt-5.4", "o3-mini-high": "o3-mini", "claude-opus-5-5-high": "claude-opus-5-5",
		"ft:gemini-2.5-pro-high": "gemini-2.5-pro", "custom/ft:gemini-2.5-pro:org:exp-high": "exp-high",
		"custom/ ft:gemini-2.5-pro-high": "gemini-2.5-pro", "custom:\u3000FT:gemini-2.5-pro-high": "gemini-2.5-pro",
		"gemini-high": "gemini", "gemini-.-high": "gemini", "gemini-flow": "gemini-f", "geminic-pro-high": "geminic-pro",
		"gemini-2.5-pro-high-high": "gemini-2.5-pro", "gemini-3.8-live-extended-thinking": "gemini-3.8-live-extended",
		"gemini-2.5-pro-preview-tts": "gemini-2.5-pro-preview", "gemini-4-carbon": "gemini-4-carbon-high",
	}
	var quotes []effortQuote
	for _, base := range cases {
		quotes = append(quotes, effortQuote{"google", base, 2})
	}
	names := slices.Sorted(maps.Keys(cases))
	for _, source := range []string{"models-dev", "litellm"} {
		t.Run(source, func(t *testing.T) {
			got := previewReviewCatalog(t, source, effortCatalog(t, source, quotes), names...)
			if len(got.Matches) != 0 || !slices.Equal(got.UnmatchedModels, names) {
				t.Fatalf("unexpected matches: %+v; unmatched: %v", got.Matches, got.UnmatchedModels)
			}
		})
	}
}

func TestPricingSyncGeminiEffortPriority(t *testing.T) {
	const base = "gemini-4-carbon"
	const high = base + "-high"
	quotes := []effortQuote{
		{"google-vertex", "vertex_ai/" + high, 4}, {"google", base, 3},
		{"openrouter", "openrouter/" + high, 2}, {"openrouter", "openrouter/" + base, 1},
	}
	for _, source := range []string{"models-dev", "litellm"} {
		for i, q := range quotes {
			t.Run(source+"/"+q.id, func(t *testing.T) {
				got := previewReviewCatalog(t, source, effortCatalog(t, source, quotes[i:]), high)
				if len(got.Matches) != 1 || got.Matches[0].Provider != q.provider || got.Matches[0].MatchedModel != q.id || math.Abs(got.Matches[0].BasePrices.Input-q.input) > 1e-10 {
					t.Fatalf("got %+v, want %+v", got, q)
				}
			})
		}
	}
}

func TestPricingSyncGeminiEffortApplyKeepsIndependentModels(t *testing.T) {
	const base = "gemini-4-carbon"
	names := []string{base, base + "-high", base + "-low"}
	for _, source := range []string{"models-dev", "litellm"} {
		t.Run(source, func(t *testing.T) {
			provider, _ := newCatalogPricingService(t, openUsageServiceTestDatabase(t))
			saved := completeServiceConfig(base+"-high", 7)
			saved.ModelMultiplier = 3
			threshold := int64(100)
			saved.Branches = []pricing.PriceBranch{{
				ID: "large", Name: "Large", Context: pricing.ContextCondition{Type: pricing.ContextGT, Threshold: &threshold},
				Period: pricing.PeriodCondition{Type: pricing.PeriodAll}, Prices: pricing.BasePrices{Input: 9},
			}}
			if _, err := provider.SavePricingModel(t.Context(), saved); err != nil {
				t.Fatal(err)
			}
			got := previewReviewCatalog(t, source, effortCatalog(t, source, []effortQuote{{"google", base, 2}}), names...)
			apply := servicedto.PricingSyncApplyRequest{Source: source}
			for _, m := range got.Matches {
				apply.Items = append(apply.Items, servicedto.PricingSyncApplyItem{Model: m.Model, PricingStyle: m.PricingStyle, BasePrices: m.BasePrices})
			}
			if _, err := provider.ApplyPricingSync(t.Context(), apply); err != nil {
				t.Fatal(err)
			}
			listed, err := provider.ListPricingModels(t.Context())
			if err != nil || len(listed.Models) != len(names) {
				t.Fatalf("stored models: %+v, err=%v", listed, err)
			}
			for i, m := range listed.Models {
				if m.Model != names[i] || math.Abs(m.BasePrices.Input-2) > 1e-10 {
					t.Errorf("want base price under %s: %+v", names[i], m)
				}
				if m.Model == saved.Model {
					if m.ModelMultiplier != 3 || len(m.Branches) != 1 || m.Branches[0].ID != "large" || math.Abs(m.Branches[0].Prices.Input-9) > 1e-10 {
						t.Errorf("lost existing configuration: %+v", m)
					}
				} else if m.ModelMultiplier != 1 || len(m.Branches) != 0 {
					t.Errorf("inherited another model's configuration: %+v", m)
				}
			}
		})
	}
}
