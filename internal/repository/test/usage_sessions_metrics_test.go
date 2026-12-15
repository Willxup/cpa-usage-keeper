package test

import (
	"fmt"
	"math"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
)

func TestUsageSessionsModelAliasMustDescribeTheWholeGroup(t *testing.T) {
	for _, tc := range []struct{ name, first, second, want string }{
		{"same", "friendly", "friendly", "friendly"},
		{"mixed", "alias-a", "alias-b", ""},
		{"missing", "", "friendly", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openTestDatabase(t)
			root := sessionEvent("a", "root", "", "2026-11-10T00:00:00Z")
			child := sessionEvent("a", "child", "root", "2026-11-10T01:00:00Z")
			root.Model, child.Model = "canonical-model", "canonical-model"
			root.ModelAlias, child.ModelAlias = new(tc.first), new(tc.second)
			upper := insertSessionEvents(t, db, root, child)
			page, err := repository.ListUsageSessionsWithFilter(db, sessionFilter(upper))
			if err != nil {
				t.Fatal(err)
			}
			models := page.Sessions[0].Models
			if len(models) != 1 || models[0].ModelAlias != tc.want || models[0].RecordCount != 2 {
				t.Fatalf("alias must describe all grouped records, models=%+v", models)
			}
		})
	}
}

func TestUsageSessionsMetricsAndComposition(t *testing.T) {
	db := openTestDatabase(t)
	root := sessionEvent("a", "root", "", "2026-11-10T00:00:00Z")
	root.UserAgent = new("pi/1.0")
	root.Model = "z-model"
	root.Source = "old-name"
	root.AuthType = "oauth"
	root.InputTokens = 100
	root.OutputTokens = 20
	root.TotalTokens = 120
	root.CacheReadTokens = 40
	root.CacheCreationTokens = 5
	root.LatencyMS = 0
	root.TTFTMS = new(int64(20))
	root.CostUSD = new(0.25)
	child := sessionEvent("a", "child", "root", "2026-11-12T00:00:00.5Z")
	child.UserAgent = new("claude-cli/1.0")
	child.Model = "a-model"
	child.AuthType = "oauth"
	child.Source = "renamed-same-identity"
	child.InputTokens = 300
	child.OutputTokens = 50
	child.ReasoningTokens = 30
	child.TotalTokens = 350
	child.CacheReadTokens = 60
	child.CacheCreationTokens = 10
	child.LatencyMS = 100
	child.TTFTMS = new(int64(0))
	child.Failed = true
	child.CostUSD = new(0.5)
	old := sessionEvent("a", "root", "", "2026-11-01T00:00:00Z")
	old.AuthIndex = "deleted-2"
	old.Model = "a-model"
	old.InputTokens = 0
	old.TotalTokens = 30
	old.OutputTokens = 30
	old.LatencyMS = -1
	old.TTFTMS = nil
	old.CostAvailable = new(false)
	old.CostUSD = new(0.0)
	lastRoot := sessionEvent("a", "root", "", "2026-11-10T00:00:00.5Z")
	lastRoot.UserAgent = nil
	lastRoot.AuthIndex = "deleted-2"
	lastRoot.Model = "z-model"
	lastRoot.TotalTokens = 0
	lastRoot.LatencyMS = 300
	lastRoot.TTFTMS = new(int64(40))
	upper := insertSessionEvents(t, db, root, child, old, lastRoot)
	// 归档不参与关系或指标；只保留本表中真实可确定的后代。
	if err := db.Create(&entities.UsageEventArchive{SessionID: "root", APIGroupKey: "a", Timestamp: sessionAt("2026-11-10T00:00:00Z"), TotalTokens: 99999}).Error; err != nil {
		t.Fatal(err)
	}
	page, err := repository.ListUsageSessionsWithFilter(db, sessionFilter(upper))
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Sessions) != 1 {
		t.Fatalf("page=%+v", page)
	}
	row := page.Sessions[0]
	m := row.Metrics
	if m.TotalCount != 4 || row.SubagentCount != 1 || m.FailedCount != 1 || m.InputTokens != 400 || m.OutputTokens != 100 || m.ReasoningTokens != 30 || m.TotalTokens != 500 || m.CacheReadTokens != 100 || m.CacheCreationTokens != 15 {
		t.Fatalf("metrics=%+v", m)
	}
	if m.LatencySampleCount != 3 || m.LatencySumMS != 400 || m.TTFTSampleCount != 2 || m.TTFTSumMS != 60 {
		t.Fatalf("samples=%+v", m)
	}
	if math.Abs(m.KnownCostUSD-0.75) > 1e-9 || m.UnpricedCount != 1 {
		t.Fatalf("cost=%+v", m)
	}
	if !row.LatestActivity.Equal(child.Timestamp) || row.RootUserAgent != nil {
		t.Fatalf("latest root UA must not borrow child/older recognized root: %+v", row)
	}
	// 唯一失败的子请求第二个入库，但实际时间最晚，应占据 16 格中的最后 4 格。
	if len(row.HealthBuckets) != 16 {
		t.Fatalf("health buckets=%+v", row.HealthBuckets)
	}
	for i, bucket := range row.HealthBuckets {
		want := dto.UsageSessionHealthBucket{SuccessCount: 1}
		if i >= 12 {
			want = dto.UsageSessionHealthBucket{FailedCount: 1}
		}
		if bucket != want {
			t.Fatalf("health bucket %d=%+v, want %+v", i, bucket, want)
		}
	}
	if len(row.Sources) != 2 || row.Sources[0].TotalTokens != 470 || row.Sources[0].RecordCount != 2 || row.Sources[0].AuthIndex != "credential-1" {
		t.Fatalf("sources=%+v", row.Sources)
	}
	if len(row.Models) != 2 || row.Models[0].Model != "a-model" || row.Models[0].TotalTokens != 380 {
		t.Fatalf("models=%+v", row.Models)
	}
}

func TestUsageSessionsActivitySpansMemberBatches(t *testing.T) {
	db := openTestDatabase(t)
	root := sessionEvent("a", "shared", "", "2026-11-10T12:00:00Z")
	other := sessionEvent("b", "shared", "", "2026-11-10T13:00:00Z")
	insertSessionEvents(t, db, root, other)
	// 同一根的子会话跨越多个查询批次，首末活动都可以在选根窗口外。
	for batch := 0; batch < 5; batch++ {
		children := make([]entities.UsageEvent, 100)
		for i := range children {
			children[i] = sessionEvent("a", fmt.Sprintf("child-%03d", batch*100+i), "shared", "2026-11-10T11:00:00Z")
		}
		insertSessionEvents(t, db, children...)
	}
	first := sessionEvent("a", "child-000", "shared", "2026-11-09T23:59:59.999Z")
	last := sessionEvent("a", "child-499", "shared", "2026-11-11T00:00:00.001Z")
	upper := insertSessionEvents(t, db, first, last)
	insertSessionEvents(t, db, sessionEvent("a", "child-499", "shared", "2026-11-12T00:00:00Z"))

	page, err := repository.ListUsageSessionsWithFilter(db, sessionFilter(upper))
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Sessions) != 2 {
		t.Fatalf("got %d sessions", len(page.Sessions))
	}
	a, b := page.Sessions[0], page.Sessions[1]
	if a.APIGroupKey != "a" || !a.FirstActivity.Equal(first.Timestamp) || !a.LatestActivity.Equal(last.Timestamp) || a.LatestEventID != upper || a.Metrics.TotalCount != 503 {
		t.Fatalf("incomplete activity across member batches: %s %s id=%d count=%d", a.FirstActivity, a.LatestActivity, a.LatestEventID, a.Metrics.TotalCount)
	}
	if b.APIGroupKey != "b" || !b.FirstActivity.Equal(other.Timestamp) || !b.LatestActivity.Equal(other.Timestamp) || b.Metrics.TotalCount != 1 {
		t.Fatal("same session ID under a different API key must stay isolated")
	}
}

func TestUsageSessionsRealTimeOrderingAndPagination(t *testing.T) {
	db := openTestDatabase(t)
	var events []entities.UsageEvent
	for i := 0; i < 25; i++ {
		e := sessionEvent("a", fmt.Sprintf("root-%02d", i), "", "2026-11-10T00:00:00Z")
		e.Timestamp = e.Timestamp.Add(time.Duration(i) * time.Second)
		events = append(events, e)
	}
	// 真实最新活动属于子节点，不是根，也不是整组最大的 event ID。
	events = append(events, sessionEvent("a", "child", "root-00", "2026-11-15T00:00:00.5Z"), sessionEvent("a", "child", "root-01", "2026-11-15T00:00:00Z"))
	// 不同根下同名子会话是矛盾数据；测试排序时使用独立身份。
	events[len(events)-1].SessionID = "child-1"
	upper := insertSessionEvents(t, db, events...)
	f := sessionFilter(upper)
	f.UpperEventID = 0
	page, err := repository.ListUsageSessionsWithFilter(db, f)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Sessions) != 10 || !page.HasMore || page.TotalCount != 25 || page.Sessions[0].RootSessionID != "root-00" || page.Sessions[1].RootSessionID != "root-01" {
		t.Fatalf("page=%+v", page)
	}
	insertSessionEvents(t, db, sessionEvent("a", "late", "", "2026-11-10T10:00:00Z"), sessionEvent("a", "child-late", "root-02", "2026-11-16T00:00:00Z"))
	seen := map[string]bool{}
	batches := []int{}
	for {
		batches = append(batches, len(page.Sessions))
		for _, row := range page.Sessions {
			if seen[row.RootSessionID] {
				t.Fatalf("duplicate %s", row.RootSessionID)
			}
			seen[row.RootSessionID] = true
			if row.Metrics.TotalCount < 1 || len(row.Sources) == 0 || len(row.Models) == 0 {
				t.Fatalf("incomplete row=%+v", row)
			}
		}
		if !page.HasMore {
			break
		}
		last := page.Sessions[len(page.Sessions)-1]
		f.UpperEventID = page.UpperEventID
		f.AfterTimestamp = &last.LatestActivity
		f.AfterEventID = last.LatestEventID
		page, err = repository.ListUsageSessionsWithFilter(db, f)
		if err != nil {
			t.Fatal(err)
		}
	}
	if len(seen) != 25 || fmt.Sprint(batches) != "[10 10 5]" {
		t.Fatalf("seen=%d batches=%v", len(seen), batches)
	}
}

func TestUsageSessionsRejectInvalidPersistedCost(t *testing.T) {
	for _, field := range []string{"cost_usd", "cost_available"} {
		t.Run(field, func(t *testing.T) {
			db := openTestDatabase(t)
			upper := insertSessionEvents(t, db, sessionEvent("a", "root", "", "2026-11-10T00:00:00Z"))
			if err := db.Model(&entities.UsageEvent{}).Where("id=?", upper).UpdateColumn(field, nil).Error; err != nil {
				t.Fatal(err)
			}
			if _, err := repository.ListUsageSessionsWithFilter(db, sessionFilter(upper)); err == nil {
				t.Fatal("expected persisted cost error")
			}
		})
	}
}

func TestUsageSessionsDSTRealTime(t *testing.T) {
	withRepositoryTestLocation(t, "America/Los_Angeles")
	db := openTestDatabase(t)
	upper := insertSessionEvents(t, db, sessionEvent("a", "early", "", "2026-11-01T01:45:00-07:00"), sessionEvent("a", "late", "", "2026-11-01T01:15:00-08:00"))
	f := dto.UsageSessionQuery{StartTime: sessionAt("2026-11-01T01:00:00-07:00"), EndTime: sessionAt("2026-11-01T02:00:00-08:00"), EndExclusive: true, UpperEventID: upper}
	page, err := repository.ListUsageSessionsWithFilter(db, f)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Sessions) != 2 || page.Sessions[0].RootSessionID != "late" {
		t.Fatalf("DST order=%+v", page)
	}
}
