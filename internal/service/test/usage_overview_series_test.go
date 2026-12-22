package test

import (
	"context"
	"math"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/service"
	servicedto "cpa-usage-keeper/internal/service/dto"
)

func TestLongCustomOverviewWithoutFactsReturnsEmptySeries(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.Local)
	end := start.AddDate(0, 0, 120)

	overview, err := provider.GetUsageOverview(context.Background(), servicedto.UsageFilter{
		Range: "custom", CustomUnit: "day", RangeCount: 120,
		StartTime: &start, EndTime: &end, EndExclusive: true,
	})
	if err != nil {
		t.Fatalf("GetUsageOverview returned error: %v", err)
	}
	if len(overview.Series.Buckets) != 0 || len(overview.Series.Requests) != 0 || len(overview.Series.Tokens) != 0 ||
		len(overview.Series.RPM) != 0 || len(overview.Series.TPM) != 0 || len(overview.Series.Cost) != 0 ||
		len(overview.Series.CacheReadRate) != 0 {
		t.Fatalf("expected an empty series for an empty range, got %+v", overview.Series)
	}
}

func TestOverviewSeriesOrdersRepeatedHoursByInstant(t *testing.T) {
	previous := time.Local
	location, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	time.Local = location
	t.Cleanup(func() { time.Local = previous })
	start, _ := time.Parse(time.RFC3339, "2026-10-25T02:00:00+02:00")
	start = start.In(location)
	end := start.Add(5 * time.Hour)
	db := openUsageServiceTestDatabase(t)
	cost, unavailable := 0.0, int64(0)
	// 稀疏的两个同名小时不补出剩余3点，也不能按字符串把后一个小时放到前面。
	for i := 0; i < 2; i++ {
		row := entities.UsageOverviewHourlyStat{BucketStart: start.Add(time.Duration(i) * time.Hour), APIGroupKey: "key", Model: "model", RequestCount: int64(i + 1), TotalTokens: int64((i + 1) * 10), CostUSD: &cost, UnavailableCostCount: &unavailable}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	result, err := provider.GetUsageOverview(context.Background(), servicedto.UsageFilter{Range: "custom", CustomUnit: "hour", RangeCount: 5, StartTime: &start, EndTime: &end, EndExclusive: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Series.Buckets) != 2 {
		t.Fatalf("sparse points changed: %+v", result.Series)
	}
	for i, label := range result.Series.Buckets {
		want := start.Add(time.Duration(i) * time.Hour).Format(time.RFC3339)
		if label != want || result.Series.Tokens[i] != int64((i+1)*10) {
			t.Fatalf("bucket[%d]=%s, want %s", i, label, want)
		}
	}
}

func TestOverviewSeriesKeepsHourlyRatesAcrossFiveDays(t *testing.T) {
	start := time.Date(2026, 3, 6, 0, 0, 0, 0, time.Local)
	end := start.Add(120 * time.Hour)
	db := openUsageServiceTestDatabase(t)
	cost, unavailable := 0.0, int64(0)
	rows := make([]entities.UsageOverviewHourlyStat, 120)
	for i := range rows {
		rows[i] = entities.UsageOverviewHourlyStat{
			BucketStart: start.Add(time.Duration(i) * time.Hour), APIGroupKey: "key", Model: "model",
			RequestCount: int64(i + 1), TotalTokens: int64((i + 1) * 10), CostUSD: &cost, UnavailableCostCount: &unavailable,
		}
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	result, err := provider.GetUsageOverview(context.Background(), servicedto.UsageFilter{
		Range: "5d", StartTime: &start, EndTime: &end, QueryNow: &end,
	})
	if err != nil {
		t.Fatal(err)
	}
	series := result.Series
	if len(series.Buckets) != len(rows) {
		t.Fatalf("got %d hourly buckets, want %d", len(series.Buckets), len(rows))
	}
	for i, row := range rows {
		if series.Buckets[i] != row.BucketStart.Format(time.RFC3339) || series.Requests[i] != row.RequestCount || series.Tokens[i] != row.TotalTokens {
			t.Fatalf("hour %d: bucket=%s requests=%d tokens=%d", i, series.Buckets[i], series.Requests[i], series.Tokens[i])
		}
		if math.Abs(series.RPM[i]-float64(row.RequestCount)/60) > 1e-12 || math.Abs(series.TPM[i]-float64(row.TotalTokens)/60) > 1e-12 {
			t.Fatalf("hour %d: rpm=%g tpm=%g", i, series.RPM[i], series.TPM[i])
		}
	}
}

func TestLongCustomOverviewKeepsSparseDSTDayRates(t *testing.T) {
	location := withUsageServiceLocation(t, "America/Los_Angeles")
	start := time.Date(2026, 3, 7, 0, 0, 0, 0, location)
	end := start.AddDate(0, 0, 120)
	db := openUsageServiceTestDatabase(t)
	cost, unavailable := 0.0, int64(0)
	// 只有夏令时开始当天有用量，该自然日只有 23 小时。
	row := entities.UsageOverviewDailyStat{
		BucketStart: start.AddDate(0, 0, 1), APIGroupKey: "key", Model: "model",
		RequestCount: 60, TotalTokens: 600, CostUSD: &cost, UnavailableCostCount: &unavailable,
	}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	result, err := provider.GetUsageOverview(context.Background(), servicedto.UsageFilter{
		Range: "custom", CustomUnit: "day", RangeCount: 120,
		StartTime: &start, EndTime: &end, EndExclusive: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	series := result.Series
	if len(series.Buckets) != 1 || series.Buckets[0] != "2026-03-08" {
		t.Fatalf("got %d buckets, want only March 8", len(series.Buckets))
	}
	if math.Abs(series.RPM[0]-1.0/23) > 1e-12 || math.Abs(series.TPM[0]-10.0/23) > 1e-12 {
		t.Fatalf("wrong rates for 23-hour day: rpm=%g tpm=%g", series.RPM[0], series.TPM[0])
	}
}
