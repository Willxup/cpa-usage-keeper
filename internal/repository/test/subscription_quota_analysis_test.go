package test

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

func TestSubscriptionQuotaAnalysisUsesStoredWeeklyTransitions(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)
	identities := []entities.UsageIdentity{
		{Identity: "codex", Type: " CoDeX ", Name: "codex", Alias: new("Codex alias"), PlanType: new("pro")},
		{Identity: "claude", Type: "claude", Name: "claude", SubscriptionPlan: new("max-5x")},
		{Identity: "ag", Type: "antigravity", Name: "ag"},
		{Identity: "free", Type: "antigravity", Name: "free", SubscriptionPlan: new("free")},
		{Identity: "unknown", Type: "claude", SubscriptionPlan: new("enterprise")},
		{Identity: "disabled", Type: "claude", SubscriptionPlan: new("pro"), Disabled: new(true)},
		{Identity: "deleted", Type: "claude", SubscriptionPlan: new("pro"), IsDeleted: true},
		{Identity: "xai", Type: "xai", SubscriptionPlan: new("pro")},
		{Identity: "zcode", Type: "zcode", SubscriptionPlan: new("pro")},
		{Identity: "no-cycles", Type: "claude", SubscriptionPlan: new("pro")},
	}
	for i := range identities {
		identities[i].AuthType = entities.UsageIdentityAuthTypeCredential
	}
	if err := db.Create(&identities).Error; err != nil {
		t.Fatal(err)
	}

	const week = 7 * 24 * time.Hour
	const codexWindow = "rate_limit.secondary_window"
	// 两条周周期因官方重置重叠，较早周期由后一周期的起点截断。
	reset := now.Add(-48 * time.Hour)
	truncated := seedSubscriptionQuotaCycle(t, db, "codex", "codex", codexWindow,
		reset.Add(-week), reset, new("pro"), 90, 60, 90, 900, false, true)
	currentStart := reset.Add(-12 * time.Hour)
	current := seedSubscriptionQuotaCycle(t, db, "codex", "codex", codexWindow,
		currentStart, currentStart.Add(week), new("PRO-20X"), 95, 85, 10, 200, false, true)
	for i := range 5 {
		end := reset.Add(-time.Duration(i+1) * week)
		seedSubscriptionQuotaCycle(t, db, "codex", "codex", codexWindow,
			end.Add(-week), end, new("pro-20x"), 100, 80, 20, 100, false, true)
	}
	// 不同套餐和非周窗口有统计值也不能进入汇总。
	seedSubscriptionQuotaCycle(t, db, "codex", "codex", "rate_limit.primary_window",
		now.Add(-week), now, new("plus"), 100, 10, 900, 900, false, true)
	seedSubscriptionQuotaCycle(t, db, "codex", "codex", "rate_limit.primary_window",
		now.Add(-time.Hour), now.Add(4*time.Hour), new("pro-20x"), 100, 10, 900, 900, false, true)

	claudeStart := now.Add(-72 * time.Hour)
	seedSubscriptionQuotaCycle(t, db, "claude", "claude", "seven_day",
		claudeStart, claudeStart.Add(week), new("max-5x"), 100, 80, 0, 400, true, true)
	gemini := seedSubscriptionQuotaCycle(t, db, "antigravity", "ag", "bucket.antigravity-gemini-models.weekly",
		claudeStart, claudeStart.Add(week), new("ultra"), 100, 75, 10, 500, true, true)
	seedSubscriptionQuotaCycle(t, db, "antigravity", "ag", "bucket.antigravity-claude-and-gpt-models.weekly",
		claudeStart, claudeStart.Add(week), new("ultra"), 100, 90, 5, 300, false, false)
	if err := db.Model(&entities.QuotaCycle{}).Where("id = ?", gemini).Update("cost_stale", true).Error; err != nil {
		t.Fatal(err)
	}
	for _, excluded := range identities[3 : len(identities)-1] {
		provider := excluded.Type
		spec, _ := dto.LookupQuotaHistoryProvider(provider)
		seedSubscriptionQuotaCycle(t, db, provider, excluded.Identity, spec.Windows[len(spec.Windows)-1].QuotaKey,
			claudeStart, claudeStart.Add(week), excluded.SubscriptionPlan, 100, 90, 50, 100, false, true)
	}

	trace := &sqlCaptureLogger{}
	result, err := repository.BuildSubscriptionQuotaAnalysis(context.Background(), db.Session(&gorm.Session{Logger: trace}), now, map[string]dto.SubscriptionInfo{
		"ag":     {Provider: "antigravity", Plan: "ultra", TierID: "g1-ultra-tier", TierName: "Google AI Ultra"},
		"free":   {Provider: "antigravity", Plan: "ultra"},
		"codex":  {Provider: "codex", Plan: "free"},
		"claude": {Provider: "claude", Plan: "free"},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, query := range trace.queries {
		if strings.Contains(strings.ToLower(query), "usage_events") {
			t.Fatalf("analysis queried an events table: %s", query)
		}
	}
	if len(trace.queries) != 3 || len(result.Items) != 4 || !result.GeneratedAt.Equal(now) || result.Timezone != time.Local.String() {
		t.Fatalf("expected three reads and four eligible accounts, got %v and %+v", trace.queries, result)
	}
	if pending := result.Items[2]; pending.DisplayName != "no-cycles" || pending.Subscription.Plan != "pro" || pending.Pools == nil || len(pending.Pools) != 0 {
		t.Fatalf("a paid account without samples should keep its plan and an empty pool list: %+v", pending)
	}
	codex, claude, ag := result.Items[0], result.Items[1], result.Items[3]
	if codex.DisplayName != "Codex alias" || codex.Subscription.Plan != "pro-20x" || claude.Subscription.Plan != "max-5x" ||
		ag.Subscription.TierID != "g1-ultra-tier" || ag.Subscription.TierName != "Google AI Ultra" ||
		len(codex.Pools) != 1 || len(claude.Pools) != 1 || len(ag.Pools) != 2 {
		t.Fatalf("unexpected account order or subscriptions: %+v", result.Items)
	}

	pool := codex.Pools[0]
	if pool.GroupKey != "" || pool.GroupLabel != "" || len(pool.Cycles) != 5 ||
		pool.Cycles[0].ID != current || pool.Cycles[0].Status != "current" ||
		pool.Cycles[1].ID != truncated || pool.Cycles[1].Status != "completed" ||
		!pool.Cycles[1].EffectiveEndedAt.Equal(currentStart) || !pool.Cycles[1].ResetAt.Equal(reset) ||
		pool.Cycles[1].EffectiveEndedAt.Location() != time.Local {
		t.Fatalf("unexpected selected Codex cycles: %+v", pool)
	}
	if !pool.UsageReady || pool.CostStale || pool.CostIncomplete || pool.SettledPoints != 100 ||
		pool.SettledTokens != 1400 || math.Abs(pool.SettledCostUSD-160) > 1e-9 ||
		pool.CostPerPointUSD == nil || math.Abs(*pool.CostPerPointUSD-1.6) > 1e-9 ||
		pool.TokensPerPoint == nil || math.Abs(*pool.TokensPerPoint-14) > 1e-9 ||
		pool.AvgUsedPercent == nil || math.Abs(*pool.AvgUsedPercent-25) > 1e-9 ||
		pool.CurrentUsedPercent == nil || *pool.CurrentUsedPercent != 15 {
		t.Fatalf("unexpected weighted Codex totals: %+v", pool)
	}
	pool = claude.Pools[0]
	if pool.GroupKey != "" || pool.GroupLabel != "" || pool.AvgUsedPercent != nil || pool.CurrentUsedPercent == nil ||
		*pool.CurrentUsedPercent != 20 || !pool.CostIncomplete || pool.CostStale ||
		pool.CostPerPointUSD == nil || math.Abs(*pool.CostPerPointUSD) > 1e-9 || !pool.Cycles[0].CostIncomplete {
		t.Fatalf("unexpected first Claude week: %+v", pool)
	}
	geminiPool, claudeGPT := ag.Pools[0], ag.Pools[1]
	if geminiPool.GroupKey != dto.AntigravityGeminiGroupKey || geminiPool.GroupLabel != "Gemini" || !geminiPool.CostStale ||
		geminiPool.CostIncomplete || geminiPool.SettledCostUSD != 0 || geminiPool.CostPerPointUSD != nil || geminiPool.TokensPerPoint == nil ||
		math.Abs(*geminiPool.TokensPerPoint-20) > 1e-9 || !geminiPool.Cycles[0].CostStale ||
		claudeGPT.GroupKey != dto.AntigravityClaudeGPTGroupKey || claudeGPT.GroupLabel != "Claude & GPT" ||
		claudeGPT.UsageReady || claudeGPT.SettledPoints != 0 || claudeGPT.CostPerPointUSD != nil {
		t.Fatalf("unexpected Antigravity pool order and status: %+v", ag.Pools)
	}
}

func TestSubscriptionQuotaAnalysisOrdersPlansBeforeValue(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)
	accounts := []entities.UsageIdentity{
		{Identity: "pro", SubscriptionPlan: new("pro")},
		{Identity: "pending", SubscriptionPlan: new("ultra")},
		{Identity: "lite", SubscriptionPlan: new("ultra-lite")},
		{Identity: "zero", SubscriptionPlan: new("ultra")},
		{Identity: "b", SubscriptionPlan: new("ultra")},
		{Identity: "a", SubscriptionPlan: new("ultra")},
		{Identity: "two-pools", SubscriptionPlan: new("ultra")},
		{Identity: "stale", SubscriptionPlan: new("ultra")},
	}
	for i := range accounts {
		accounts[i].AuthType = entities.UsageIdentityAuthTypeCredential
		accounts[i].Type = "antigravity"
	}
	if err := db.Create(&accounts).Error; err != nil {
		t.Fatal(err)
	}
	const gemini = "bucket.antigravity-gemini-models.weekly"
	const claudeGPT = "bucket.antigravity-claude-and-gpt-models.weekly"
	seed := func(auth, plan, key string, used int, cost float64) int64 {
		return seedSubscriptionQuotaCycle(t, db, "antigravity", auth, key, now.Add(-7*24*time.Hour), now,
			&plan, 100, 100-used, cost, 100, false, true)
	}
	seed("pro", "pro", gemini, 10, 100)
	seed("zero", "ultra", gemini, 10, 0)
	// a、b 每 1% 都是 4，双池账号合计 3 + 2，按总成本排序会把 b 错排到最前。
	seed("b", "ultra", gemini, 20, 80)
	seed("a", "ultra", gemini, 10, 40)
	seed("two-pools", "ultra", gemini, 10, 30)
	seed("two-pools", "ultra", claudeGPT, 10, 20)
	seed("stale", "ultra", gemini, 10, 90)
	stale := seed("stale", "ultra", claudeGPT, 10, 10)
	if err := db.Model(&entities.QuotaCycle{}).Where("id = ?", stale).Update("cost_stale", true).Error; err != nil {
		t.Fatal(err)
	}

	result, err := repository.BuildSubscriptionQuotaAnalysis(t.Context(), db, now, nil)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, account := range result.Items {
		got = append(got, account.DisplayName)
	}
	want := []string{"two-pools", "a", "b", "zero", "pending", "stale", "lite", "pro"}
	if !slices.Equal(got, want) {
		t.Fatalf("account order = %v, want %v", got, want)
	}
}

func TestSubscriptionQuotaAnalysisExcludesUnattributedAndMixedWeeksAfterBoundaryCalculation(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)
	identity := entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "switch", Type: "claude", SubscriptionPlan: new("max-5x")}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	const week = 7 * 24 * time.Hour
	start := now.Add(-24 * time.Hour)
	seed := func(start time.Time, plan *string, used int, cost float64) int64 {
		return seedSubscriptionQuotaCycle(t, db, "claude", identity.Identity, "seven_day", start, start.Add(week),
			plan, 100, 100-used, cost, int64(used)*10, false, true)
	}
	// 较早的同套餐周被换档周截短。最近四个合格周要跨过缺套餐、其他 Max 档位和混合周。
	mixed := seed(start, new("max-5x"), 95, 5000)
	if err := db.Model(&entities.QuotaCycle{}).Where("id = ?", mixed).
		Updates(map[string]any{"subscription_plan_mixed": true, "cost_stale": true}).Error; err != nil {
		t.Fatal(err)
	}
	truncated := seed(start.Add(-week+time.Hour), new("max-5x"), 20, 20)
	for i, plan := range []*string{nil, new(" "), new("max"), new("max-20x")} {
		seed(start.Add(-time.Duration(i+2)*week), plan, 99, 5000)
	}
	for i := range 4 {
		seed(start.Add(-time.Duration(i+6)*week), new("max-5x"), 40, 80)
	}
	result, err := repository.BuildSubscriptionQuotaAnalysis(context.Background(), db, now, nil)
	if err != nil || len(result.Items) != 1 || len(result.Items[0].Pools) != 1 {
		t.Fatalf("unexpected analysis: %+v, err=%v", result, err)
	}
	pool := result.Items[0].Pools[0]
	if len(pool.Cycles) != 4 || pool.Cycles[0].ID != truncated || !pool.Cycles[0].EffectiveEndedAt.Equal(start) ||
		pool.Cycles[0].Status != "completed" || pool.CurrentUsedPercent != nil || pool.CostStale ||
		pool.AvgUsedPercent == nil || math.Abs(*pool.AvgUsedPercent-35) > 1e-9 ||
		pool.SettledPoints != 140 || pool.SettledTokens != 1400 || math.Abs(pool.SettledCostUSD-260) > 1e-9 ||
		pool.CostPerPointUSD == nil || math.Abs(*pool.CostPerPointUSD-260.0/140) > 1e-9 {
		t.Fatalf("another plan, an unknown week or a mixed reset affected the estimate: %+v", pool)
	}
}

func TestSubscriptionQuotaAnalysisUsesEffectivePlanForIndividualWeeks(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)
	const auth = "corrected"
	if err := db.Create(&entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: auth, Type: "codex", SubscriptionPlan: new("pro")}).Error; err != nil {
		t.Fatal(err)
	}
	const week = 7 * 24 * time.Hour
	start := now.Add(-24 * time.Hour)
	seed := func(n int, plan *string) int64 {
		at := start.Add(-time.Duration(n) * week)
		return seedSubscriptionQuotaCycle(t, db, "codex", auth, "rate_limit.secondary_window", at, at.Add(week), plan, 100, 80, 5, 80, false, true)
	}
	current, previous, unmarked := seed(0, new("plus")), seed(1, new("pro")), seed(2, nil)
	if err := db.Model(&entities.QuotaCycle{}).Where("id IN ?", []int64{current, previous}).Update("subscription_plan_mixed", true).Error; err != nil {
		t.Fatal(err)
	}
	edit := func(id int64, plan *string) {
		t.Helper()
		if _, err := repository.SetQuotaCyclePlan(t.Context(), db, auth, id, plan); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want ...int64) {
		t.Helper()
		result, err := repository.BuildSubscriptionQuotaAnalysis(t.Context(), db, now, nil)
		if err != nil || len(result.Items) != 1 || result.Items[0].Subscription.Plan != "pro-20x" {
			t.Fatalf("paid account changed: %+v, %v", result, err)
		}
		pools := result.Items[0].Pools
		var got []int64
		for _, pool := range pools {
			for _, cycle := range pool.Cycles {
				got = append(got, cycle.ID)
			}
		}
		if !slices.Equal(got, want) || (len(want) == 0 && len(pools) != 0) {
			t.Fatalf("selected weeks %v, want %v: %+v", got, want, pools)
		}
	}
	match := new("pro-20x")
	// 即使套餐匹配，手动指定的短窗口和月窗口仍不属于周估值样本。
	for _, length := range []time.Duration{5 * time.Hour, 30 * 24 * time.Hour} {
		id := seedSubscriptionQuotaCycle(t, db, "codex", auth, "rate_limit.primary_window", now.Add(-length), now, nil, 100, 20, 1000, 1000, false, true)
		edit(id, match)
	}
	check()
	edit(current, match)
	check(current)
	edit(previous, match)
	edit(unmarked, match)
	check(current, previous, unmarked)
	edit(previous, new("free"))
	edit(current, new("pro-10x"))
	check(unmarked)
	edit(previous, match)
	edit(current, match)
	edit(unmarked, nil)
	check(current, previous)
	edit(current, nil)
	edit(previous, nil)
	check()
}

func TestSubscriptionQuotaAnalysisAppliesHistoryCutoffAfterClipping(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)
	const auth = "cutoff"
	if err := db.Create(&entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: auth, Type: "claude", SubscriptionPlan: new("pro")}).Error; err != nil {
		t.Fatal(err)
	}
	const week = 7 * 24 * time.Hour
	cutoff := repository.QuotaHistoryRangeStart(now)
	seed := func(at time.Time, plan string) int64 {
		return seedSubscriptionQuotaCycle(t, db, "claude", auth, "seven_day", at, at.Add(week), &plan, 100, 90, 2, 10, false, true)
	}
	// 三个 reset 都在范围内。相邻窗口接管后，第一周早于下界结束，第二周恰好落在下界。
	seed(cutoff.Add(-week+time.Hour), "pro")
	atBoundary := seed(cutoff.Add(-time.Hour), "pro")
	seed(cutoff, "team")
	got, err := repository.BuildSubscriptionQuotaAnalysis(t.Context(), db, now, nil)
	if err != nil || len(got.Items) != 1 || len(got.Items[0].Pools) != 1 {
		t.Fatalf("analysis: %+v, %v", got, err)
	}
	weeks := got.Items[0].Pools[0].Cycles
	if len(weeks) != 1 || weeks[0].ID != atBoundary || !weeks[0].EffectiveEndedAt.Equal(cutoff) {
		t.Fatalf("unexpected weeks at cutoff: %+v", weeks)
	}
}

func TestSubscriptionQuotaAnalysisMatchesCanonicalProviderPlans(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Now().Truncate(time.Second)
	// 当前套餐分别来自已存订阅、旧 Codex metadata 和已完成的额度缓存。
	accounts := []entities.UsageIdentity{
		{Identity: "max", Type: "codex", SubscriptionPlan: new(" Pro_Max ")},
		{Identity: "lite", Type: "codex", PlanType: new("prolite")},
		{Identity: "pro", Type: "codex"},
		{Identity: "claude", Type: "claude", SubscriptionPlan: new(" Pro ")},
		{Identity: "ag", Type: "antigravity"},
	}
	for i := range accounts {
		accounts[i].AuthType = entities.UsageIdentityAuthTypeCredential
		accounts[i].Name = accounts[i].Identity
	}
	if err := db.Create(&accounts).Error; err != nil {
		t.Fatal(err)
	}
	wants := map[string]string{"max": "pro-50x", "lite": "pro-10x", "pro": "pro-20x", "claude": "pro", "ag": "pro"}
	for i, plan := range []string{" Pro-Max ", "pro-5x", "PRO-20X", " PRO ", " Pro "} {
		account := accounts[i]
		spec, _ := dto.LookupQuotaHistoryProvider(account.Type)
		seedSubscriptionQuotaCycle(t, db, account.Type, account.Identity, spec.Windows[1].QuotaKey,
			now.Add(-7*24*time.Hour), now, &plan, 100, 90, 20, 500, false, true)
	}
	result, err := repository.BuildSubscriptionQuotaAnalysis(context.Background(), db, now, map[string]dto.SubscriptionInfo{
		"pro": {Provider: "codex", Plan: " Pro "},
		"ag":  {Provider: "antigravity", Plan: " Pro "},
	})
	if err != nil || len(result.Items) != len(wants) {
		t.Fatalf("unexpected accounts: %+v, err=%v", result.Items, err)
	}
	for _, account := range result.Items {
		if account.Subscription.Plan != wants[account.DisplayName] || len(account.Pools) != 1 || len(account.Pools[0].Cycles) != 1 {
			t.Fatalf("wrong provider-specific plan or matching cycle: %+v", account)
		}
	}
}

func TestSubscriptionQuotaAnalysisBatchesIdentitiesAndSelectedCycles(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)
	const count = 501
	identities := make([]entities.UsageIdentity, count)
	cycles := make([]entities.QuotaCycle, count)
	for i := range identities {
		authIndex := fmt.Sprintf("auth-%03d", i)
		identities[i] = entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential,
			Identity: authIndex, Type: "claude", Name: "same label", SubscriptionPlan: new("team")}
		cycles[i] = entities.QuotaCycle{
			Provider: "claude", AuthIndex: authIndex, QuotaKey: "seven_day", WindowSeconds: 604800,
			SubscriptionPlan: new("team"),
			ResetAtSource:    entities.QuotaResetAtSourceAbsolute, ResetAt: now.Add(24 * time.Hour),
			WindowStartedAt: now.Add(-6 * 24 * time.Hour), FirstObservedAt: now.Add(-time.Hour), LastObservedAt: now.Add(-time.Hour),
		}
	}
	if err := db.CreateInBatches(identities, 100).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.CreateInBatches(cycles, 100).Error; err != nil {
		t.Fatal(err)
	}
	trace := &sqlCaptureLogger{}
	result, err := repository.BuildSubscriptionQuotaAnalysis(context.Background(), db.Session(&gorm.Session{Logger: trace}), now, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != count || !slices.IsSortedFunc(result.Items, func(a, b dto.SubscriptionQuotaAccount) int {
		return int(a.IdentityID - b.IdentityID)
	}) {
		t.Fatalf("unexpected account count or numeric ID tie-break: %d", len(result.Items))
	}
	if len(trace.queries) != 5 {
		t.Fatalf("expected one identity query, two cycle batches and two segment batches, got %d", len(trace.queries))
	}
}

func seedSubscriptionQuotaCycle(t *testing.T, db *gorm.DB, provider, authIndex, key string, start, end time.Time, plan *string, first, last int, cost float64, tokens int64, missing, ready bool) int64 {
	t.Helper()
	cycle := entities.QuotaCycle{
		Provider: provider, AuthIndex: authIndex, QuotaKey: key, WindowSeconds: int64(end.Sub(start) / time.Second),
		ResetAtSource: entities.QuotaResetAtSourceAbsolute, WindowStartedAt: start, ResetAt: end,
		FirstObservedAt: start.Add(time.Minute), LastObservedAt: start.Add(2 * time.Minute), SubscriptionPlan: plan, UsageReady: ready,
	}
	if err := db.Create(&cycle).Error; err != nil {
		t.Fatal(err)
	}
	segments := []entities.QuotaPercentSegment{
		{CycleID: cycle.ID, RemainingPercent: first, FirstObservedAt: cycle.FirstObservedAt, LastObservedAt: cycle.FirstObservedAt},
		{CycleID: cycle.ID, RemainingPercent: last, FirstObservedAt: cycle.LastObservedAt, LastObservedAt: cycle.LastObservedAt,
			TransitionUsageReady: ready, TransitionRequests: 2, TransitionTotalTokens: tokens, TransitionCostUSD: cost},
	}
	if missing {
		segments[1].TransitionUnavailableCostCount = 1
	}
	if err := db.Create(&segments).Error; err != nil {
		t.Fatal(err)
	}
	return cycle.ID
}
