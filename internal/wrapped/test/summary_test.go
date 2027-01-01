package test

import (
	"context"
	"math"
	"path/filepath"
	"testing"
	"time"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/overview"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/wrapped"

	"gorm.io/gorm"
)

func openDatabase(t *testing.T, zone string) *gorm.DB {
	t.Helper()
	location, err := time.LoadLocation(zone)
	if err != nil {
		t.Fatal(err)
	}
	previous := time.Local
	time.Local = location
	db, err := repository.OpenDatabase(config.Config{SQLitePath: filepath.Join(t.TempDir(), "wrapped.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
		time.Local = previous
	})
	return db
}

func create(t *testing.T, db *gorm.DB, value any) {
	t.Helper()
	if err := db.Create(value).Error; err != nil {
		t.Fatal(err)
	}
}

func at(value string) time.Time {
	parsed, err := time.ParseInLocation("2006-01-02 15:04", value, time.Local)
	if err != nil {
		panic(err)
	}
	return parsed
}

func hour(value, model string, requests, tokens int64, cost *float64) *entities.UsageOverviewHourlyStat {
	unpriced := int64(0)
	return &entities.UsageOverviewHourlyStat{
		BucketStart: at(value), APIGroupKey: "deleted-key", Model: model, AuthIndex: value + model,
		RequestCount: requests, TotalTokens: tokens, InputTokens: tokens - 10, OutputTokens: 10, CacheReadTokens: tokens / 2,
		CostUSD: cost, UnavailableCostCount: &unpriced, CreatedAt: at(value), UpdatedAt: at(value),
	}
}

func usd(value float64) *float64 { return &value }

func summaryOf(t *testing.T, db *gorm.DB, year int) wrapped.Summary {
	t.Helper()
	summary, err := wrapped.NewService(db).Summary(context.Background(), year)
	if err != nil {
		t.Fatal(err)
	}
	return summary
}

func TestSummaryCountsOnlyTheRequestedLocalYear(t *testing.T) {
	db := openDatabase(t, "Asia/Shanghai")
	create(t, db, hour("2025-12-31 23:00", "old", 5, 1000, usd(1)))
	create(t, db, hour("2026-01-01 00:00", "a", 1, 100, usd(1)))
	create(t, db, hour("2026-01-02 18:00", "a", 2, 300, usd(2)))
	create(t, db, hour("2026-01-02 18:00", "b", 4, 700, nil))
	create(t, db, hour("2026-01-04 09:00", "b", 1, 50, usd(0.5)))
	create(t, db, hour("2026-02-28 09:00", "a", 1, 60, usd(4)))
	create(t, db, hour("2027-01-01 00:00", "new", 9, 1000, usd(1)))
	// 换过时区的旧行仍按绝对时间归到当前项目时区：UTC 12 月 31 日 20 点是上海的元旦 4 点。
	if err := db.Exec("UPDATE usage_overview_hourly_stats SET bucket_start = ? WHERE model = 'a' AND total_tokens = 100", "2025-12-31T20:00:00Z").Error; err != nil {
		t.Fatal(err)
	}

	got := summaryOf(t, db, 2026)
	if got.From != "2026-01-01" || got.To != "2026-02-28" || got.Days != 59 || got.ActiveDays != 4 || got.StreakDays != 2 {
		t.Fatalf("unexpected range: %+v", got)
	}
	if got.Totals.Requests != 9 || got.Totals.TotalTokens != 1210 || got.Totals.UnpricedRequests != 4 || got.Totals.CostUSD == nil || math.Abs(*got.Totals.CostUSD-7.5) > 1e-9 {
		t.Fatalf("unexpected totals: %+v", got.Totals)
	}
	if got.HourlyRequests[4] != 1 || got.HourlyRequests[18] != 6 || got.HourlyRequests[9] != 2 {
		t.Fatalf("unexpected hours: %v", got.HourlyRequests)
	}
	// 1 月 4 日是周日，2 月 28 日是周六。
	if got.WeekendRequests != 2 {
		t.Fatalf("weekend requests = %d", got.WeekendRequests)
	}
	if len(got.Models) != 2 || got.Models[0].ID != "b" || got.Models[0].FirstDay != "2026-01-02" || got.Models[1].TotalTokens != 460 {
		t.Fatalf("unexpected models: %+v", got.Models)
	}
	if len(got.Months) != 2 || got.Months[0].Month != "2026-01" || math.Abs(got.Months[0].CostUSD-3.5) > 1e-9 || math.Abs(got.Months[1].CostUSD-4) > 1e-9 {
		t.Fatalf("unexpected months: %+v", got.Months)
	}
	want := [][3]int64{{4, 1, 100}, {42, 0, 700}, {42, 1, 300}, {81, 0, 50}, {1401, 1, 60}}
	if len(got.Activity) != len(want) {
		t.Fatalf("activity = %v", got.Activity)
	}
	for i := range want {
		if got.Activity[i] != want[i] {
			t.Fatalf("activity[%d] = %v, want %v", i, got.Activity[i], want[i])
		}
	}
}

func TestSummaryUsesLocalDaysWhenHourlyBucketsCrossMidnight(t *testing.T) {
	// 豪勋爵岛元旦是整小时偏移，年中才有半小时偏移。
	for _, zone := range []string{"Asia/Kolkata", "Asia/Kathmandu", "Australia/Lord_Howe"} {
		t.Run(zone, func(t *testing.T) {
			db := openDatabase(t, zone)
			priced := true
			var events []entities.UsageEvent
			for i, stamp := range []string{"2026-01-01 00:05", "2026-08-01 00:10", "2027-01-01 00:05"} {
				events = append(events, entities.UsageEvent{
					Timestamp: at(stamp), Model: "a", TotalTokens: int64(i+1) * 100, CostUSD: usd(float64(i + 1)), CostAvailable: &priced,
				})
			}
			hours, days, _, err := overview.BuildRows(events)
			if err != nil {
				t.Fatal(err)
			}
			create(t, db, &hours)
			create(t, db, &days)

			// 明细已清理，原有日汇总仍保留全年数值。8 月 1 日是周六。
			got := summaryOf(t, db, 2026)
			if got.From != "2026-01-01" || got.To != "2026-08-01" || got.ActiveDays != 2 || got.WeekendRequests != 1 ||
				got.Totals.TotalTokens != 300 || got.Totals.CostUSD == nil || math.Abs(*got.Totals.CostUSD-3) > 1e-9 {
				t.Fatalf("wrong local dates or totals: %+v", got)
			}
			if got.HourlyRequests != nil || len(got.Months) != 2 || got.Months[1].Month != "2026-08" || len(got.Activity) != 2 || got.Activity[1] != [3]int64{212 * 24, 0, 200} {
				t.Fatalf("hours = %v, months = %v, activity = %v", got.HourlyRequests, got.Months, got.Activity)
			}
		})
	}
}

func TestSummaryWithoutUsageOrPrices(t *testing.T) {
	db := openDatabase(t, "UTC")
	if got := summaryOf(t, db, 2026); got.Days != 0 || got.Models == nil || got.Activity == nil || got.Quota != nil {
		t.Fatalf("empty database: %+v", got)
	}
	create(t, db, hour("2026-05-01 09:00", "a", 3, 100, nil))
	got := summaryOf(t, db, 2026)
	if got.Totals.CostUSD != nil || got.Totals.UnpricedRequests != 3 || got.CacheSavingUSD != 0 {
		t.Fatalf("unpriced usage must not look free: %+v", got.Totals)
	}
}

func TestSummaryFirstUseStaysInsideTheYear(t *testing.T) {
	for _, test := range []struct{ firstUsed, want string }{
		{"2026-04-16 08:00", "2026-04-16"}, {"2025-03-01 08:00", "2026-01-01"}, {"2026-06-01 08:00", "2026-05-01"},
	} {
		db := openDatabase(t, "Asia/Shanghai")
		create(t, db, hour("2026-05-01 09:00", "a", 1, 100, usd(1)))
		first := at(test.firstUsed)
		create(t, db, &entities.UsageIdentity{Name: "x", Identity: "x", AuthTypeName: "x", Type: "x", FirstUsedAt: &first, CreatedAt: first, UpdatedAt: first})
		if got := summaryOf(t, db, 2026).FirstUsed; got != test.want {
			t.Fatalf("first use %s = %s, want %s", test.firstUsed, got, test.want)
		}
	}
}

func TestSummaryFirstUseComparesInstantsAcrossOffsets(t *testing.T) {
	db := openDatabase(t, "Asia/Shanghai")
	create(t, db, hour("2026-05-01 09:00", "a", 1, 100, usd(1)))
	// 文本更小的 UTC 写法其实更晚：4 月 20 日 20 点 UTC 是上海的 21 日 4 点。
	for name, stored := range map[string]string{"utc": "2026-04-20T20:00:00Z", "local": "2026-04-20T23:00:00+08:00"} {
		first := at("2026-04-30 00:00")
		create(t, db, &entities.UsageIdentity{Name: name, Identity: name, AuthTypeName: "x", Type: "x", FirstUsedAt: &first, CreatedAt: first, UpdatedAt: first})
		if err := db.Exec("UPDATE usage_identities SET first_used_at = ? WHERE identity = ?", stored, name).Error; err != nil {
			t.Fatal(err)
		}
	}
	if got := summaryOf(t, db, 2026).FirstUsed; got != "2026-04-20" {
		t.Fatalf("first use = %s", got)
	}
}

func TestSummaryMergesTheRepeatedDaylightSavingHour(t *testing.T) {
	db := openDatabase(t, "America/Los_Angeles")
	first := hour("2026-11-01 00:00", "a", 1, 100, usd(1))
	create(t, db, first)
	for offset := 1; offset <= 3; offset++ {
		row := hour("2026-11-01 00:00", "a", 1, 100, usd(1))
		row.BucketStart, row.AuthIndex = first.BucketStart.Add(time.Duration(offset)*time.Hour), row.AuthIndex+string(rune('0'+offset))
		create(t, db, row)
	}
	got := summaryOf(t, db, 2026)
	if got.Days != 1 || len(got.Activity) != 3 || got.Activity[1] != [3]int64{1, 0, 200} || got.Activity[2] != [3]int64{2, 0, 100} {
		t.Fatalf("activity = %v", got.Activity)
	}
}

func TestSummaryCountsEmptiedQuotaWindows(t *testing.T) {
	db := openDatabase(t, "Asia/Shanghai")
	create(t, db, hour("2026-05-01 09:00", "a", 1, 100, usd(1)))
	cycle := func(started string, window int64, percents map[int]int) {
		start := at(started)
		row := &entities.QuotaCycle{Provider: "codex", AuthIndex: started, QuotaKey: "primary", WindowSeconds: window, ResetAtSource: entities.QuotaResetAtSourceAbsolute,
			WindowStartedAt: start, ResetAt: start.Add(time.Duration(window) * time.Second), FirstObservedAt: start, LastObservedAt: start, CreatedAt: start, UpdatedAt: start}
		create(t, db, row)
		for percent, minute := range percents {
			observed := start.Add(time.Duration(minute) * time.Minute)
			create(t, db, &entities.QuotaPercentSegment{CycleID: row.ID, RemainingPercent: percent, FirstObservedAt: observed, LastObservedAt: observed, ObservationCount: 1, CreatedAt: observed, UpdatedAt: observed})
		}
	}
	cycle("2026-05-01 09:00", 18000, map[int]int{100: 1, 40: 60, 0: 90})
	cycle("2026-05-02 09:00", 18000, map[int]int{80: 1, 30: 9, 0: 14})
	cycle("2026-05-03 09:00", 18000, map[int]int{0: 2})                // 一开始就是空的，不算速度
	cycle("2026-05-04 09:00", 604800, map[int]int{90: 1, 20: 2, 0: 3}) // 周额度不参与 5 小时速度
	cycle("2026-05-05 09:00", 18000, map[int]int{90: 1, 20: 200})      // 没用光
	cycle("2025-12-31 23:00", 18000, map[int]int{90: 1, 20: 2, 0: 3})  // 去年
	quota := summaryOf(t, db, 2026).Quota
	if quota == nil || quota.EmptyCycles != 4 || quota.FastestEmptyMinutes == nil || math.Abs(*quota.FastestEmptyMinutes-14) > 1e-6 {
		t.Fatalf("quota = %+v", quota)
	}
}
