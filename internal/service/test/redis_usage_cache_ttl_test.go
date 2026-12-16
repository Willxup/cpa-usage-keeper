package test

import (
	"fmt"
	"testing"
	"time"

	"cpa-usage-keeper/internal/service"
)

func TestDecodeRedisUsageCacheTTLTokens(t *testing.T) {
	zero, three, five, negative := int64(0), int64(3), int64(5), int64(-1)
	cases := []struct {
		name, fields string
		short, long  *int64
	}{
		{"absent", ``, nil, nil},
		{"null", `,"cache_creation_5m_tokens":null,"cache_creation_1h_tokens":null`, nil, nil},
		{"explicit zero and value", `,"cache_creation_5m_tokens":0,"cache_creation_1h_tokens":5`, &zero, &five},
		{"openai 30m and 12h", `,"cache_creation_30m_tokens":3,"cache_creation_12h_tokens":5`, &three, &five},
		{"openai explicit zero and 12h", `,"cache_creation_30m_tokens":0,"cache_creation_12h_tokens":5`, &zero, &five},
		{"openai 30m and null 12h", `,"cache_creation_30m_tokens":3,"cache_creation_12h_tokens":null`, &three, nil},
		{"equal cross protocol values accepted", `,"cache_creation_5m_tokens":3,"cache_creation_30m_tokens":3,"cache_creation_1h_tokens":0,"cache_creation_12h_tokens":0`, &three, &zero},
		{"short tier conflict clears both", `,"cache_creation_5m_tokens":3,"cache_creation_30m_tokens":5,"cache_creation_1h_tokens":5`, nil, nil},
		{"short tier zero vs nonzero conflict clears both", `,"cache_creation_5m_tokens":0,"cache_creation_30m_tokens":5,"cache_creation_12h_tokens":5`, nil, nil},
		{"long tier conflict clears both", `,"cache_creation_30m_tokens":3,"cache_creation_1h_tokens":5,"cache_creation_12h_tokens":0`, nil, nil},
		{"malformed sibling ignored without conflict", `,"cache_creation_5m_tokens":"bad","cache_creation_30m_tokens":3,"cache_creation_1h_tokens":5,"cache_creation_12h_tokens":{}`, &three, &five},
		{"negative retained", `,"cache_creation_5m_tokens":-1`, &negative, nil},
		{"wrong 5m type", `,"cache_creation_5m_tokens":"bad","cache_creation_1h_tokens":5`, nil, &five},
		{"wrong 1h type", `,"cache_creation_5m_tokens":5,"cache_creation_1h_tokens":{}`, &five, nil},
		{"wrong 30m type", `,"cache_creation_30m_tokens":"bad","cache_creation_12h_tokens":5`, nil, &five},
		{"wrong 12h type", `,"cache_creation_30m_tokens":3,"cache_creation_12h_tokens":[]`, &three, nil},
		{"both wrong types", `,"cache_creation_5m_tokens":true,"cache_creation_1h_tokens":[]`, nil, nil},
		{"overflow", `,"cache_creation_5m_tokens":9223372036854775808`, nil, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			payload := fmt.Sprintf(`{"execution_id":"x","tokens":{"input_tokens":10,"output_tokens":2,"cache_creation_tokens":5,"total_tokens":12%s}}`, tc.fields)
			event, _, err := service.DecodeRedisUsageMessage(payload, time.Now())
			if err != nil {
				t.Fatalf("decode optional fields: %v", err)
			}
			if !sameOptionalInt(event.CacheCreationShortTokens, tc.short) || !sameOptionalInt(event.CacheCreationLongTokens, tc.long) {
				t.Fatalf("wrong tier values: short=%v long=%v", event.CacheCreationShortTokens, event.CacheCreationLongTokens)
			}
			if event.InputTokens != 10 || event.OutputTokens != 2 || event.CacheCreationTokens != 5 || event.TotalTokens != 12 {
				t.Fatalf("TTL fields changed ordinary token counts: %+v", event)
			}
		})
	}
}

func sameOptionalInt(a, b *int64) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}
