package test

import (
	"context"
	"net/http"
	"reflect"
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
		{"conflict", "codex", " Pro_Max ", new("plus"), new("team"), "plus"},
		{"header-only", "codex", "pro", nil, nil, ""},
		{"legacy", "codex", "free", nil, new("ProLite"), "pro-10x"},
		{"stored", "codex", "", new("Pro"), nil, "pro-20x"},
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
	// 同一批次不同的 Header 套餐不代表换档，正常合并额度采样。
	snapshots = append(snapshots, subscriptionWeeklyHeader(t, "conflict", "codex", "free", now.Add(time.Second), now.Add(time.Hour)))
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
			t.Errorf("%s: wrong cycle plan, want %q: %+v", tc.auth, tc.want, cycle)
		}
		task, err := service.GetRefreshTaskByAuthIndex(t.Context(), tc.auth)
		if err != nil || task.Quota == nil || len(task.Quota.Quota) != 1 {
			t.Fatalf("%s: missing quota cache: %+v, %v", tc.auth, task, err)
		}
		if got := task.Quota.Subscription; (tc.want == "" && got != nil) ||
			(tc.want != "" && (got == nil || got.Provider != tc.provider || got.Plan != tc.want)) {
			t.Errorf("%s: cached subscription = %+v, want %q", tc.auth, got, tc.want)
		}
		identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(t.Context(), db, tc.auth)
		if err != nil || !reflect.DeepEqual(identity.SubscriptionPlan, tc.stored) || !reflect.DeepEqual(identity.PlanType, tc.legacy) {
			t.Errorf("%s: header changed local plan, err=%v", tc.auth, err)
		}
	}
	analysis, err := service.GetSubscriptionQuotaAnalysis(t.Context())
	if err != nil || len(analysis.Items) != 4 {
		t.Fatalf("only accounts with local plans should be valued: %+v, err=%v", analysis.Items, err)
	}
	for _, account := range analysis.Items {
		if len(account.Pools) != 1 {
			t.Errorf("expected one local weekly sample for %s: %+v", account.DisplayName, account.Pools)
		}
	}
}

func TestSubscriptionQuotaActiveRefreshPreservesResetBoundaries(t *testing.T) {
	db := openQuotaTestDB(t)
	const auth = "both-windows"
	seedUsageIdentity(t, db, codexHistoryUsageIdentity(auth))
	now := time.Now().Truncate(time.Second)
	check := func(plan string, at, reset time.Time, both bool) {
		t.Helper()
		windows := &quota.CodexRateLimitInfo{SecondaryWindow: codexHistoryUsageWindow(20, 604800, reset)}
		if both {
			windows.PrimaryWindow = codexHistoryUsageWindow(20, 18000, reset)
		}
		handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: "codex", ObservedAt: at,
			Result: quota.CodexResult{Usage: &quota.CodexUsagePayload{PlanType: plan, RateLimit: windows}}}}
		service := newCodexHistoryService(db, handler)
		defer service.StopRefreshTasks()
		if _, err := service.Check(t.Context(), quota.CheckRequest{AuthIndex: auth, Source: quota.RefreshSourceManual}); err != nil {
			t.Fatal(err)
		}
	}
	firstReset := now.Add(time.Hour)
	nextReset := firstReset.Add(2 * time.Hour)
	check("plus", now.Add(-time.Hour), firstReset, true)
	// 两个窗口都提前切到新的 reset。即使旧 reset 还未到，也没有在原周期换档。
	check("pro", now, nextReset, true)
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
	// 只有周窗口返回，在途的两个窗口均应标为混合，已被新窗口接替的旧周期不受影响。
	check("team", now.Add(time.Minute), nextReset, false)
	for _, cycle := range loadCodexQuotaCycles(t, db, auth) {
		if cycle.SubscriptionPlanMixed != cycle.ResetAt.After(firstReset) {
			t.Fatalf("partial refresh changed a superseded window or missed a current window: %+v", cycle)
		}
	}
}

func TestSubscriptionQuotaRefreshUsesLocalPlanForQueuedHeader(t *testing.T) {
	for _, tc := range []struct {
		name, active, current string
		primaryOnly, mixed    bool
	}{
		{"no-plan", "", "plus", false, false},
		{"same-plan", "plus", "plus", false, false},
		{"upgrade", "pro", "pro-20x", false, true},
		{"upgrade-without-weekly-window", "pro", "pro-20x", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openQuotaTestDB(t)
			const auth = "earlier-header"
			identity := codexHistoryUsageIdentity(auth)
			identity.SubscriptionPlan = new("plus")
			seedUsageIdentity(t, db, identity)
			now := time.Now().Truncate(time.Second)
			reset := now.Add(time.Hour)
			windows := &quota.CodexRateLimitInfo{SecondaryWindow: codexHistoryUsageWindow(10, 604800, reset)}
			if tc.primaryOnly {
				windows = &quota.CodexRateLimitInfo{PrimaryWindow: codexHistoryUsageWindow(10, 18000, reset)}
			}
			handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: "codex", ObservedAt: now,
				Result: quota.CodexResult{Usage: &quota.CodexUsagePayload{PlanType: tc.active, RateLimit: windows}}}}
			service := newCodexHistoryService(db, handler)
			// 本地是 Plus，先到的 Header 声称 Team。主动刷新只能从它自己的观察时间起生效。
			header := subscriptionWeeklyHeader(t, auth, "codex", "team", now.Add(-time.Minute), reset)
			if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{header}) {
				t.Fatal("header enqueue failed")
			}
			_, err := service.Check(t.Context(), quota.CheckRequest{AuthIndex: auth, Source: quota.RefreshSourceManual})
			service.StopRefreshTasks()
			if err != nil {
				t.Fatal(err)
			}
			identity, err = repository.GetActiveCredentialUsageIdentityByAuthIndex(t.Context(), db, auth)
			if err != nil || identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != tc.current {
				t.Fatalf("expected current plan %q, err=%v", tc.current, err)
			}
			var week entities.QuotaCycle
			if err := db.Where("auth_index = ? AND window_seconds = ?", auth, 604800).Take(&week).Error; err != nil {
				t.Fatal(err)
			}
			if week.SubscriptionPlan == nil || *week.SubscriptionPlan != "plus" || week.SubscriptionPlanMixed != tc.mixed {
				t.Fatalf("wrong local plan on queued week: %+v", week)
			}
			remaining := 90
			if tc.primaryOnly {
				remaining = 80
				var short entities.QuotaCycle
				if err := db.Where("auth_index = ? AND window_seconds = ?", auth, 18000).Take(&short).Error; err != nil ||
					short.SubscriptionPlan == nil || *short.SubscriptionPlan != tc.current || short.SubscriptionPlanMixed {
					t.Fatalf("new primary window should use the refreshed plan: %+v, %v", short, err)
				}
			}
			if segments := loadCodexQuotaSegments(t, db, week.ID); len(segments) != 1 || segments[0].RemainingPercent != remaining || segments[0].ObservationCount != 1 {
				t.Fatalf("unexpected weekly quota sample: %+v", segments)
			}
		})
	}
}

func TestSubscriptionQuotaLateHeaderAfterReboundKeepsLocalPlan(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := openQuotaTestDB(t)
		const auth = "rebound"
		identity := codexHistoryUsageIdentity(auth)
		identity.SubscriptionPlan = new("pro-20x")
		seedUsageIdentity(t, db, identity)
		service := newCodexHistoryService(db, nil)
		defer service.StopRefreshTasks()
		timers := newCodexHistoryManualTimers(service, 3)
		now := time.Now()
		send := func(plan, used string, offset time.Duration) {
			t.Helper()
			header := codexUsageHeaderSnapshotWithHeaders(auth, now.Add(offset), http.Header{
				"X-Codex-Plan-Type": {plan}, "X-Codex-Secondary-Used-Percent": {used},
				"X-Codex-Secondary-Window-Minutes": {"10080"}, "X-Codex-Secondary-Reset-At": {strconv.FormatInt(now.Add(time.Hour).Unix(), 10)},
			})
			if !service.TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot{&header}) {
				t.Fatal("header enqueue failed")
			}
			waitForCodexQuotaHistoryManualTimer(t, timers).fire <- now
			synctest.Wait()
		}
		send("pro", "20", -20*time.Minute)
		send("pro", "2", -4*time.Minute)
		send("plus", "21", -5*time.Minute)
		account, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(t.Context(), db, auth)
		if err != nil || account.SubscriptionPlan == nil || *account.SubscriptionPlan != "pro-20x" {
			t.Fatalf("late header reverted the local plan, err=%v", err)
		}
		cycles := loadCodexQuotaCycles(t, db, auth)
		if len(cycles) != 1 || cycles[0].SubscriptionPlanMixed {
			t.Fatalf("header plan changes must not mark a week mixed: %+v", cycles)
		}
		if segments := loadCodexQuotaSegments(t, db, cycles[0].ID); len(segments) != 2 || segments[0].RemainingPercent != 80 || segments[1].RemainingPercent != 79 {
			t.Fatalf("header progress must still ignore the rebound: %+v", segments)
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
