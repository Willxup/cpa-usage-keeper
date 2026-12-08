package test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
)

func TestZCodeQuotaUsesCPAPluginWindows(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v8/management/plugins/omc-zcode-oauth/quota" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer synthetic-management-key" {
			t.Error("unexpected plugin quota request")
		}
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["auth_index"] != "synthetic-zcode" {
			t.Error("wrong credential index")
		}
		_, _ = w.Write([]byte(`{"subscription":{"plan":"Coding Pro","tierName":"Coding Plan"},"groups":[{"buckets":[{"window":"5h","remainingFraction":0.75,"resetTime":"2026-12-09T01:00:00Z"},{"window":"Weekly","remainingFraction":0.25,"resetTime":"2026-12-15T01:00:00Z"}]}]}`))
	}))
	defer server.Close()
	provider := quota.NewZCodeProvider(cpa.NewClient(server.URL, "synthetic-management-key", time.Second, false))
	output, err := provider.Check(context.Background(), quota.ProviderInput{Identity: entities.UsageIdentity{Identity: "synthetic-zcode"}})
	if err != nil {
		t.Fatal(err)
	}
	rows := quota.NormalizeQuotaRows(output)
	if len(rows) != 2 || rows[0].Label != "5h" || rows[1].Label != "Weekly" || *rows[1].RemainingFraction != 0.25 || *rows[1].Window.Seconds != 604800 || rows[1].ResetAt != "2026-12-15T01:00:00Z" {
		t.Fatalf("unexpected windows: %+v", rows)
	}
	subscription := quota.NormalizeSubscription(output)
	if subscription == nil || subscription.Provider != "zcode" || subscription.Plan != "Coding Pro" {
		t.Fatalf("subscription missing: %+v", subscription)
	}
}
