package test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"cpa-usage-keeper/internal/entities"
	. "cpa-usage-keeper/internal/quota"
	"github.com/sirupsen/logrus"
	logrustest "github.com/sirupsen/logrus/hooks/test"
	"gorm.io/gorm"
)

func TestStartAutoRefreshWithNilServiceReturns(t *testing.T) {
	var service *Service
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	if err := service.StartAutoRefresh(ctx); err != nil {
		t.Fatalf("expected nil service auto refresh to return nil, got %v", err)
	}
}

func TestStartAutoRefreshSuppressesSettingsLookupCancellationLog(t *testing.T) {
	db := openQuotaTestDatabase(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	callbackName := "test:cancel_auto_refresh_settings_lookup"
	cancelledDuringLookup := false
	if err := db.Callback().Query().After("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		if cancelledDuringLookup || !statementIncludesSettingKey(tx, "quota.auto_refresh.enabled") {
			return
		}
		cancelledDuringLookup = true
		cancel()
		tx.AddError(context.Canceled)
	}); err != nil {
		t.Fatalf("register query callback returned error: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(callbackName) })
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(nil))
	setAutoRefreshDelay(service, func(context.Context, time.Duration) bool {
		return false
	})
	hook := logrustest.NewGlobal()
	t.Cleanup(func() {
		hook.Reset()
	})

	if err := service.StartAutoRefresh(ctx); err != nil {
		t.Fatalf("StartAutoRefresh returned error: %v", err)
	}

	if !cancelledDuringLookup {
		t.Fatal("expected test hook to cancel the context during settings lookup")
	}
	assertNoAutoRefreshErrorLog(t, hook, "quota auto refresh settings lookup failed")
}

func TestStartAutoRefreshSuppressesRunCancellationLog(t *testing.T) {
	db := openQuotaTestDatabase(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(nil))
	setAutoRefreshDelay(service, func(context.Context, time.Duration) bool {
		cancel()
		return true
	})
	if _, err := service.UpdateAutoRefreshSettings(context.Background(), AutoRefreshSettings{
		Enabled:  true,
		Schedule: &AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 1},
	}); err != nil {
		t.Fatalf("UpdateAutoRefreshSettings returned error: %v", err)
	}
	hook := logrustest.NewGlobal()
	t.Cleanup(func() {
		hook.Reset()
	})

	if err := service.StartAutoRefresh(ctx); err != nil {
		t.Fatalf("StartAutoRefresh returned error: %v", err)
	}

	assertNoAutoRefreshErrorLog(t, hook, "quota auto refresh failed")
}

func TestStartAutoRefreshRunsAfterInitialConfiguredDelay(t *testing.T) {
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	ctx, cancel := context.WithCancel(context.Background())
	called := make(chan struct{}, 1)
	handler := &refreshHandlerStub{
		output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}},
		onCheck: func() {
			select {
			case called <- struct{}{}:
			default:
			}
			cancel()
		},
	}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	service.SetRefreshContext(ctx)
	setRefreshCooldown(service, func(time.Duration) {})
	now := time.Date(2026, 5, 26, 12, 0, 0, 0, time.Local)
	setAutoRefreshNow(service, func() time.Time { return now })
	var delays []time.Duration
	setAutoRefreshDelay(service, func(ctx context.Context, delay time.Duration) bool {
		delays = append(delays, delay)
		now = now.Add(delay)
		return true
	})
	if _, err := service.UpdateAutoRefreshSettings(context.Background(), AutoRefreshSettings{
		Enabled:  true,
		Schedule: &AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 1},
	}); err != nil {
		t.Fatalf("UpdateAutoRefreshSettings returned error: %v", err)
	}
	select {
	case <-autoRefreshSettingsChanged(service):
	default:
	}

	err := service.StartAutoRefresh(ctx)
	service.WaitRefreshTasks()
	if err != nil {
		t.Fatalf("StartAutoRefresh returned error: %v", err)
	}
	select {
	case <-called:
	default:
		t.Fatal("expected scheduler to run refresh after the initial configured delay")
	}
	if len(delays) == 0 || delays[0] != time.Minute {
		t.Fatalf("expected first scheduler delay to be 1m, got %v", delays)
	}
}

func TestStartAutoRefreshStopsWhileDisabled(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := newQuotaServiceWithRegistry(t, openQuotaTestDatabase(t), NewProviderRegistry(nil))
		setAutoRefreshDelay(service, func(context.Context, time.Duration) bool {
			t.Error("disabled scheduler armed a polling timer")
			return false
		})
		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() { done <- service.StartAutoRefresh(ctx) }()
		synctest.Wait()
		cancel()
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	})
}

func TestStartAutoRefreshWakesWhenEnabled(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := openQuotaTestDatabase(t)
		seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", AuthType: entities.UsageIdentityAuthTypeCredential})
		handler := &refreshHandlerStub{
			output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}},
		}
		service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))

		// 虚拟时钟只替代系统休眠定时器，设置保存和调度唤醒走实际路径。
		setAutoRefreshDelay(service, func(ctx context.Context, delay time.Duration) bool {
			select {
			case <-ctx.Done():
				return false
			case <-time.After(delay):
				return true
			}
		})
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		service.SetRefreshContext(ctx)
		go func() {
			if err := service.StartAutoRefresh(ctx); err != nil {
				t.Errorf("StartAutoRefresh: %v", err)
			}
		}()
		synctest.Wait()
		if !lastAutoRefreshRoundAt(service).IsZero() {
			t.Fatal("disabled scheduler started a refresh round")
		}

		if _, err := service.UpdateAutoRefreshSettings(ctx, AutoRefreshSettings{
			Enabled:  true,
			Schedule: &AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 2},
		}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2*time.Minute - time.Second)
		synctest.Wait()
		if got := handler.callCount(); got != 0 {
			t.Fatalf("expected no refresh before the saved schedule, got %d", got)
		}
		time.Sleep(time.Second)
		synctest.Wait()
		if got := handler.callCount(); got != 1 {
			t.Fatalf("expected one scheduled refresh after enabling, got %d", got)
		}
	})
}

func TestStartAutoRefreshWakesWhenSettingsChange(t *testing.T) {
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	called := make(chan struct{}, 1)
	handler := &refreshHandlerStub{
		output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}},
		onCheck: func() {
			select {
			case called <- struct{}{}:
			default:
			}
			cancel()
		},
	}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	service.SetRefreshContext(ctx)
	setRefreshCooldown(service, func(time.Duration) {})
	var nowMu sync.RWMutex
	now := time.Date(2026, 5, 26, 12, 0, 0, 0, time.Local)
	setAutoRefreshNow(service, func() time.Time {
		nowMu.RLock()
		defer nowMu.RUnlock()
		return now
	})
	if _, err := service.UpdateAutoRefreshSettings(context.Background(), AutoRefreshSettings{
		Enabled:  true,
		Schedule: &AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitHour, Value: 24},
	}); err != nil {
		t.Fatalf("UpdateAutoRefreshSettings initial returned error: %v", err)
	}
	select {
	case <-autoRefreshSettingsChanged(service):
	default:
	}
	errCh := make(chan error, 1)
	go func() {
		errCh <- service.StartAutoRefresh(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-errCh:
		case <-time.After(time.Second):
			t.Fatal("expected auto refresh scheduler to exit after cleanup cancel")
		}
		service.WaitRefreshTasks()
	})

	select {
	case <-called:
		t.Fatal("expected long day schedule not to run before settings change")
	case <-time.After(50 * time.Millisecond):
	}
	nowMu.Lock()
	now = time.Date(2026, 5, 26, 23, 59, 59, int(999*time.Millisecond), time.Local)
	nowMu.Unlock()
	if _, err := service.UpdateAutoRefreshSettings(context.Background(), AutoRefreshSettings{
		Enabled:  true,
		Schedule: &AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitDay, Value: 1},
	}); err != nil {
		t.Fatalf("UpdateAutoRefreshSettings shortened returned error: %v", err)
	}

	select {
	case <-called:
	case <-time.After(time.Second):
		t.Fatal("expected settings change to wake scheduler before the old long delay")
	}
}

func TestRunAutoRefreshQueuesOnlyActiveCredentials(t *testing.T) {
	db := openQuotaTestDatabase(t)
	disabled := true
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "  ", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "disabled-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential, Disabled: &disabled})
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "deleted-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential, IsDeleted: true})
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "provider-1", Provider: "openai", Type: "openai", AuthType: entities.UsageIdentityAuthTypeAIProvider})
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "unsupported-1", Provider: "vertex", Type: "vertex", AuthType: entities.UsageIdentityAuthTypeCredential})
	handler := &refreshHandlerStub{output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}}}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	setRefreshCooldown(service, func(time.Duration) {})

	if err := service.RunAutoRefresh(context.Background()); err != nil {
		t.Fatalf("RunAutoRefresh returned error: %v", err)
	}
	waitForRefreshTask(t, service, "auth-1", RefreshTaskStatusCompleted)
	service.WaitRefreshTasks()
	if handler.callCount() != 1 {
		t.Fatalf("expected only active credential to refresh, got %d calls", handler.callCount())
	}
	for _, authIndex := range []string{"disabled-1", "deleted-1", "provider-1", "unsupported-1"} {
		if _, err := service.GetRefreshTaskByAuthIndex(context.Background(), authIndex); !errors.Is(err, ErrTaskNotFound) {
			t.Fatalf("expected %s to stay out of auto refresh queue, got %v", authIndex, err)
		}
	}
	_, hasBlankTask := refreshTasks(service)["  "]
	if hasBlankTask {
		t.Fatal("expected blank identity to stay out of auto refresh queue")
	}
}

func TestRunAutoRefreshRunsWithoutFrontendActivation(t *testing.T) {
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-2", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	handler := &refreshHandlerStub{output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}}}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	setRefreshCooldown(service, func(time.Duration) {})

	if err := service.RunAutoRefresh(context.Background()); err != nil {
		t.Fatalf("RunAutoRefresh returned error: %v", err)
	}
	waitForRefreshTask(t, service, "auth-1", RefreshTaskStatusCompleted)
	waitForRefreshTask(t, service, "auth-2", RefreshTaskStatusCompleted)
	service.WaitRefreshTasks()
	if handler.callCount() != 2 {
		t.Fatalf("expected backend scheduled refresh to refresh all credentials, got %d calls", handler.callCount())
	}
}

func TestRunAutoRefreshStoresAliasDisplayName(t *testing.T) {
	db := openQuotaTestDatabase(t)
	alias := "Friendly Alias"
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Alias: &alias, Name: "Upstream Name", Provider: "claude", Type: "claude", AuthType: entities.UsageIdentityAuthTypeCredential})
	handler := &refreshHandlerStub{output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}}}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	setRefreshCooldown(service, func(time.Duration) {})

	if err := service.RunAutoRefresh(context.Background()); err != nil {
		t.Fatalf("RunAutoRefresh returned error: %v", err)
	}
	waitForRefreshTask(t, service, "auth-1", RefreshTaskStatusCompleted)
	service.WaitRefreshTasks()

	task := refreshTaskRecord(service, "auth-1")
	if task == nil || task.Name != "Friendly Alias" {
		t.Fatalf("expected auto refresh task name to use alias display name, got %+v", task)
	}
}

func TestRunAutoRefreshSkipsWhenPreviousAutoRoundIsActive(t *testing.T) {
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	block := make(chan struct{})
	handler := &refreshHandlerStub{block: block, output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 25}}}}}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	setRefreshCooldown(service, func(time.Duration) {})
	hook := logrustest.NewGlobal()
	t.Cleanup(func() {
		hook.Reset()
	})

	if err := service.RunAutoRefresh(context.Background()); err != nil {
		t.Fatalf("first RunAutoRefresh returned error: %v", err)
	}
	waitForRefreshTask(t, service, "auth-1", RefreshTaskStatusRunning)
	if err := service.RunAutoRefresh(context.Background()); err != nil {
		t.Fatalf("second RunAutoRefresh returned error: %v", err)
	}

	assertAutoRefreshRoundLogs(t, hook, 1, 0)
	close(block)
	waitForRefreshTask(t, service, "auth-1", RefreshTaskStatusCompleted)
	service.WaitRefreshTasks()
	assertAutoRefreshRoundLogs(t, hook, 1, 1)
}

func TestRunAutoRefreshSkipsCachedHTTPFailures(t *testing.T) {
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-1", Provider: "claude", Type: "unknown-type", AuthType: entities.UsageIdentityAuthTypeCredential})
	handler := &refreshHandlerStub{err: ProviderHTTPError{StatusCode: 401, Message: "expired token"}}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	setRefreshCooldown(service, func(time.Duration) {})

	first, err := service.Refresh(context.Background(), RefreshRequest{AuthIndexes: []string{"auth-1"}, Source: RefreshSourceManual})
	if err != nil {
		t.Fatalf("Refresh returned error: %v", err)
	}
	waitForRefreshTask(t, service, first.Tasks[0].AuthIndex, RefreshTaskStatusFailed)
	if handler.callCount() != 1 {
		t.Fatalf("expected one manual provider call, got %d", handler.callCount())
	}
	if err := service.RunAutoRefresh(context.Background()); err != nil {
		t.Fatalf("RunAutoRefresh returned error: %v", err)
	}
	if handler.callCount() != 1 {
		t.Fatalf("expected auto refresh to skip cached 401, got %d calls", handler.callCount())
	}
}

func TestRunAutoRefreshLogsRoundEndWhenIdentityScanFails(t *testing.T) {
	db := openQuotaTestDatabase(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("db.DB returned error: %v", err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close db returned error: %v", err)
	}
	service := newQuotaServiceWithRegistry(t, db, NewProviderRegistry(nil))
	hook := logrustest.NewGlobal()
	t.Cleanup(func() {
		hook.Reset()
	})

	if err := service.RunAutoRefresh(context.Background()); err == nil {
		t.Fatal("expected RunAutoRefresh to return scan error")
	}

	assertAutoRefreshRoundLogs(t, hook, 1, 1)
	lastRoundAt := lastAutoRefreshRoundAt(service)
	lastAttemptAt := lastAutoRefreshAttemptAt(service)
	if !lastRoundAt.IsZero() {
		t.Fatalf("expected failed identity scan not to update last auto refresh round time, got %v", lastRoundAt)
	}
	if lastAttemptAt.IsZero() {
		t.Fatal("expected failed identity scan to record last auto refresh attempt time for backoff")
	}
}

func assertAutoRefreshRoundLogs(t *testing.T, hook *logrustest.Hook, wantStart int, wantEnd int) {
	t.Helper()
	startLogs := 0
	endLogs := 0
	for _, entry := range hook.AllEntries() {
		if entry.Level != logrus.InfoLevel {
			continue
		}
		switch entry.Message {
		case "quota auto refresh round started":
			startLogs++
		case "quota auto refresh round completed":
			endLogs++
		}
	}
	if startLogs != wantStart || endLogs != wantEnd {
		t.Fatalf("expected start=%d end=%d info logs, got start=%d end=%d entries=%+v", wantStart, wantEnd, startLogs, endLogs, hook.AllEntries())
	}
}

func assertNoAutoRefreshErrorLog(t *testing.T, hook *logrustest.Hook, messagePrefix string) {
	t.Helper()
	for _, entry := range hook.AllEntries() {
		if entry.Level == logrus.ErrorLevel && strings.HasPrefix(entry.Message, messagePrefix) {
			t.Fatalf("expected no %q error log, got entries=%+v", messagePrefix, hook.AllEntries())
		}
	}
}

func TestNextAutoRefreshDelayUsesScheduleAndRoundState(t *testing.T) {
	for _, tc := range []struct {
		name                 string
		now                  time.Time
		schedule             AutoRefreshSchedule
		roundAge, attemptAge *time.Duration
		running              bool
		want                 time.Duration
	}{
		{name: "recent round", now: time.Date(2026, 5, 26, 12, 0, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 5}, roundAge: new(4 * time.Minute), want: time.Minute},
		{name: "failed scan", now: time.Date(2026, 5, 26, 12, 0, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 5}, attemptAge: new(4 * time.Minute), want: time.Minute},
		{name: "failed daily scan retries soon", now: time.Date(2026, 5, 26, 10, 30, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitDay, Value: 1}, attemptAge: new(time.Duration(0)), want: time.Minute},
		{name: "running due round", now: time.Date(2026, 5, 26, 12, 0, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 5}, roundAge: new(5 * time.Minute), running: true, want: time.Minute},
		{name: "daily midnight", now: time.Date(2026, 5, 26, 10, 30, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitDay, Value: 1}, want: 13*time.Hour + 30*time.Minute},
		{name: "first 30-day run", now: time.Date(2026, 5, 26, 23, 55, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitDay, Value: 30}, want: 5 * time.Minute},
		{name: "Tuesday midnight", now: time.Date(2026, 5, 25, 10, 30, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitWeek, Value: 2}, want: 13*time.Hour + 30*time.Minute},
		{name: "weekly anchored next Tuesday", now: time.Date(2026, 5, 26, 10, 30, 0, 0, time.Local), schedule: AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitWeek, Value: 2}, roundAge: new(time.Hour), want: 6*24*time.Hour + 13*time.Hour + 30*time.Minute},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := newQuotaServiceWithRegistry(t, nil, NewProviderRegistry(nil))
			if tc.roundAge != nil {
				setLastAutoRefreshRoundAt(service, tc.now.Add(-*tc.roundAge))
			}
			if tc.attemptAge != nil {
				setLastAutoRefreshAttemptAt(service, tc.now.Add(-*tc.attemptAge))
			}
			setAutoRefreshRunning(service, tc.running)
			if delay := nextAutoRefreshDelay(service, AutoRefreshSettings{Enabled: true, Schedule: &tc.schedule}, tc.now); delay != tc.want {
				t.Fatalf("delay=%s, want %s", delay, tc.want)
			}
		})
	}
}

func TestNextAutoRefreshDelaySkipsWhenSettingsDisabledOrEmpty(t *testing.T) {
	service := newQuotaServiceWithRegistry(t, nil, NewProviderRegistry(nil))
	for _, settings := range []AutoRefreshSettings{
		{Enabled: false, Schedule: &AutoRefreshSchedule{Unit: AutoRefreshScheduleUnitMinute, Value: 5}},
		{Enabled: true, Schedule: nil},
	} {
		if delay := nextAutoRefreshDelay(service, settings, time.Date(2026, 5, 26, 12, 0, 0, 0, time.Local)); delay <= 0 {
			t.Fatalf("disabled or empty settings did not wait: %s for %+v", delay, settings)
		}
	}
}

func TestStopRefreshTasksCancelsDefaultRefreshCooldownImmediately(t *testing.T) {
	db := openQuotaTestDatabase(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{Identity: "auth-cooldown", Provider: "claude", Type: "claude", AuthType: entities.UsageIdentityAuthTypeCredential})
	handler := &refreshHandlerStub{
		output: ProviderOutput{Result: ClaudeResult{Usage: &ClaudeUsagePayload{FiveHour: &ClaudeUsageWindow{Utilization: 20}}}},
	}
	// 使用默认（未覆盖）的 ctx-aware cooldown，验证刷新完成后进入 1s 冷却期间 StopRefreshTasks 可立刻返回。
	service := NewServiceWithRegistry(db, NewProviderRegistry(map[string]ProviderHandler{"claude": handler}))
	if _, err := service.Refresh(context.Background(), RefreshRequest{AuthIndexes: []string{"auth-cooldown"}, Source: RefreshSourceManual}); err != nil {
		t.Fatalf("Refresh returned error: %v", err)
	}
	waitForRefreshTask(t, service, "auth-cooldown", RefreshTaskStatusCompleted)

	started := time.Now()
	service.StopRefreshTasks()
	if elapsed := time.Since(started); elapsed > 400*time.Millisecond {
		t.Fatalf("expected StopRefreshTasks to cancel refresh cooldown promptly, took %s", elapsed)
	}
}
