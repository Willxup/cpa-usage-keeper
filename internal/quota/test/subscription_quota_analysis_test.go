package test

import (
	"context"
	"net/http"
	"strconv"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

func TestSubscriptionQuotaActiveSourcesPersistOnlyChangedPlans(t *testing.T) {
	ctx := context.Background()
	db := openQuotaTestDB(t)
	const authIndex = "ag-auth"
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: authIndex, Type: "antigravity"})
	var writes atomic.Int32
	if err := db.Callback().Update().After("gorm:update").Register("test:subscription_identity_updates", func(tx *gorm.DB) {
		if tx.Statement.Table == "usage_identities" {
			writes.Add(1)
		}
	}); err != nil {
		t.Fatal(err)
	}

	tier := &quota.GeminiCliUserTier{ID: "g1-ultra-tier", Name: "Ultra"}
	handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: "antigravity", Result: quota.AntigravityResult{
		Subscription: &quota.AntigravitySubscriptionPayload{PaidTier: tier},
	}}}
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(map[string]quota.ProviderHandler{"antigravity": handler}))

	for _, tc := range []struct {
		source quota.RefreshSource
		tier   string
		writes int32
	}{
		{quota.RefreshSourceUsageHeader, "Ultra", 0},
		{quota.RefreshSourceCacheBackfill, "Ultra", 0},
		{quota.RefreshSourceManual, "Ultra", 1},
		{quota.RefreshSourceManual, "Ultra", 1},
		{quota.RefreshSourceScheduled, "Ultra Scheduled", 2},
		{quota.RefreshSourceInspection, "Ultra Inspection", 3},
	} {
		tier.Name = tc.tier
		response, err := service.Check(ctx, quota.CheckRequest{AuthIndex: authIndex, Source: tc.source})
		if err != nil || response.Subscription == nil || response.Subscription.Plan != "ultra" {
			t.Fatalf("%s quota result = %+v, err = %v", tc.source, response, err)
		}
		if got := writes.Load(); got != tc.writes {
			t.Fatalf("%s / %s identity write count = %d, want %d", tc.source, tc.tier, got, tc.writes)
		}
		identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, authIndex)
		if err != nil {
			t.Fatal(err)
		}
		persisted := quota.ResolveIdentitySubscription(identity)
		if tc.writes == 0 {
			if persisted != nil {
				t.Fatalf("%s persisted %+v", tc.source, persisted)
			}
		} else if persisted == nil || *persisted != *response.Subscription {
			t.Fatalf("%s stored subscription = %+v, want %+v", tc.source, persisted, response.Subscription)
		}
	}
}

func TestSubscriptionQuotaCycleKeepsPlanAtCreationAndFreeAccountDisappears(t *testing.T) {
	ctx := context.Background()
	db := openQuotaTestDB(t)
	const authIndex = "codex-auth"
	seedUsageIdentity(t, db, entities.UsageIdentity{
		AuthType: entities.UsageIdentityAuthTypeCredential, Identity: authIndex, Type: "codex",
		AccountID: new("codex-account"), PlanType: new("plus"),
	})
	now := time.Now().Truncate(time.Second)
	reset := now.Add(5 * 24 * time.Hour)
	usage := &quota.CodexUsagePayload{PlanType: "pro", RateLimit: &quota.CodexRateLimitInfo{
		SecondaryWindow: codexHistoryUsageWindow(10, 604800, reset),
	}}
	handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: "codex", Result: quota.CodexResult{Usage: usage}, ObservedAt: now.Add(-time.Minute)}}
	service := newCodexHistoryService(db, handler)
	t.Cleanup(service.StopRefreshTasks)
	persisted := make(chan error, 2)
	setCodexQuotaHistoryWriter(service, func(ctx context.Context, db *gorm.DB, observations []dto.CodexMainQuotaObservation) error {
		err := repository.WriteCodexMainQuotaObservations(ctx, db, observations)
		persisted <- err
		return err
	})
	check := func(plan string) {
		t.Helper()
		response, err := service.Check(ctx, quota.CheckRequest{AuthIndex: authIndex, Source: quota.RefreshSourceManual})
		if err != nil || response.Subscription == nil || response.Subscription.Plan != plan {
			t.Fatalf("quota response = %+v, err = %v, want %s", response, err, plan)
		}
		select {
		case err := <-persisted:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for quota observation")
		}
	}
	check("pro-20x")
	cycles := loadCodexQuotaCycles(t, db, authIndex)
	if len(cycles) != 1 || cycles[0].SubscriptionPlan == nil || *cycles[0].SubscriptionPlan != "pro-20x" {
		t.Fatalf("new cycle did not use the refreshed plan: %+v", cycles)
	}
	result, err := service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 1 || result.Items[0].Subscription.Plan != "pro-20x" {
		t.Fatalf("paid subscription analysis = %+v, err = %v", result, err)
	}

	// 人工修正后继续刷新同一个周期，换档证据和账号套餐仍要独立保存。
	if _, err := repository.SetQuotaCyclePlan(ctx, db, authIndex, cycles[0].ID, new("plus")); err != nil {
		t.Fatal(err)
	}
	usage.PlanType = "free"
	usage.RateLimit.SecondaryWindow.UsedPercent = 20
	handler.output.ObservedAt = now
	check("free")
	cycles = loadCodexQuotaCycles(t, db, authIndex)
	if len(cycles) != 1 || cycles[0].SubscriptionPlan == nil || *cycles[0].SubscriptionPlan != "pro-20x" || !cycles[0].SubscriptionPlanMixed {
		t.Fatalf("plan change must preserve and flag the original cycle: %+v", cycles)
	}
	history, err := service.GetCodexQuotaHistory(ctx, quota.CodexQuotaHistoryRequest{AuthIndex: authIndex, Now: now})
	if err != nil || len(history.Cycles) != 1 {
		t.Fatalf("manual history: %+v, %v", history, err)
	}
	plan := history.Cycles[0].SubscriptionPlan
	if !plan.Overridden || !plan.Mixed || plan.Plan == nil || *plan.Plan != "plus" || plan.Automatic == nil || *plan.Automatic != "pro-20x" {
		t.Fatalf("refresh lost manual choice or underlying plan change: %+v", plan)
	}
	result, err = service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 0 {
		t.Fatalf("free subscription should disappear: %+v, err = %v", result, err)
	}
	restored, err := repository.SetQuotaCyclePlan(ctx, db, authIndex, cycles[0].ID, nil)
	if err != nil || restored.Overridden || !restored.Mixed || restored.Plan != nil || restored.Automatic == nil || *restored.Automatic != "pro-20x" {
		t.Fatalf("restore must return to mixed: %+v, %v", restored, err)
	}
}

func subscriptionWeeklyHeader(t *testing.T, auth, provider, plan string, observed, reset time.Time) *quota.UsageHeaderSnapshot {
	t.Helper()
	resetAt := strconv.FormatInt(reset.Unix(), 10)
	headers := http.Header{
		"X-Codex-Secondary-Used-Percent": {"20"}, "X-Codex-Secondary-Window-Minutes": {"10080"},
		"X-Codex-Secondary-Reset-At": {resetAt},
	}
	if plan != "" {
		headers.Set("X-Codex-Plan-Type", plan)
	}
	if provider == "claude" {
		headers = http.Header{"Anthropic-Ratelimit-Unified-7d-Utilization": {"0.2"}, "Anthropic-Ratelimit-Unified-7d-Reset": {resetAt}}
	}
	snapshot, ok := quota.BuildUsageHeaderSnapshot(quota.UsageHeaderSnapshotInput{
		AuthType: "oauth", AuthIndex: auth, Provider: provider, Headers: headers, ObservedAt: observed,
	})
	if !ok {
		t.Fatal("invalid weekly quota header")
	}
	return snapshot
}

func TestSubscriptionQuotaHeadersUseOnlyLocalPlanEvidence(t *testing.T) {
	db := openQuotaTestDB(t)
	now := time.Now().Truncate(time.Second)
	codex, claude := &recordingProviderHandler{}, &recordingProviderHandler{}
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(map[string]quota.ProviderHandler{
		"codex": codex, "claude": claude,
	}))
	cases := []struct {
		auth, provider, header string
		stored, legacy         *string
		want                   string
	}{
		{"upgraded", "codex", " Pro_Max ", new("plus"), new("team"), "pro-50x"},
		{"first-plan", "codex", "Pro", nil, nil, "pro-20x"},
		{"legacy", "codex", "", nil, new("ProLite"), "pro-10x"},
		{"known", "claude", "", new(" MAX-5X "), nil, "max-5x"},
		{"no-codex-plan", "codex", "", nil, nil, ""},
		{"no-claude-plan", "claude", "", nil, new("plus"), ""},
	}
	var snapshots []*quota.UsageHeaderSnapshot
	for _, tc := range cases {
		seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential,
			Identity: tc.auth, Type: tc.provider, SubscriptionPlan: tc.stored, PlanType: tc.legacy})
		snapshots = append(snapshots, subscriptionWeeklyHeader(t, tc.auth, tc.provider, tc.header, now, now.Add(time.Hour)))
	}
	// 同一分钟的后一条 Header 没有套餐，不能抹掉已明确上报的变更。
	snapshots = append(snapshots, subscriptionWeeklyHeader(t, "upgraded", "codex", "", now.Add(time.Second), now.Add(time.Hour)))
	if !service.TryAppendUsageHeaderSnapshots(snapshots) {
		t.Fatal("header enqueue failed")
	}
	service.StopRefreshTasks()
	if len(codex.inputs)+len(claude.inputs) != 0 {
		t.Fatal("a header triggered an upstream quota check")
	}
	for _, tc := range cases {
		var cycle entities.QuotaCycle
		if err := db.Where("auth_index = ?", tc.auth).Take(&cycle).Error; err != nil {
			t.Fatal(err)
		}
		if cycle.SubscriptionPlanMixed || (tc.want == "" && cycle.SubscriptionPlan != nil) ||
			(tc.want != "" && (cycle.SubscriptionPlan == nil || *cycle.SubscriptionPlan != tc.want)) {
			t.Fatalf("%s: wrong plan, want %q: %+v", tc.auth, tc.want, cycle)
		}
		identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(context.Background(), db, tc.auth)
		if err != nil {
			t.Fatal(err)
		}
		if tc.header != "" && (identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != tc.want) {
			t.Fatalf("%s: current plan not persisted, want %q", tc.auth, tc.want)
		}
		if tc.header == "" && tc.stored == nil && identity.SubscriptionPlan != nil {
			t.Fatalf("%s: a planless header wrote an inferred plan", tc.auth)
		}
	}
	// 丢弃内存缓存后也必须能按新的 Codex 套餐统计。
	analysis, err := repository.BuildSubscriptionQuotaAnalysis(context.Background(), db, now.Add(time.Minute), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, account := range analysis.Items {
		if account.DisplayName == "upgraded" && account.Subscription.Plan == "pro-50x" && len(account.Pools) == 1 {
			return
		}
	}
	t.Fatalf("header plan missing after restart: %+v", analysis.Items)
}

func TestSubscriptionQuotaHeaderPreservesBothResetBoundariesAndRejectsLatePlan(t *testing.T) {
	db := openQuotaTestDB(t)
	const auth = "both-windows"
	seedUsageIdentity(t, db, codexHistoryUsageIdentity(auth))
	now := time.Now().Truncate(time.Second)
	send := func(plan string, at, reset time.Time) {
		t.Helper()
		service := newCodexHistoryService(db, nil)
		snapshot := codexUsageHeaderSnapshotWithHeaders(auth, at, http.Header{
			"X-Codex-Plan-Type":            {plan},
			"X-Codex-Primary-Used-Percent": {"20"}, "X-Codex-Primary-Window-Minutes": {"300"},
			"X-Codex-Primary-Reset-At":       {strconv.FormatInt(reset.Unix(), 10)},
			"X-Codex-Secondary-Used-Percent": {"20"}, "X-Codex-Secondary-Window-Minutes": {"10080"},
			"X-Codex-Secondary-Reset-At": {strconv.FormatInt(reset.Unix(), 10)},
		})
		if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{&snapshot}) {
			t.Fatal("header enqueue failed")
		}
		service.StopRefreshTasks()
	}
	firstReset := now.Add(time.Hour)
	send("plus", now.Add(-time.Hour), firstReset)
	// 两个窗口都提前切到新的 reset。即使旧 reset 还未到，也没有在原周期换档。
	send("pro", now, firstReset.Add(2*time.Hour))
	send("team", now.Add(-time.Minute), firstReset)
	identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(context.Background(), db, auth)
	if err != nil || identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != "pro-20x" {
		t.Fatalf("older header replaced a newer plan, err=%v", err)
	}
	cycles := loadCodexQuotaCycles(t, db, auth)
	if len(cycles) != 4 {
		t.Fatalf("expected two independent resets per role: %+v", cycles)
	}
	for _, cycle := range cycles {
		want := "pro-20x"
		if cycle.ResetAt.Equal(firstReset) {
			want = "plus"
		}
		if cycle.SubscriptionPlan == nil || *cycle.SubscriptionPlan != want || cycle.SubscriptionPlanMixed {
			t.Fatalf("wrong plan on %s, reset %s, want %s: %+v", cycle.QuotaKey, cycle.ResetAt, want, cycle)
		}
	}
	// 下一批只有周窗口，既有重放的旧值，也有同套餐的新观测。只有两个当前窗口受影响。
	service := newCodexHistoryService(db, nil)
	late := subscriptionWeeklyHeader(t, auth, "codex", "team", now.Add(-time.Minute), firstReset)
	partial := subscriptionWeeklyHeader(t, auth, "codex", "team", now.Add(time.Minute), firstReset.Add(2*time.Hour))
	if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{late, partial}) {
		t.Fatal("partial header enqueue failed")
	}
	service.StopRefreshTasks()
	identity, err = repository.GetActiveCredentialUsageIdentityByAuthIndex(context.Background(), db, auth)
	if err != nil || identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != "team" {
		t.Fatalf("a replay must not suppress a newer observation of the same plan, err=%v", err)
	}
	for _, cycle := range loadCodexQuotaCycles(t, db, auth) {
		if cycle.SubscriptionPlanMixed != cycle.ResetAt.After(firstReset) {
			t.Fatalf("partial refresh changed a superseded window or missed a current window: %+v", cycle)
		}
	}
}

func TestSubscriptionQuotaTrustedPercentageRetainsHeaderPlanEvidence(t *testing.T) {
	for _, test := range []struct {
		header, active, current string
		mixed                   bool
	}{
		{"plus", "", "plus", false},
		{"plus", "pro", "pro-20x", true},
		{"", "pro", "pro-20x", true},
	} {
		t.Run(test.header+"-to-"+test.current, func(t *testing.T) {
			db := openQuotaTestDB(t)
			const auth = "earlier-header"
			identity := codexHistoryUsageIdentity(auth)
			if test.header == "" {
				// 批次开始时已知 plus，不允许稍后主动查询写入的 pro 反向覆盖早到的 Header。
				identity.SubscriptionPlan = new("plus")
			}
			seedUsageIdentity(t, db, identity)
			now := time.Now().Truncate(time.Second)
			reset := now.Add(time.Hour)
			handler := &recordingProviderHandler{output: quota.ProviderOutput{
				Provider: "codex", ObservedAt: now,
				Result: quota.CodexResult{Usage: &quota.CodexUsagePayload{PlanType: test.active, RateLimit: &quota.CodexRateLimitInfo{
					SecondaryWindow: codexHistoryUsageWindow(10, 604800, reset),
				}}},
			}}
			service := newCodexHistoryService(db, handler)
			t.Cleanup(service.StopRefreshTasks)
			header := subscriptionWeeklyHeader(t, auth, "codex", test.header, now.Add(-time.Minute), reset)
			if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{header}) {
				t.Fatal("header enqueue failed")
			}
			if _, err := service.Check(context.Background(), quota.CheckRequest{AuthIndex: auth, Source: quota.RefreshSourceManual}); err != nil {
				t.Fatal(err)
			}
			service.StopRefreshTasks()
			identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(context.Background(), db, auth)
			if err != nil || identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != test.current {
				t.Fatalf("expected current plan %q, err=%v", test.current, err)
			}
			cycles := loadCodexQuotaCycles(t, db, auth)
			if len(cycles) != 1 || cycles[0].SubscriptionPlan == nil || *cycles[0].SubscriptionPlan != "plus" || cycles[0].SubscriptionPlanMixed != test.mixed {
				t.Fatalf("superseded header plan lost: %+v", cycles)
			}
			segments := loadCodexQuotaSegments(t, db, cycles[0].ID)
			if len(segments) != 1 || segments[0].RemainingPercent != 90 || segments[0].ObservationCount != 1 {
				t.Fatalf("trusted percentage should still win: %+v", segments)
			}
		})
	}
}

func TestSubscriptionQuotaHeaderPlanChangesSurviveCoalescing(t *testing.T) {
	db := openQuotaTestDB(t)
	const auth = "same-percent"
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: auth, Type: "codex"})
	base := time.Now().Truncate(time.Second).Add(-8 * 24 * time.Hour)
	reset := base.Add(6 * 24 * time.Hour)
	service := newCodexHistoryService(db, nil)
	t.Cleanup(service.StopRefreshTasks)
	header := func(plan string, offset time.Duration, end time.Time) *quota.UsageHeaderSnapshot {
		return subscriptionWeeklyHeader(t, auth, "codex", plan, base.Add(offset), end)
	}
	// 观察顺序与入队顺序不同，A → B → A 的中间套餐不能被相同百分比合并掉。
	next := reset.Add(7 * 24 * time.Hour)
	if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{
		header("plus", 0, reset), header("plus", 2*time.Minute, reset), header("pro", time.Minute, reset),
		header("pro-5x", 7*24*time.Hour, next), header("Pro_Lite", 7*24*time.Hour+time.Minute, next),
	}) {
		t.Fatal("header enqueue failed")
	}
	service.StopRefreshTasks()
	cycles := loadCodexQuotaCycles(t, db, auth)
	if len(cycles) != 2 || cycles[0].SubscriptionPlan == nil || *cycles[0].SubscriptionPlan != "plus" || !cycles[0].SubscriptionPlanMixed ||
		cycles[1].SubscriptionPlan == nil || *cycles[1].SubscriptionPlan != "pro-10x" || cycles[1].SubscriptionPlanMixed {
		t.Fatalf("incorrect cycle plans: %+v", cycles)
	}
	if segments := loadCodexQuotaSegments(t, db, cycles[0].ID); len(segments) != 1 || segments[0].ObservationCount != 3 {
		t.Fatalf("a plan change split or lost stable samples: %+v", segments)
	}
}

func TestSubscriptionQuotaPartialHeaderFlagsPendingWeek(t *testing.T) {
	db := openQuotaTestDB(t)
	const auth = "pending-week"
	seedUsageIdentity(t, db, codexHistoryUsageIdentity(auth))
	now := time.Now().Truncate(time.Second)
	weekly := subscriptionWeeklyHeader(t, auth, "codex", "plus", now.Add(-time.Minute), now.Add(time.Hour))
	primary := func(plan string, at time.Time) *quota.UsageHeaderSnapshot {
		snapshot := codexUsageHeaderSnapshotWithHeaders(auth, at, http.Header{
			"X-Codex-Plan-Type": {plan}, "X-Codex-Primary-Used-Percent": {"20"},
			"X-Codex-Primary-Window-Minutes": {"300"}, "X-Codex-Primary-Reset-At": {strconv.FormatInt(now.Add(time.Hour).Unix(), 10)},
		})
		return &snapshot
	}
	service := newCodexHistoryService(db, nil)
	// 周窗口还在同一批队列中，只有短窗口报告了换档和换回。
	if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{
		weekly, primary("pro", now.Add(-time.Second)), primary("plus", now),
	}) {
		t.Fatal("header enqueue failed")
	}
	service.StopRefreshTasks()
	cycles := loadCodexQuotaCycles(t, db, auth)
	if len(cycles) != 2 || !cycles[0].SubscriptionPlanMixed || !cycles[1].SubscriptionPlanMixed {
		t.Fatalf("a plan change should flag both pending windows: %+v", cycles)
	}
}

func TestSubscriptionQuotaHeaderUpgradeKeepsPlanEvidenceWhenRemainingIncreases(t *testing.T) {
	for _, stage := range []string{"new", "persisted"} {
		t.Run(stage, func(t *testing.T) {
			db := openQuotaTestDB(t)
			const auth = "rebound"
			seedUsageIdentity(t, db, codexHistoryUsageIdentity(auth))
			now := time.Now().Truncate(time.Second)
			reset := now.Add(time.Hour)
			flush := func(snapshots ...*quota.UsageHeaderSnapshot) {
				t.Helper()
				service := newCodexHistoryService(db, nil)
				defer service.StopRefreshTasks()
				if !service.TryAppendUsageHeaderSnapshots(snapshots) {
					t.Fatal("header enqueue failed")
				}
			}
			before := subscriptionWeeklyHeader(t, auth, "codex", "plus", now.Add(-time.Minute), reset)
			upgrade := codexUsageHeaderSnapshotWithHeaders(auth, now.Add(-time.Second), http.Header{
				"X-Codex-Plan-Type": {"pro"}, "X-Codex-Secondary-Used-Percent": {"2"},
				"X-Codex-Secondary-Window-Minutes": {"10080"}, "X-Codex-Secondary-Reset-At": {strconv.FormatInt(reset.Unix(), 10)},
			})
			after := subscriptionWeeklyHeader(t, auth, "codex", "plus", now, reset)
			if stage == "persisted" {
				flush(before)
				flush(&upgrade, after)
			} else {
				flush(before, &upgrade, after)
			}
			cycles := loadCodexQuotaCycles(t, db, auth)
			if len(cycles) != 1 || !cycles[0].SubscriptionPlanMixed {
				t.Fatalf("a discarded percentage must not erase a plan switch: %+v", cycles)
			}
			if segments := loadCodexQuotaSegments(t, db, cycles[0].ID); len(segments) != 1 || segments[0].RemainingPercent != 80 || segments[0].ObservationCount != 2 {
				t.Fatalf("a header rebound must still be discarded: %+v", segments)
			}
		})
	}
}

func TestSubscriptionQuotaHeaderRejectsLatePlanBeforeHeartbeat(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := openQuotaTestDB(t)
		const auth = "stable"
		seedUsageIdentity(t, db, codexHistoryUsageIdentity(auth))
		service := newCodexHistoryService(db, nil)
		defer service.StopRefreshTasks()
		timers := newCodexHistoryManualTimers(service, 3)
		now := time.Now()
		send := func(plan string, offset time.Duration) {
			t.Helper()
			header := subscriptionWeeklyHeader(t, auth, "codex", plan, now.Add(offset), now.Add(time.Hour))
			if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{header}) {
				t.Fatal("header enqueue failed")
			}
			waitForCodexQuotaHistoryManualTimer(t, timers).fire <- now
			synctest.Wait()
		}
		send("plus", -2*time.Minute)
		send("pro", 0)
		send("plus", -time.Minute)
		identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(context.Background(), db, auth)
		if err != nil || identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != "pro-20x" {
			t.Fatalf("a late header reverted the plan before the stable percentage was written, err=%v", err)
		}
	})
}

func TestSubscriptionQuotaActiveRefreshUsesObservedPlanAcrossPools(t *testing.T) {
	db := openQuotaTestDB(t)
	now := time.Now().Truncate(time.Second)
	// 模拟可选套餐查询失败时，返回给界面的旧套餐不能用于标记新周期。
	for _, provider := range []string{"claude", "antigravity"} {
		seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential,
			Identity: provider, Type: provider, SubscriptionPlan: new("pro")})
	}
	check := func(provider string, result any, at time.Time, want string) {
		t.Helper()
		handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: provider, Result: result, ObservedAt: at}}
		service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(map[string]quota.ProviderHandler{provider: handler}))
		response, err := service.Check(context.Background(), quota.CheckRequest{AuthIndex: provider, Source: quota.RefreshSourceScheduled})
		service.StopRefreshTasks()
		if err != nil || response.Subscription == nil || response.Subscription.Plan != want || len(handler.inputs) != 1 {
			t.Fatalf("%s expected %s, got %+v, err=%v", provider, want, response, err)
		}
	}
	reset := now.Add(-24 * time.Hour)
	claude := quota.ClaudeResult{Usage: &quota.ClaudeUsagePayload{SevenDay: &quota.ClaudeUsageWindow{
		Utilization: 10, HasUtilization: true, ResetsAt: reset.Format(time.RFC3339),
	}}}
	check("claude", claude, reset.Add(-time.Hour), "pro")
	claude.Profile = &quota.ClaudeProfileResponse{Account: &quota.ClaudeProfileAccount{HasClaudeMax: new(true)},
		Organization: &quota.ClaudeProfileOrganization{RateLimitTier: "default_claude_max_20x"}}
	claude.Usage.SevenDay.ResetsAt = reset.Add(7 * 24 * time.Hour).Format(time.RFC3339)
	check("claude", claude, now, "max-20x")
	var cycles []entities.QuotaCycle
	if err := db.Where("provider = ?", "claude").Order("reset_at").Find(&cycles).Error; err != nil {
		t.Fatal(err)
	}
	if len(cycles) != 2 || cycles[0].SubscriptionPlan != nil || cycles[1].SubscriptionPlan == nil ||
		*cycles[1].SubscriptionPlan != "max-20x" || cycles[1].SubscriptionPlanMixed {
		t.Fatalf("Claude should keep the old week unknown and label the next week: %+v", cycles)
	}

	ag := quota.AntigravityResult{Quota: &quota.AntigravityQuotaPayload{}}
	for _, group := range []string{"Gemini models", "Claude & GPT Models"} {
		ag.Quota.Groups = append(ag.Quota.Groups, quota.AntigravityQuotaGroup{DisplayName: group, Buckets: []quota.AntigravityQuotaBucket{
			{Window: "weekly", RemainingFraction: new(0.8), ResetTime: now.Add(time.Hour).Format(time.RFC3339)},
		}})
	}
	ag.Subscription = &quota.AntigravitySubscriptionPayload{PaidTier: &quota.GeminiCliUserTier{ID: "g1-pro-tier"}}
	check("antigravity", ag, now.Add(-time.Hour), "pro")
	// 套餐是账号级信息。只有 Gemini 池出现在换档响应中，另一个仍在进行的周周期也不能再估值。
	ag.Quota.Groups = ag.Quota.Groups[:1]
	ag.Subscription.PaidTier.ID = "g1-ultra-tier"
	check("antigravity", ag, now.Add(-time.Minute), "ultra")
	ag.Subscription.PaidTier.ID = "g1-pro-tier"
	check("antigravity", ag, now, "pro")
	if err := db.Where("provider = ?", "antigravity").Find(&cycles).Error; err != nil || len(cycles) != 2 {
		t.Fatalf("expected both pools: %+v, err=%v", cycles, err)
	}
	for _, cycle := range cycles {
		if cycle.SubscriptionPlan == nil || *cycle.SubscriptionPlan != "pro" || !cycle.SubscriptionPlanMixed {
			t.Fatalf("lost plan switch in %s: %+v", cycle.QuotaKey, cycle)
		}
	}
}

func TestSubscriptionQuotaAnalysisUsesCompletedCacheOnlyForMissingPlan(t *testing.T) {
	ctx := context.Background()
	db := openQuotaTestDB(t)
	const authIndex = "cached-claude"
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: authIndex, Type: "claude"})
	now := time.Now().Truncate(time.Second)
	if err := repository.WriteCodexMainQuotaObservations(ctx, db, []dto.CodexMainQuotaObservation{{
		Provider: "claude", AuthIndex: authIndex, WindowRole: "secondary", WindowSeconds: 604800,
		ResetAtSource: "absolute", ResetAt: now.Add(24 * time.Hour), RemainingPercent: 80,
		FirstObservedAt: now.Add(-time.Minute), LastObservedAt: now.Add(-time.Minute), ObservationCount: 1,
	}}); err != nil {
		t.Fatal(err)
	}
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(nil))
	task := &quota.RefreshTaskRecord{AuthIndex: authIndex, Status: quota.RefreshTaskStatusRunning, Quota: &quota.CheckResponse{
		Subscription: &quota.SubscriptionInfo{Provider: "claude", Plan: "pro"},
	}}
	setRefreshTask(service, authIndex, task)
	result, err := service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 0 {
		t.Fatalf("running task entered analysis: %+v, err = %v", result, err)
	}
	task.Status = quota.RefreshTaskStatusCompleted
	result, err = service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 1 || result.Items[0].Subscription.Plan != "pro" || len(result.Items[0].Pools) != 0 {
		t.Fatalf("completed cache should supply the current plan without relabeling unmarked history: %+v, err = %v", result, err)
	}
	identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, authIndex)
	if err != nil || identity.SubscriptionPlan != nil {
		t.Fatalf("read-only fallback wrote the plan: %+v, err = %v", identity, err)
	}
}
