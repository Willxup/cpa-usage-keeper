package test

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"gorm.io/gorm"
)

// Santiago is UTC-3 in December; fixtures mirror a sanitized live replay.
func santiago(day, hour, minute, second int) time.Time {
	return time.Date(2026, 12, day, hour+3, minute, second, 0, time.UTC)
}

type poolReading struct {
	percent     int
	first, last time.Time
}

func seedPoolCycle(t *testing.T, db *gorm.DB, provider, authIndex string, start time.Time, windowSeconds int64, plan *string, readings []poolReading) int64 {
	t.Helper()
	reset := start.Add(time.Duration(windowSeconds) * time.Second)
	cycle := entities.QuotaCycle{Provider: provider, AuthIndex: authIndex, QuotaKey: map[string]string{"codex": "rate_limit.secondary_window", "claude": "seven_day"}[provider],
		WindowSeconds: windowSeconds, SubscriptionPlan: plan, ResetAtSource: entities.QuotaResetAtSourceAbsolute, WindowStartedAt: start, ResetAt: reset,
		FirstObservedAt: readings[0].first, LastObservedAt: readings[len(readings)-1].last}
	if err := db.Create(&cycle).Error; err != nil {
		t.Fatalf("create cycle: %v", err)
	}
	for _, reading := range readings {
		segment := entities.QuotaPercentSegment{CycleID: cycle.ID, RemainingPercent: reading.percent, FirstObservedAt: reading.first, LastObservedAt: reading.last, ObservationCount: 1}
		if err := db.Create(&segment).Error; err != nil {
			t.Fatalf("create segment: %v", err)
		}
	}
	return cycle.ID
}

var poolEventID int64

func seedPoolEvents(t *testing.T, db *gorm.DB, provider, authIndex, apiKey string, start, end time.Time, count int, totalCost *float64) {
	t.Helper()
	step := end.Sub(start) / time.Duration(count+1)
	for index := 1; index <= count; index++ {
		poolEventID++
		event := entities.UsageEvent{ID: poolEventID, EventKey: "pool-" + strconv.FormatInt(poolEventID, 10),
			Timestamp: start.Add(step * time.Duration(index)), AuthType: "oauth", AuthIndex: authIndex, Provider: provider, APIGroupKey: apiKey, TotalTokens: 100}
		if totalCost != nil {
			cost := *totalCost / float64(count)
			available := true
			event.CostUSD, event.CostAvailable = &cost, &available
		}
		if err := db.Create(&event).Error; err != nil {
			t.Fatalf("create event: %v", err)
		}
	}
}

func seedPoolEventAt(t *testing.T, db *gorm.DB, authIndex, apiKey string, at time.Time, cost *float64) {
	t.Helper()
	poolEventID++
	available := cost != nil
	event := entities.UsageEvent{ID: poolEventID, EventKey: "pool-" + strconv.FormatInt(poolEventID, 10), Timestamp: at, AuthType: "oauth", AuthIndex: authIndex, Provider: "codex", APIGroupKey: apiKey, TotalTokens: 10, CostUSD: cost, CostAvailable: &available}
	if err := db.Create(&event).Error; err != nil {
		t.Fatalf("create event: %v", err)
	}
}

func float(value float64) *float64 { return &value }

func stepPoints(step quota.PoolEstimateStep) float64 {
	total := 0.0
	for _, key := range step.Keys {
		if key.Points != nil {
			total += *key.Points
		}
	}
	return total
}

func TestPoolEstimateConvertsSettledWeeklyStepsOnlyForTheConfiguredPlans(t *testing.T) {
	db := openQuotaTestDB(t)
	plan := "pro"
	for _, identity := range []entities.UsageIdentity{
		{Name: "codex@example.test", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential", Identity: "codex-a", Type: "codex", Provider: "codex", PlanType: &plan},
		{Name: "claude@example.test", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential", Identity: "claude-a", Type: "claude", Provider: "claude"},
	} {
		if err := db.Create(&identity).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []entities.CPAAPIKey{{ID: 7, APIKey: "sk-alice-secret-0001", KeyAlias: "Alice"}, {ID: 8, APIKey: "sk-bob-secret-0002", KeyAlias: "Bob"}} {
		if err := db.Create(&key).Error; err != nil {
			t.Fatal(err)
		}
	}
	windowStart := time.Date(2026, 12, 10, 11, 58, 49, 0, time.UTC)
	// Dec 13 00:08:41 -> 23:03:25 Santiago: 91% -> 76%; 15:12:34 -> 17:39:03 drops 8 with Alice alone.
	readings := []poolReading{
		{91, santiago(13, 0, 8, 41), santiago(13, 5, 0, 0)},
		{89, santiago(13, 6, 0, 0), santiago(13, 11, 0, 0)},
		{86, santiago(13, 15, 12, 34), santiago(13, 15, 12, 34)},
		{78, santiago(13, 17, 39, 3), santiago(13, 19, 0, 0)},
		{76, santiago(13, 23, 3, 25), santiago(13, 23, 15, 5)},
		// Overnight: 76 last seen at 23:15:05 and 71 first seen at 01:38:45, with no request
		// in between; the step still runs first-to-first from 23:03:25.
		{71, santiago(14, 1, 38, 45), santiago(14, 1, 40, 0)},
		// After the last ingested event: pending.
		{70, santiago(14, 4, 0, 0), santiago(14, 4, 0, 0)},
	}
	seedPoolCycle(t, db, "codex", "codex-a", windowStart, 604_800, nil, readings)
	// 2,000 priced requests in the span totalling $2.842546171564; Alice alone in 15:12:34-17:39:03.
	seedPoolEvents(t, db, "codex", "codex-a", "sk-alice-secret-0001", santiago(13, 15, 12, 34), santiago(13, 17, 39, 3), 800, float(1.899329251536))
	seedPoolEvents(t, db, "codex", "codex-a", "sk-alice-secret-0001", santiago(13, 0, 8, 41), santiago(13, 6, 0, 0), 200, float(0.2))
	seedPoolEvents(t, db, "codex", "codex-a", "sk-bob-secret-0002", santiago(13, 17, 39, 3), santiago(13, 23, 3, 25), 1000, float(0.743216920028))
	// Earlier traffic in the overnight step, then only a negligible request at the endpoint.
	seedPoolEventAt(t, db, "codex-a", "sk-bob-secret-0002", santiago(13, 23, 10, 0), float(0.01))
	seedPoolEventAt(t, db, "codex-a", "sk-bob-secret-0002", santiago(14, 1, 38, 45), float(0.0001))
	// Latest ingested event; the 04:00 reading is after it.
	seedPoolEventAt(t, db, "codex-a", "sk-bob-secret-0002", santiago(14, 2, 0, 0), float(0.0002))

	// Claude: no cached plan, so nothing converts.
	seedPoolCycle(t, db, "claude", "claude-a", windowStart, 604_800, nil, []poolReading{{90, santiago(13, 1, 0, 0), santiago(13, 1, 0, 0)}})

	now := santiago(14, 6, 0, 0)
	service := quota.NewService(db, nil)
	before := countEstimateTables(t, db)
	response, err := service.PoolEstimate(context.Background(), quota.PoolEstimateRequest{AuthIndexes: []string{"codex-a", "claude-a", "codex-a"}, Days: 7, Now: now})
	if err != nil {
		t.Fatalf("PoolEstimate: %v", err)
	}
	if after := countEstimateTables(t, db); after != before {
		t.Fatalf("read mutated tables: %v -> %v", before, after)
	}
	var codex, claude quota.PoolEstimateCredential
	for _, credential := range response.Credentials {
		if credential.AuthIndex == "codex-a" {
			codex = credential
		} else {
			claude = credential
		}
	}
	if codex.Plan == nil || *codex.Plan != "pro-20x" || len(codex.Cycles) != 1 {
		t.Fatalf("codex credential = %+v", codex)
	}
	steps := codex.Cycles[0].Steps
	if len(steps) != len(readings) {
		t.Fatalf("steps = %d", len(steps))
	}
	// Window start -> first reading starts at 100%.
	if steps[0].FromPercent != 100 || !steps[0].Start.Equal(windowStart) || steps[0].ToPercent != 91 {
		t.Fatalf("first step = %+v", steps[0])
	}
	span := 0.0
	observed := 0
	for _, step := range steps[1:5] {
		if step.Status != quota.PoolStepEstimated {
			t.Fatalf("span step not estimated: %+v", step)
		}
		span += stepPoints(step)
		observed += step.FromPercent - step.ToPercent
	}
	// Regression: 15 observed points vs $2.842546171564 / $0.50 = 5.685092343128 estimated.
	if observed != 15 || math.Abs(span-2.842546171564/0.5) > 1e-9 {
		t.Fatalf("span observed=%d estimated=%.10f", observed, span)
	}
	alone := steps[3]
	if alone.FromPercent-alone.ToPercent != 8 || len(alone.Keys) != 1 || alone.Keys[0].KeyID != "key-7" || math.Abs(stepPoints(alone)-1.899329251536/0.5) > 1e-9 {
		t.Fatalf("alone step = %+v", alone)
	}
	overnight := steps[5]
	if !overnight.Start.Equal(santiago(13, 23, 3, 25)) || !overnight.End.Equal(santiago(14, 1, 38, 45)) || overnight.FromPercent-overnight.ToPercent != 5 || overnight.Status != quota.PoolStepEstimated {
		t.Fatalf("overnight step = %+v", overnight)
	}
	// The idle tail must not hide the earlier request: both count, at their full cost.
	if overnight.Keys[0].Requests != 2 || math.Abs(stepPoints(overnight)-(0.01+0.0001)/0.5) > 1e-12 {
		t.Fatalf("overnight step keys = %+v", overnight.Keys)
	}
	if steps[6].Status != quota.PoolStepPending || len(steps[6].Keys) != 1 || steps[6].Keys[0].Points != nil {
		t.Fatalf("pending step = %+v", steps[6])
	}
	if claude.Plan != nil || len(claude.Cycles) != 1 || claude.Cycles[0].Steps[0].Status != quota.PoolStepPlan {
		t.Fatalf("claude = %+v", claude)
	}
	encoded, _ := json.Marshal(response)
	for _, secret := range []string{"sk-alice-secret-0001", "sk-bob-secret-0002", "example.test"} {
		if strings.Contains(string(encoded), secret) {
			t.Fatalf("response exposes %q", secret)
		}
	}
}

func TestPoolEstimateGatesCutoverAndUnpricedSteps(t *testing.T) {
	db := openQuotaTestDB(t)
	plan := "pro"
	identity := entities.UsageIdentity{Name: "c", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential", Identity: "codex-b", Type: "codex", Provider: "codex", PlanType: &plan}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	seedPoolCycle(t, db, "codex", "codex-b", start, 604_800, nil, []poolReading{
		{95, time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC), time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)},
		// Starts before 2026-12-01 03:00Z: not converted even though it ends after.
		{90, time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC), time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC)},
		{85, time.Date(2026, 12, 2, 6, 0, 0, 0, time.UTC), time.Date(2026, 12, 2, 6, 0, 0, 0, time.UTC)},
		{80, time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC), time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC)},
	})
	seedPoolEventAt(t, db, "codex-b", "k", time.Date(2026, 12, 1, 5, 0, 0, 0, time.UTC), float(1))
	seedPoolEventAt(t, db, "codex-b", "k", time.Date(2026, 12, 2, 5, 0, 0, 0, time.UTC), float(1))
	seedPoolEventAt(t, db, "codex-b", "k", time.Date(2026, 12, 3, 5, 0, 0, 0, time.UTC), nil)
	seedPoolEventAt(t, db, "codex-b", "k", time.Date(2026, 12, 4, 0, 0, 0, 0, time.UTC), float(0))
	response, err := quota.NewService(db, nil).PoolEstimate(context.Background(), quota.PoolEstimateRequest{AuthIndexes: []string{"codex-b"}, Now: time.Date(2026, 12, 4, 1, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatal(err)
	}
	steps := response.Credentials[0].Cycles[0].Steps
	statuses := []string{steps[0].Status, steps[1].Status, steps[2].Status, steps[3].Status}
	want := []string{quota.PoolStepPreCutover, quota.PoolStepPreCutover, quota.PoolStepEstimated, quota.PoolStepUnpriced}
	for index := range want {
		if statuses[index] != want[index] {
			t.Fatalf("statuses = %v", statuses)
		}
	}
	if math.Abs(stepPoints(steps[2])-2) > 1e-9 || steps[3].Keys[0].CostUSD != nil || steps[1].Keys[0].Points != nil {
		t.Fatalf("steps = %+v", steps)
	}
	if _, err := quota.NewService(db, nil).PoolEstimate(context.Background(), quota.PoolEstimateRequest{AuthIndexes: []string{" "}}); !errors.Is(err, quota.ErrValidation) {
		t.Fatalf("validation error = %v", err)
	}
}

func TestPoolEstimateUsesPersistedPlanAndGatesIncompatibleCycles(t *testing.T) {
	db := openQuotaTestDB(t)
	identity := entities.UsageIdentity{
		Name: "claude", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential",
		Identity: "claude-plan", Type: "claude", Provider: "claude", SubscriptionPlan: new("max-20x"),
	}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	start := santiago(2, 0, 0, 0)
	cases := []struct {
		plan     string
		override *string
		mixed    bool
		status   string
	}{
		{plan: "max-5x", status: quota.PoolStepPlan},
		{plan: "max-20x", status: quota.PoolStepEstimated},
		{plan: "max-20x", override: new("max-5x"), status: quota.PoolStepPlan},
		{plan: "max-5x", override: new("max-20x"), status: quota.PoolStepEstimated},
		{plan: "max-20x", override: new("max-20x"), mixed: true, status: quota.PoolStepPlan},
	}
	for index, tc := range cases {
		windowStart := start.AddDate(0, 0, 7*index)
		at := windowStart.Add(time.Hour)
		cycleID := seedPoolCycle(t, db, identity.Provider, identity.Identity, windowStart, 604_800, &tc.plan, []poolReading{{90, at, at}})
		if err := db.Model(&entities.QuotaCycle{}).Where("id = ?", cycleID).
			Updates(map[string]any{"subscription_plan_override": tc.override, "subscription_plan_mixed": tc.mixed}).Error; err != nil {
			t.Fatal(err)
		}
		seedPoolEvents(t, db, identity.Provider, identity.Identity, "fixture-key", windowStart, at, 1, float(1))
	}
	now := santiago(31, 0, 0, 0)
	seedPoolEvents(t, db, identity.Provider, identity.Identity, "fixture-key", now.Add(-time.Hour), now, 1, float(0))

	response, err := quota.NewService(db, nil).PoolEstimate(context.Background(), quota.PoolEstimateRequest{AuthIndexes: []string{identity.Identity}, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	if len(response.Credentials) != 1 {
		t.Fatalf("credentials = %v", response.Credentials)
	}
	credential := response.Credentials[0]
	if credential.Plan == nil || *credential.Plan != "max-20x" || len(credential.Cycles) != len(cases) {
		t.Fatalf("credential = %+v", credential)
	}
	for index, tc := range cases {
		steps := credential.Cycles[index].Steps
		if len(steps) != 1 || len(steps[0].Keys) != 1 || steps[0].Status != tc.status {
			t.Fatalf("cycle %d: expected %s, got %+v", index, tc.status, steps)
		}
		points := steps[0].Keys[0].Points
		if (tc.status == quota.PoolStepEstimated && (points == nil || *points != 2)) ||
			(tc.status != quota.PoolStepEstimated && points != nil) {
			t.Fatalf("cycle %d: unexpected key estimate %+v", index, steps[0].Keys[0])
		}
	}
}

func countEstimateTables(t *testing.T, db *gorm.DB) [5]int64 {
	t.Helper()
	var counts [5]int64
	for index, model := range []any{&entities.UsageEvent{}, &entities.QuotaCycle{}, &entities.QuotaPercentSegment{}, &entities.CPAAPIKey{}, &entities.UsageIdentity{}} {
		if err := db.Model(model).Count(&counts[index]).Error; err != nil {
			t.Fatal(err)
		}
	}
	return counts
}

func TestPoolHistoryKeepsTheReadingJustBeforeTheWindowStart(t *testing.T) {
	db := openQuotaTestDB(t)
	identity := entities.UsageIdentity{Name: "codex@example.test", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential", Identity: "codex-a", Type: "codex", Provider: "codex"}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	start := time.Now().UTC().Truncate(time.Second).Add(-24 * time.Hour)
	early, later := start.Add(-15*time.Second), start.Add(3*time.Hour)
	seedPoolCycle(t, db, "codex", "codex-a", start, 604_800, nil, []poolReading{{100, early, early}, {99, later, later}})
	seedPoolCycle(t, db, "codex", "codex-a", start, 18_000, nil, []poolReading{{50, later, later}})
	history, err := quota.NewService(db, nil).PoolHistory(context.Background(), []string{"codex-a", "unknown"})
	if err != nil {
		t.Fatal(err)
	}
	cycles := history["codex-a"]
	if len(history) != 1 || len(cycles) != 1 || !cycles[0].ResetAt.Equal(start.Add(7*24*time.Hour)) {
		t.Fatalf("history=%+v", history)
	}
	points := cycles[0].Points
	if len(points) != 2 || !points[0].At.Equal(start) || points[0].RemainingPercent != 100 || !points[1].At.Equal(later) || points[1].RemainingPercent != 99 {
		t.Fatalf("points=%+v", points)
	}
}
