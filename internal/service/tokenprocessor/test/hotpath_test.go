package tokenprocessor_test

import (
	"strings"
	"testing"

	"cpa-usage-keeper/internal/service/tokenprocessor"
)

func TestCanonicalAndCaseInsensitiveExecutorResolution(t *testing.T) {
	canonicalExecutors := []struct {
		executor string
		handler  tokenprocessor.HandlerID
	}{
		{"ClaudeExecutor", tokenprocessor.HandlerClaude},
		{"GeminiExecutor", tokenprocessor.HandlerGemini},
		{"GeminiVertexExecutor", tokenprocessor.HandlerGemini},
		{"GeminiCLIExecutor", tokenprocessor.HandlerGemini},
		{"AIStudioExecutor", tokenprocessor.HandlerGemini},
		{"AntigravityExecutor", tokenprocessor.HandlerGemini},
		{"CodexExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"CodexWebsocketsExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"CodexAutoExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"XAIExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"XAIWebsocketsExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"XAIAutoExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"KimiExecutor", tokenprocessor.HandlerStrictPassThrough},
		{"OpenAICompatExecutor", tokenprocessor.HandlerOpenAICompatibility},
		{"MetaExecutor", tokenprocessor.HandlerResponsesInclusive},
		{"DevinExecutor", tokenprocessor.HandlerStrictPassThrough},
	}

	for _, tc := range canonicalExecutors {
		canonical := mustResolveExecutor(t, tc.executor)
		if canonical.HandlerID() != tc.handler || canonical.UnknownExecutor() {
			t.Fatalf("canonical %q => handler=%q unknown=%v, want %q", tc.executor, canonical.HandlerID(), canonical.UnknownExecutor(), tc.handler)
		}
		upper := mustResolveExecutor(t, strings.ToUpper(tc.executor))
		if upper.HandlerID() != tc.handler || upper.UnknownExecutor() {
			t.Fatalf("case-insensitive %q => handler=%q unknown=%v, want %q", strings.ToUpper(tc.executor), upper.HandlerID(), upper.UnknownExecutor(), tc.handler)
		}
	}
}

func TestTokenProcessorCleanHotPathZeroAllocs(t *testing.T) {
	cases := []struct {
		name     string
		executor string
		values   tokenprocessor.TokenValues
	}{
		{
			name:     "claude-no-cache",
			executor: "ClaudeExecutor",
			values:   tokenprocessor.TokenValues{InputTokens: 1000, OutputTokens: 200, TotalTokens: 1200},
		},
		{
			name:     "codex",
			executor: "CodexExecutor",
			values:   tokenprocessor.TokenValues{InputTokens: 800, OutputTokens: 200, ReasoningTokens: 100, CachedTokens: 200, CacheReadTokens: 200, TotalTokens: 1000},
		},
		{
			name:     "gemini",
			executor: "GeminiExecutor",
			values:   tokenprocessor.TokenValues{InputTokens: 900, OutputTokens: 300, CachedTokens: 200, CacheReadTokens: 200, TotalTokens: 1200},
		},
		{
			name:     "openai-compat",
			executor: "OpenAICompatExecutor",
			values:   tokenprocessor.TokenValues{InputTokens: 500, OutputTokens: 150, CachedTokens: 100, CacheReadTokens: 100, TotalTokens: 650},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			allocs := testing.AllocsPerRun(50, func() {
				res, err := tokenprocessor.ResolveExecutor(tc.executor)
				if err != nil {
					t.Fatal(err)
				}
				out := tokenprocessor.Process(tc.values, res)
				if out.Outcome != tokenprocessor.TokenOutcomeValid {
					t.Fatalf("expected valid outcome, got %+v", out)
				}
			})
			if allocs != 0 {
				t.Fatalf("%s clean hot path allocated %.1f times/op, want 0", tc.name, allocs)
			}
		})
	}
}
