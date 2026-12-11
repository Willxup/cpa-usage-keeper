package test

import (
	"context"
	"encoding/json"
	"fmt"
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

func TestZCodeQuotaCorrectsServerClockOffset(t *testing.T) {
	for _, offset := range []int64{120000, -120000, 0, 8 * 24 * 3600 * 1000} {
		t.Run(fmt.Sprint(offset), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				fmt.Fprintf(w, `{"serverTimeOffsetMs":%d,"groups":[{"buckets":[{"window":"Weekly","remainingFraction":0.25,"resetTime":"2026-12-15T01:00:00Z"}]}]}`, offset)
			}))
			defer server.Close()
			p := quota.NewZCodeProvider(cpa.NewClient(server.URL, "synthetic-key", time.Second, false))
			out, err := p.Check(context.Background(), quota.ProviderInput{Identity: entities.UsageIdentity{Identity: "synthetic"}})
			if err != nil {
				t.Fatal(err)
			}
			effective := offset
			if offset > 7*24*3600*1000 || offset < -7*24*3600*1000 {
				effective = 0
			}
			want := time.Date(2026, 12, 15, 1, 0, 0, 0, time.UTC).Add(-time.Duration(effective) * time.Millisecond)
			rows := quota.NormalizeQuotaRows(out)
			got, err := time.Parse(time.RFC3339Nano, rows[0].ResetAt)
			if err != nil || !got.Equal(want) {
				t.Fatalf("reset=%v want %v err=%v", got, want, err)
			}
		})
	}
}
