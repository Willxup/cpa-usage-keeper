package test

import (
	"math"
	"strings"
	"testing"
)

func TestPricingSyncRecognizesOfficialModelFamilies(t *testing.T) {
	// 来源目录中的厂商品牌与模型系列名称不同，也必须选到原厂报价。
	for _, source := range []string{"models-dev", "litellm"} {
		for _, model := range []string{
			"devstral-small-2505", "codestral-2508", "magistral-small-2506", "ministral-3b-2512",
			"pixtral-12b-2409", "voxtral-small-2507", "open-mistral-7b", "open-mixtral-8x7b",
			"open-codestral-mamba", "labs-devstral-small-2512", "labs-leanstral-1-5", "command-r-plus",
		} {
			t.Run(source+"/"+model, func(t *testing.T) {
				provider, wantProvider := "mistral", "mistral"
				if strings.HasPrefix(model, "command") {
					provider, wantProvider = "cohere", "cohere"
					if source == "litellm" {
						provider = "cohere_chat"
					}
				}
				underscored := strings.ReplaceAll(model, "-", "_")
				catalog := reviewOfficialPriceCatalog(source, provider, model, "azure", underscored, "0.1", "0.3", "null")
				preview := previewReviewCatalog(t, source, catalog, model, "custom/"+underscored)
				if len(preview.Matches) != 2 {
					t.Fatalf("unexpected preview: %+v", preview)
				}
				for _, match := range preview.Matches {
					if match.Provider != wantProvider || math.Abs(match.BasePrices.Input-0.1) > 1e-10 || math.Abs(match.BasePrices.Output-0.3) > 1e-10 {
						t.Errorf("expected %s pricing: %+v", wantProvider, match)
					}
				}
			})
		}
	}
}

func TestPricingSyncPrefersFamilyOverExactCloudPrice(t *testing.T) {
	for _, tc := range []struct{ model, provider, liteLLM string }{
		{"MiMo-V2.6-Flash", "xiaomi", "xiaomi_mimo"},
		{"muse-spark-1.3", "meta", "meta"}, {"meta.llama2-70b-chat-v1", "meta", "meta_llama"},
		{"doubao-seed-2.0-pro", "volcengine", "volcengine"}, {"seed-2.0-pro", "byteplus", "byteplus"},
		{"qwq-plus", "alibaba-cn", "dashscope"},
		{"codex-mini", "openai", "openai"}, {"computer-use-preview", "openai", "openai"},
		{"gemma-4-31b-it", "google", "gemini"}, {"learnlm-1.5-pro-experimental", "google", "gemini"},
		{"c4ai-aya-expanse-32b", "cohere", "cohere_chat"},
	} {
		for _, source := range []string{"models-dev", "litellm"} {
			t.Run(source+"/"+tc.model, func(t *testing.T) {
				provider := tc.provider
				if source == "litellm" {
					provider = tc.liteLLM
				}
				requested := strings.ReplaceAll(tc.model, "-", "_")
				catalog := reviewOfficialPriceCatalog(source, provider, tc.model, "azure", requested, "2", "8", "null")
				preview := previewReviewCatalog(t, source, catalog, "custom/"+requested)
				if len(preview.Matches) != 1 || preview.Matches[0].Provider != tc.provider || math.Abs(preview.Matches[0].BasePrices.Input-2) > 1e-10 {
					t.Fatalf("expected %s pricing: %+v", tc.provider, preview)
				}
			})
		}
	}
}

func TestPricingSyncNewOfficialFamiliesStillAllowFallback(t *testing.T) {
	for _, source := range []string{"models-dev", "litellm"} {
		for _, input := range []string{"null", "-1", "0"} {
			t.Run(source+"/"+input, func(t *testing.T) {
				catalog := reviewOfficialPriceCatalog(source, "mistral", "devstral-small-2505", "openrouter", "devstral-small-2505", input, input, "null")
				preview := previewReviewCatalog(t, source, catalog, "custom/devstral-small-2505")
				want := "openrouter"
				if input == "0" {
					want = "mistral"
				}
				if len(preview.Matches) != 1 || preview.Matches[0].Provider != want {
					t.Fatalf("expected %s pricing: %+v", want, preview)
				}
			})
		}
	}
}
