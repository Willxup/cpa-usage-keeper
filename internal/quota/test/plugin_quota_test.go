package test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
	"cpa-usage-keeper/internal/entities"
	. "cpa-usage-keeper/internal/quota"
)

func pluginService(t *testing.T, provider string, serve http.HandlerFunc) *Service {
	t.Helper()
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "test", Type: provider, AuthType: entities.UsageIdentityAuthTypeCredential, QuotaPluginID: new(pluginquota.ID(provider))})
	srv := httptest.NewServer(serve)
	t.Cleanup(srv.Close)
	s := NewServiceWithOptions(db, cpa.NewClient(srv.URL, "test", time.Second, false), ServiceOptions{QuotaUpstreamResponsesEnabled: true})
	s.SetRefreshContext(t.Context())
	t.Cleanup(s.StopRefreshTasks)
	setRefreshCooldown(s, func(time.Duration) {})
	return s
}

func TestPluginQuotaSafeErrorMessages(t *testing.T) {
	for _, tt := range []struct {
		code          int
		message, want string
	}{
		{401, "invalid management key", "CPA management authentication failed"},
		{403, "IP banned due to too many failed attempts. Try again in 26m15s", "CPA management access temporarily restricted"},
		{403, "remote management disabled", "CPA remote management disabled"},
		{403, "remote management key not set", "CPA management key not configured"},
		{404, "auth not found", "CPA credential not found"},
		{404, "quota provider not found for plugin", "CPA quota plugin unavailable"},
		{502, "failed to fetch quota: invalid zcode credential", "Incomplete credential"},
		{502, "failed to fetch quota: this Qoder credential has no usage token; sign in again", "Incomplete credential"},
		{502, "failed to fetch quota: WorkBuddy AI sign-in has expired; sign in again", "Credential sign-in expired"},
		{502, "failed to fetch quota: invalid zcode credential https://private/?token=secret", "CPA plugin quota request failed"},
		{403, "https://private/?token=secret", "CPA plugin quota request failed"},
	} {
		t.Run(tt.want, func(t *testing.T) {
			s := pluginService(t, "zcode", func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tt.code)
				fmt.Fprintf(w, `{"error":%q}`, tt.message)
			})
			_, err := s.Check(t.Context(), CheckRequest{AuthIndex: "test"})
			var httpErr ProviderHTTPError
			if !errors.As(err, &httpErr) || httpErr.StatusCode != tt.code || httpErr.Message != tt.want {
				t.Fatalf("unsafe or incorrect error: %v", err)
			}
		})
	}
}

func TestPluginQuotaInspectionAndCapabilityLoss(t *testing.T) {
	for _, tt := range []struct {
		name                             string
		code                             int
		body                             string
		limited, unknown, failed, normal int
	}{
		{"single five hour", 200, `{"subscription":{"plan":"GLM Coding Pro","tierName":"Coding Plan"},"groups":[{"buckets":[{"window":"5h","remainingFraction":0.8},{"window":"MCP","remainingFraction":0}]}]}`, 0, 0, 0, 1},
		{"single weekly", 200, `{"groups":[{"buckets":[{"window":"Weekly","remainingFraction":0.5}]}]}`, 0, 0, 0, 1},
		{"single empty", 200, `{"groups":[{"buckets":[{"window":"5h","remainingFraction":0}]}]}`, 1, 0, 0, 0},
		{"plan only", 200, `{"subscription":{"plan":"Coding Pro","tierName":"Coding Plan"}}`, 0, 1, 0, 0},
		{"five hour", 200, `{"groups":[{"buckets":[{"window":"5h","remainingFraction":0},{"window":"Weekly","remainingFraction":0.25}]}]}`, 1, 0, 0, 0},
		{"weekly", 200, `{"groups":[{"buckets":[{"window":"5h","remainingFraction":0.75},{"window":"Weekly","remainingFraction":0}]}]}`, 1, 0, 0, 0},
		{"MCP", 200, `{"groups":[{"buckets":[{"window":"5h","remainingFraction":0.5},{"window":"Weekly","remainingFraction":0.25},{"window":"MCP","remainingFraction":0}]}]}`, 0, 0, 0, 1},
		{"gift", 200, `{"subscription":{"plan":"Gift","tierName":"Gift"},"summary":[{"key":"gift_tokens_remaining","value":80000}]}`, 0, 1, 0, 0},
		{"management", 401, `{"error":"invalid management key"}`, 0, 0, 1, 0},
		{"wrapped", 502, `{"error":"failed to fetch quota: 401"}`, 0, 0, 1, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := pluginService(t, "zcode", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(tt.code); fmt.Fprint(w, tt.body) })
			if _, err := s.StartInspection(t.Context()); err != nil {
				t.Fatal(err)
			}
			status := RefreshTaskStatusCompleted
			if tt.failed > 0 {
				status = RefreshTaskStatusFailed
			}
			task := waitForRefreshTask(t, s, "test", status)
			if len(task.UpstreamResponses) != 1 || task.UpstreamResponses[0].Body != tt.body || task.UpstreamResponses[0].StatusCode != tt.code {
				t.Fatalf("unexpected diagnostics: %+v", task)
			}
			if tt.normal > 0 {
				for _, row := range task.Quota.Quota {
					if row.Key == "zcode.incomplete" {
						t.Fatal("a single paid window is valid")
					}
				}
			}
			got, err := s.GetInspectionStatus(t.Context())
			if err != nil || !got.Completed || got.Unknown != tt.unknown || got.Normal != tt.normal || got.OtherFailed != tt.failed || got.LimitReached != tt.limited || got.Unauthorized401402 != 0 {
				t.Fatalf("inspection: %+v %v", got, err)
			}
			s.ReconcilePluginQuotas([]entities.UsageIdentity{{Identity: "test", Type: "zcode", QuotaPluginID: new("omc-zcode-oauth")}})
			if _, err := s.GetRefreshTaskByAuthIndex(t.Context(), "test"); err != nil {
				t.Fatalf("matching capability dropped task: %v", err)
			}
			s.ReconcilePluginQuotas([]entities.UsageIdentity{{Identity: "test", Type: "zcode", QuotaPluginID: new("other")}})
			if _, err := s.GetRefreshTaskByAuthIndex(t.Context(), "test"); !errors.Is(err, ErrTaskNotFound) {
				t.Fatalf("stale plugin task: %v", err)
			}
		})
	}
}

func TestWorkBuddyInspectionUsesTotalOrEnterpriseEvidence(t *testing.T) {
	for _, tt := range []struct {
		name, body       string
		limited, unknown int
	}{
		{"enterprise without limit", `{"subscription":{"plan":"Enterprise"},"summary":[{"key":"credits","label":"Credits","value":0,"unit":"credits"}],"groups":[{"buckets":[{"window":"Credits","description":"0 credits left"}]}]}`, 0, 1},
		{"enterprise exhausted", `{"subscription":{"plan":"Enterprise"},"summary":[{"key":"credits","label":"Credits","value":0,"unit":"credits"}],"groups":[{"buckets":[{"window":"Credits","description":"0 / 120 credits left"}]}]}`, 1, 0},
		{"total is authoritative", `{"summary":[{"key":"total_credits","value":0,"unit":"credits"},{"key":"credits","value":20,"unit":"credits"}]}`, 1, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := pluginService(t, "workbuddy", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, tt.body) })
			if _, err := s.StartInspection(t.Context()); err != nil {
				t.Fatal(err)
			}
			waitForRefreshTask(t, s, "test", RefreshTaskStatusCompleted)
			if status, err := s.GetInspectionStatus(t.Context()); err != nil || status.Unknown != tt.unknown || status.LimitReached != tt.limited {
				t.Fatalf("inspection: %+v %v", status, err)
			}
		})
	}
}

func TestQoderAvailableDedicatedPool(t *testing.T) {
	s := pluginService(t, "qoder", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"summary":[{"key":"credits","value":0},{"key":"dedicated_credits","label":"Dedicated A","value":8,"unit":"requests"}]}`)
	})
	if _, err := s.StartInspection(t.Context()); err != nil {
		t.Fatal(err)
	}
	rows := waitForRefreshTask(t, s, "test", RefreshTaskStatusCompleted).Quota.Quota
	status, err := s.GetInspectionStatus(t.Context())
	if err != nil || status.Normal != 1 || len(rows) != 2 || rows[1].Label != "Dedicated A" || rows[1].Metric != "requests" {
		t.Fatalf("pool: %+v %+v %v", rows, status, err)
	}
}

func TestTraeInspectionDistinguishesMissingPacksFromExhaustion(t *testing.T) {
	for _, tt := range []struct {
		name, body, metric       string
		limited, unknown, normal int
	}{
		{"missing pack", `{"summary":[{"key":"credits","label":"Credits","unit":"credits","value":0}],"groups":[{"buckets":[{"window":"Credits","description":"0 credits left"}]}]}`, "unknown", 0, 1, 0},
		{"exhausted", `{"summary":[{"key":"credits","label":"Credits","unit":"credits","value":0}],"groups":[{"buckets":[{"window":"Credits","description":"0 / 100 credits left"}]}]}`, "credits", 1, 0, 0},
		{"zero USD", `{"summary":[{"key":"usd","unit":"usd","currency":"USD","value":0}]}`, "usd", 1, 0, 0},
		{"unlimited", `{"groups":[{"buckets":[{"window":"Credits","description":"unlimited credits"}]}]}`, "unlimited", 0, 0, 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := pluginService(t, "trae", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, tt.body) })
			if _, err := s.StartInspection(t.Context()); err != nil {
				t.Fatal(err)
			}
			rows := waitForRefreshTask(t, s, "test", RefreshTaskStatusCompleted).Quota.Quota
			if len(rows) != 1 || rows[0].Metric != tt.metric || (tt.unknown == 1 && rows[0].Remaining != nil) {
				t.Fatalf("balances: %+v", rows)
			}
			if status, err := s.GetInspectionStatus(t.Context()); err != nil || status.Unknown != tt.unknown || status.LimitReached != tt.limited || status.Normal != tt.normal {
				t.Fatalf("inspection: %+v %v", status, err)
			}
		})
	}
}

func TestDoubaoWorkInspectionUsesCreditsNotCardCounts(t *testing.T) {
	for _, tt := range []struct {
		name, summary string
		unknown       int
	}{
		{"card only", `[{"key":"card_0","label":"活动卡","unit":"times","value":5}]`, 1},
		{"subscription percent", `[{"key":"subscription_0_0","unit":"%","value":62}]`, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := pluginService(t, "doubaowork", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintf(w, `{"summary":%s}`, tt.summary) })
			if _, err := s.StartInspection(t.Context()); err != nil {
				t.Fatal(err)
			}
			rows := waitForRefreshTask(t, s, "test", RefreshTaskStatusCompleted).Quota.Quota
			if status, err := s.GetInspectionStatus(t.Context()); err != nil || len(rows) != 1 || status.Unknown != tt.unknown || status.Normal != 1-tt.unknown {
				t.Fatalf("inspection: %+v %+v %v", rows, status, err)
			}
		})
	}
}

func TestZenFreeNeverQueriesQuota(t *testing.T) {
	identity := entities.UsageIdentity{Identity: "zen", Type: "opencode-zen-free", QuotaPluginID: new("omc-opencode-zen-free"), AuthType: entities.UsageIdentityAuthTypeCredential}
	if supported := PluginQuotaSupported(identity); supported == nil || *supported {
		t.Fatal("Zen Free is display-only even when CPA declares quota support")
	}
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, identity)
	s := NewService(db, nil)
	if _, err := s.Check(t.Context(), CheckRequest{AuthIndex: "zen", Source: RefreshSourceManual}); !errors.Is(err, ErrUnsupportedType) {
		t.Fatalf("direct request: %v", err)
	}
	status, err := s.StartInspection(t.Context())
	if err != nil || status.Total != 0 {
		t.Fatalf("inspection: %+v %v", status, err)
	}
}

func TestDoubaoWorkSeparatesCreditWindowsAndCards(t *testing.T) {
	var data pluginquota.Response
	if err := json.Unmarshal([]byte(`{
		"subscription":{"plan":"标准套餐 (Gift)","tierName":"Doubao Work"},
		"summary":[{"key":"subscription_0_0","label":"活动赠送额度","unit":"credits","value":4000},{"key":"bonus_0_0","label":"Bonus","unit":"credits","value":0},{"key":"card_0","label":"活动卡","unit":"uses","value":5}],
		"groups":[{"buckets":[{"window":"活动赠送额度","description":"4,000 / 4,800 credits left","resetTime":"2026-12-31T00:00:00Z"},{"window":"Bonus","description":"0 credits left"},{"window":"活动卡","description":"5 uses left","resetTime":"2026-12-31T00:00:00Z"},{"window":"Other","description":"Active card","remainingFraction":1}]}]}`), &data); err != nil {
		t.Fatal(err)
	}
	rows := NormalizeQuotaRows(ProviderOutput{Provider: "doubaowork", Result: &data})
	if len(rows) != 4 || rows[0].DisplayLimit != "4,800" || rows[0].ResetAt == "" || rows[1].Remaining != nil || *rows[2].Remaining != 5 || rows[2].Label != "活动卡" || rows[2].ResetAt != "" || rows[2].ExpiresAt != "" || rows[3].Metric != "unknown" {
		t.Fatalf("balances: %+v", rows)
	}
}

func TestTraeDistinguishesFullUnlimitedAndDollars(t *testing.T) {
	for _, tt := range []struct {
		body, metric string
		want         float64
	}{
		{`{"summary":[{"key":"credits","unit":"credits","value":100}],"groups":[{"buckets":[{"window":"Credits","remainingFraction":1}]}]}`, "credits", 100},
		{`{"groups":[{"buckets":[{"window":"Credits","remainingFraction":1,"description":"unlimited credits","resetTime":"2027-01-01T00:00:00Z"}]}]}`, "unlimited", 0},
		{`{"summary":[{"key":"usd","unit":"usd","currency":"USD","value":10}]}`, "usd", 10},
	} {
		var data pluginquota.Response
		if err := json.Unmarshal([]byte(tt.body), &data); err != nil {
			t.Fatal(err)
		}
		rows := NormalizeQuotaRows(ProviderOutput{Provider: "trae", Result: &data})
		if len(rows) != 1 || rows[0].Metric != tt.metric || rows[0].ResetAt != "" {
			t.Fatalf("unexpected rows: %+v", rows)
		}
		if tt.metric == "unlimited" {
			if rows[0].Remaining != nil || rows[0].ExpiresAt == "" {
				t.Fatalf("unlimited: %+v", rows[0])
			}
		} else if *rows[0].Remaining != tt.want {
			t.Fatalf("remaining: %v", *rows[0].Remaining)
		}
	}
}

func TestQoderSubscriptionFallbackAndEnterpriseInspection(t *testing.T) {
	plans := make(chan string, 5)
	for _, plan := range []string{"Qoder", "personal_pro", "Qoder", "personal_ultra", "Enterprise"} {
		plans <- plan
	}
	close(plans)
	s := pluginService(t, "qoder", func(w http.ResponseWriter, _ *http.Request) {
		plan := <-plans
		if plan == "Enterprise" {
			fmt.Fprint(w, `{"subscription":{"plan":"Enterprise","tierName":"Qoder"}}`)
			return
		}
		fmt.Fprintf(w, `{"subscription":{"plan":%q,"tierName":"Qoder"},"summary":[{"key":"credits","value":0},{"key":"addon_credits","value":400},{"key":"shared_credits","value":50},{"key":"dedicated_credits","value":30}]}`, plan)
	})
	for _, want := range []string{"", "personal_pro", "personal_pro", "personal_ultra"} {
		response, err := s.Check(t.Context(), CheckRequest{AuthIndex: "test", Source: RefreshSourceManual})
		got := ""
		if response.Subscription != nil {
			got = response.Subscription.Plan
		}
		if err != nil || got != want || len(response.Quota) != 4 || *response.Quota[0].Remaining != 0 || *response.Quota[1].Remaining != 400 {
			t.Fatalf("want %q: %+v %v", want, response, err)
		}
	}
	if _, err := s.StartInspection(t.Context()); err != nil {
		t.Fatal(err)
	}
	task := waitForRefreshTask(t, s, "test", RefreshTaskStatusCompleted)
	status, err := s.GetInspectionStatus(t.Context())
	if err != nil || len(task.Quota.Quota) != 0 || task.Quota.Subscription.Plan != "Enterprise" || !status.Completed || status.Unknown != 1 || status.Cached != 0 {
		t.Fatalf("enterprise: %+v %+v %v", task, status, err)
	}
}

func TestWorkBuddyPrepaidIsNotAnAmount(t *testing.T) {
	s := pluginService(t, "workbuddy", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"subscription":{"plan":"Paid plan"},"summary":[{"key":"total_credits","label":"Total credits","value":0,"unit":"credits"},{"key":"prepaid_credits","label":"Prepaid credits","value":1,"unit":"credits"}],"groups":[{"buckets":[{"window":"Total credits","description":"0 / 540.50 credits left"},{"window":"Prepaid credits","description":"1 / 1 credits left"}]}]}`)
	})
	if _, err := s.StartInspection(t.Context()); err != nil {
		t.Fatal(err)
	}
	rows := waitForRefreshTask(t, s, "test", RefreshTaskStatusCompleted).Quota.Quota
	if len(rows) != 2 || rows[0].DisplayLimit != "540.5" || *rows[0].Remaining != 0 || rows[1].Remaining != nil || rows[1].Metric != "present" {
		t.Fatalf("balances: %+v", rows)
	}
	if status, err := s.GetInspectionStatus(t.Context()); err != nil || status.Unknown != 1 || status.LimitReached != 0 {
		t.Fatalf("inspection: %+v %v", status, err)
	}
}

func TestZCodeHistoryUsesPaidWindowClock(t *testing.T) {
	var data pluginquota.Response
	if err := json.Unmarshal([]byte(`{"serverTimeOffsetMs":86400000,"groups":[{"buckets":[{"window":"5h","remainingFraction":0.68,"resetTime":"2026-12-12T03:00:00Z"},{"window":"Weekly","remainingFraction":0.42},{"window":"Gift · model","remainingFraction":0,"description":"100 tokens; 未开始"}]}]}`), &data); err != nil {
		t.Fatal(err)
	}
	out := ProviderOutput{Provider: "zcode", Result: &data}
	rows := NormalizeQuotaRows(out)
	if len(rows) != 3 || rows[1].ResetAt != "" || rows[2].Metric != "pending" {
		t.Fatalf("rows: %+v", rows)
	}
	now := time.Date(2026, 12, 12, 1, 0, 0, 0, time.UTC)
	obs := BuildQuotaHistoryObservations("zcode", "test", out, now, nil)
	if len(obs) != 1 || !obs[0].ResetAt.Equal(now.Add(2*time.Hour)) || obs[0].RemainingPercent != 68 || obs[0].WindowSeconds != 18000 {
		t.Fatalf("observations: %+v", obs)
	}
}
