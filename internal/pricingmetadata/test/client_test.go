package test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"

	"cpa-usage-keeper/internal/pricingmetadata"
)

type catalogTransport func(*http.Request) (*http.Response, error)

func (f catalogTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPriceSourcesDecodeEquivalentBasePrices(t *testing.T) {
	cases := []struct{ source, url, body string }{
		{"", "https://models.dev/api.json", `{"anthropic":{"name":"Anthropic","models":{"claude-sonnet":{"cost":{"input":3,"output":15,"cache_read":0.3,"cache_write":3.75}}}}}`},
		{"litellm", "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json", `{
			"claude-sonnet":{"litellm_provider":"anthropic","mode":"chat","input_cost_per_token":0.000003,"output_cost_per_token":0.000015,"cache_read_input_token_cost":0.0000003,"cache_creation_input_token_cost":0.00000375,"cache_creation_input_token_cost_above_1hr":0.000006,"input_cost_per_token_above_200k_tokens":0.000006},
			"image":{"mode":"image_generation","input_cost_per_token":1,"output_cost_per_token":2},
			"incomplete":{"mode":"chat","input_cost_per_token":1},
			"sample_spec":{"mode":"documentation"}
		}`},
	}
	for _, tc := range cases {
		t.Run(tc.source, func(t *testing.T) {
			client := pricingmetadata.NewClient(&http.Client{Transport: catalogTransport(func(r *http.Request) (*http.Response, error) {
				if r.URL.String() != tc.url {
					t.Errorf("unexpected URL: %s", r.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})})
			catalog, err := client.Fetch(context.Background(), tc.source)
			if err != nil {
				t.Fatal(err)
			}
			if len(catalog.Entries) != 1 {
				t.Fatalf("unexpected entries: %+v", catalog.Entries)
			}
			entry := catalog.Entries[0]
			if tc.source == "litellm" && (entry.Model.Cost.CacheWriteLong == nil || math.Abs(*entry.Model.Cost.CacheWriteLong-6) > 1e-10) {
				t.Fatalf("lost 1h quote: %+v", entry.Model.Cost)
			}
			if tc.source == "" && entry.Model.Cost.CacheWriteLong != nil {
				t.Fatalf("models.dev invented a long quote: %+v", entry.Model.Cost)
			}
			if entry.ProviderID != "anthropic" || entry.Model.ID != "claude-sonnet" {
				t.Fatalf("unexpected identity: %+v", entry)
			}
			for name, pair := range map[string][2]float64{
				"input": {*entry.Model.Cost.Input, 3}, "output": {*entry.Model.Cost.Output, 15},
				"read": {*entry.Model.Cost.CacheRead, 0.3}, "write": {*entry.Model.Cost.CacheWrite, 3.75},
			} {
				if math.Abs(pair[0]-pair[1]) > 1e-10 {
					t.Errorf("%s price: %v", name, pair)
				}
			}
		})
	}
}

func TestLiteLLMNormalizesProvidersAndPreservesMissingAndZeroPrices(t *testing.T) {
	client := pricingmetadata.NewClient(&http.Client{Transport: catalogTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{
			"gemini/free":{"litellm_provider":"gemini","mode":"chat","input_cost_per_token":0,"output_cost_per_token":0},
			"bedrock/model-v1:0":{"litellm_provider":"bedrock","mode":"chat","input_cost_per_token":0.000001,"output_cost_per_token":0.000002}
		}`))}, nil
	})})
	catalog, err := client.Fetch(context.Background(), "litellm")
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog.Entries) != 2 {
		t.Fatalf("unexpected entries: %+v", catalog.Entries)
	}
	if catalog.Entries[0].ProviderID != "amazon-bedrock" || catalog.Entries[0].Model.ID != "bedrock/model-v1:0" {
		t.Fatalf("lost provider/version: %+v", catalog.Entries[0])
	}
	free := catalog.Entries[1]
	if free.ProviderID != "google" || free.Model.Cost.Input == nil || *free.Model.Cost.Input != 0 || free.Model.Cost.CacheWrite != nil || free.Model.Cost.CacheWriteLong != nil {
		t.Fatalf("unexpected free/missing values: %+v", free)
	}
}

func TestLiteLLMDecodes12hQuotesAndClearsConflictingLongQuotes(t *testing.T) {
	client := pricingmetadata.NewClient(&http.Client{Transport: catalogTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{
			"gpt-6":{"litellm_provider":"openai","mode":"responses","input_cost_per_token":0.00001,"output_cost_per_token":0.00003,"cache_read_input_token_cost":0.000001,"cache_creation_input_token_cost":0.0000125,"cache_creation_input_token_cost_above_12hr":0.000025},
			"gpt-6-free-12h":{"litellm_provider":"openai","mode":"responses","input_cost_per_token":0.00001,"output_cost_per_token":0.00003,"cache_creation_input_token_cost":0.0000125,"cache_creation_input_token_cost_above_12hr":0},
			"equal-both":{"litellm_provider":"openai","mode":"chat","input_cost_per_token":0.00001,"output_cost_per_token":0.00003,"cache_creation_input_token_cost_above_1hr":0.00002,"cache_creation_input_token_cost_above_12hr":0.00002},
			"conflict-both":{"litellm_provider":"openai","mode":"chat","input_cost_per_token":0.00001,"output_cost_per_token":0.00003,"cache_creation_input_token_cost_above_1hr":0.00002,"cache_creation_input_token_cost_above_12hr":0.000025}
		}`))}, nil
	})})
	catalog, err := client.Fetch(context.Background(), "litellm")
	if err != nil {
		t.Fatal(err)
	}
	byID := make(map[string]pricingmetadata.Entry, len(catalog.Entries))
	for _, entry := range catalog.Entries {
		byID[entry.Model.ID] = entry
	}
	gpt6 := byID["gpt-6"]
	if gpt6.Model.Cost.CacheWrite == nil || math.Abs(*gpt6.Model.Cost.CacheWrite-12.5) > 1e-10 ||
		gpt6.Model.Cost.CacheWriteLong == nil || math.Abs(*gpt6.Model.Cost.CacheWriteLong-25) > 1e-10 {
		t.Fatalf("unexpected gpt-6 12h quote: %+v", gpt6.Model.Cost)
	}
	free12h := byID["gpt-6-free-12h"]
	if free12h.Model.Cost.CacheWriteLong == nil || *free12h.Model.Cost.CacheWriteLong != 0 {
		t.Fatalf("explicit zero 12h quote lost: %+v", free12h.Model.Cost)
	}
	equalBoth := byID["equal-both"]
	if equalBoth.Model.Cost.CacheWriteLong == nil || math.Abs(*equalBoth.Model.Cost.CacheWriteLong-20) > 1e-10 {
		t.Fatalf("equal 1hr/12hr quote lost: %+v", equalBoth.Model.Cost)
	}
	conflictBoth := byID["conflict-both"]
	if conflictBoth.Model.Cost.CacheWriteLong != nil {
		t.Fatalf("conflicting 1hr/12hr quotes must become nil: %+v", conflictBoth.Model.Cost)
	}
}

func TestLiteLLMProviderAliases(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"xiaomi_mimo", "xiaomi"}, {"meta_llama", "meta"}, {"azure_ai", "azure-ai"},
		{"bigmodel", "zhipuai"}, {"vertex_ai-openai_models", "google-vertex"},
		{"bedrock_mantle", "amazon-bedrock-mantle"}, {"vertex_ai-mistral_models", "google-vertex-mistral"},
		{"vercel_ai_gateway", "vercel"}, {"kyma", "kyma"},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			body := fmt.Sprintf(`{"model":{"litellm_provider":%q,"mode":"chat","input_cost_per_token":0,"output_cost_per_token":0}}`, tc.raw)
			client := pricingmetadata.NewClient(&http.Client{Transport: catalogTransport(func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})})
			catalog, err := client.Fetch(context.Background(), "litellm")
			if err != nil || len(catalog.Entries) != 1 || catalog.Entries[0].ProviderID != tc.want || catalog.Entries[0].ProviderName != tc.want {
				t.Fatalf("expected %s: %+v, %v", tc.want, catalog, err)
			}
		})
	}
}

func TestPriceSourceRejectsUnknownSourceBeforeFetching(t *testing.T) {
	client := pricingmetadata.NewClient(&http.Client{Transport: catalogTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("invalid source must not make a request")
		return nil, nil
	})})
	_, err := client.Fetch(context.Background(), "https://example.com/prices")
	if !errors.Is(err, pricingmetadata.ErrInvalidSource) {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestPriceSourcePreservesTimeoutCause(t *testing.T) {
	client := pricingmetadata.NewClient(&http.Client{Transport: catalogTransport(func(*http.Request) (*http.Response, error) { return nil, context.DeadlineExceeded })})
	_, err := client.Fetch(context.Background(), "litellm")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("lost timeout cause: %v", err)
	}
}
