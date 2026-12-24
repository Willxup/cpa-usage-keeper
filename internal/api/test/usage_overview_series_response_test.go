package test

import (
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"testing"
	"time"

	. "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/entities"
	repositorydto "cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/service"
)

type overviewSeriesJSON struct {
	Buckets       []string   `json:"buckets"`
	Requests      []int64    `json:"requests"`
	Tokens        []int64    `json:"tokens"`
	RPM           []float64  `json:"rpm"`
	TPM           []float64  `json:"tpm"`
	Cost          []float64  `json:"cost"`
	CacheReadRate []*float64 `json:"cache_read_rate"`
}

func TestLongCustomDayOverviewReturnsOnlyDaysWithUsage(t *testing.T) {
	db := openAPITestDatabase(t)

	now := time.Now().In(time.Local)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)
	start := today.AddDate(0, 0, -119)
	rows := make([]entities.UsageOverviewDailyStat, 0, 100)
	storedCost, unavailable := 0.125, int64(0)
	// 120 天里每 6 天留一处空档，仍有 100 个独立的日桶。
	for i := 0; i < 120; i++ {
		if i%6 == 2 {
			continue
		}
		bucket := start.AddDate(0, 0, i)
		rows = append(rows, entities.UsageOverviewDailyStat{
			BucketStart: bucket, APIGroupKey: "provider-a", Model: "model-a",
			RequestCount: 1, SuccessCount: 1, InputTokens: 100, CacheReadTokens: int64(len(rows)), TotalTokens: 100,
			CostUSD: &storedCost, UnavailableCostCount: &unavailable,
		})
	}
	// 每桶缓存率对应其序号；中间一桶仅有输出，缓存率应为 null，区别于首桶的 0%。
	rows[50].InputTokens, rows[50].CacheReadTokens, rows[50].OutputTokens = 0, 0, 100
	if err := db.Create(&rows).Error; err != nil {
		t.Fatalf("seed daily rollups: %v", err)
	}

	query := url.Values{
		"range": {"custom"}, "unit": {"day"},
		"start": {start.Format(time.DateOnly)}, "end": {today.Format(time.DateOnly)},
	}
	router := NewRouter(nil, nil, service.NewUsageService(db, emptyPricingCatalogForTest()), nil, AuthConfig{}, nil, "")
	response := serveAPIGet(router, "/api/v1/usage/overview?"+query.Encode())
	if response.Code != http.StatusOK {
		t.Fatalf("Overview status=%d body=%s", response.Code, response.Body.String())
	}

	var payload struct {
		Usage   repositorydto.StatisticsSnapshot `json:"usage"`
		Summary struct {
			TotalCost     float64 `json:"total_cost"`
			CostAvailable bool    `json:"cost_available"`
		} `json:"summary"`
		Series overviewSeriesJSON `json:"series"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode long Overview response: %v body=%s", err, response.Body.String())
	}
	if payload.Usage.TotalRequests != 100 || payload.Usage.TotalTokens != 10000 {
		t.Fatalf("top totals must use the complete range, got %+v", payload.Usage)
	}
	if !overviewAPICostClose(payload.Summary.TotalCost, 12.5) || !payload.Summary.CostAvailable {
		t.Fatalf("summary must use stored daily fees: %+v", payload.Summary)
	}
	if len(payload.Series.Buckets) != len(rows) {
		t.Fatalf("got %d daily buckets, want %d", len(payload.Series.Buckets), len(rows))
	}
	for name, length := range map[string]int{
		"requests": len(payload.Series.Requests), "tokens": len(payload.Series.Tokens),
		"rpm": len(payload.Series.RPM), "tpm": len(payload.Series.TPM),
		"cost": len(payload.Series.Cost), "cache_read_rate": len(payload.Series.CacheReadRate),
	} {
		if length != len(payload.Series.Buckets) {
			t.Fatalf("%s length=%d, buckets=%d", name, length, len(payload.Series.Buckets))
		}
	}
	for i, row := range rows {
		day := row.BucketStart
		if payload.Series.Buckets[i] != day.Format(time.DateOnly) || payload.Series.Requests[i] != 1 || payload.Series.Tokens[i] != 100 {
			t.Fatalf("day %d: bucket=%s requests=%d tokens=%d", i, payload.Series.Buckets[i], payload.Series.Requests[i], payload.Series.Tokens[i])
		}
		minutes := day.AddDate(0, 0, 1).Sub(day).Minutes()
		if math.Abs(payload.Series.RPM[i]-1/minutes) > 1e-12 || math.Abs(payload.Series.TPM[i]-100/minutes) > 1e-12 {
			t.Fatalf("day %d: rpm=%g tpm=%g", i, payload.Series.RPM[i], payload.Series.TPM[i])
		}
		if !overviewAPICostClose(payload.Series.Cost[i], storedCost) {
			t.Fatalf("day %d: cost=%g, want %g", i, payload.Series.Cost[i], storedCost)
		}
		rate := payload.Series.CacheReadRate[i]
		if row.InputTokens == 0 {
			if rate != nil {
				t.Fatalf("day %d: cache rate=%g, want null", i, *rate)
			}
		} else if rate == nil {
			t.Fatalf("day %d: cache rate=null, want %d", i, i)
		} else if math.Abs(*rate-float64(i)) > 1e-12 {
			t.Fatalf("day %d: cache rate=%g, want %d", i, *rate, i)
		}
	}
}

// overviewAPICostClose 只比较有限金额，使用固定绝对及相对容差容纳正常 float64 求和尾差。
func overviewAPICostClose(got, want float64) bool {
	if math.IsNaN(got) || math.IsInf(got, 0) || math.IsNaN(want) || math.IsInf(want, 0) {
		return false
	}
	return math.Abs(got-want) <= 1e-9+1e-12*math.Max(math.Abs(got), math.Abs(want))
}
