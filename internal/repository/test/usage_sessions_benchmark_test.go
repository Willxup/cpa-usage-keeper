package test

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// 合成容量证明，不读取业务数据库；-benchtime=1x 便于记录首批/续页实际成本。
func BenchmarkUsageSessions(b *testing.B) {
	db, reader, err := repository.OpenDatabasePools(config.Config{SQLitePath: filepath.Join(b.TempDir(), "sessions.db")})
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() {
		if readSQL, poolErr := reader.DB(); poolErr == nil {
			_ = readSQL.Close()
		}
		if writeSQL, poolErr := db.DB(); poolErr == nil {
			_ = writeSQL.Close()
		}
	})
	db = db.Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)})
	anchor := sessionAt("2026-11-11T00:00:00Z")
	for root := 0; root < 3000; root++ {
		api := fmt.Sprint("key-", root%8)
		id := fmt.Sprint("root-", root)
		at := anchor.Add(-time.Duration(root%90)*24*time.Hour - time.Hour)
		events := make([]entities.UsageEvent, 40)
		for i := range events {
			e := sessionEvent(api, id, "", "2026-11-10T00:00:00Z")
			e.Timestamp = at.Add(time.Duration(i) * time.Second)
			if i > 9 {
				e.SessionID = fmt.Sprint(id, "-child-", i%10)
				e.ParentSessionID = &id
			}
			e.Model = fmt.Sprint("model-", i%4)
			e.AuthIndex = fmt.Sprint("identity-", i%5)
			e.InputTokens = 100
			e.TotalTokens = 150
			events[i] = e
		}
		if err = db.Create(&events).Error; err != nil {
			b.Fatal(err)
		}
	}
	// 额外单大根/宽树，验证超过 SELECT IN 批量边界的完整指标。
	for start := 0; start < 10000; start += 200 {
		events := make([]entities.UsageEvent, 200)
		for i := range events {
			id := start + i
			parent := "large-root"
			e := sessionEvent("key-0", parent, "", "2026-11-10T12:00:00Z")
			if id > 0 {
				e.SessionID = fmt.Sprint("large-child-", id)
				e.ParentSessionID = &parent
			}
			e.TotalTokens = 100
			events[i] = e
		}
		if err = db.Create(&events).Error; err != nil {
			b.Fatal(err)
		}
	}
	if err = db.Exec("ANALYZE").Error; err != nil {
		b.Fatal(err)
	}
	for name, query := range map[string]string{
		"children": "SELECT DISTINCT session_id,parent_session_id FROM usage_events WHERE api_group_key='key-0' AND parent_session_id IN ('root-0','root-8') AND id<=130000",
		"members":  "SELECT id,session_id,timestamp FROM usage_events WHERE api_group_key='key-0' AND session_id IN ('root-0','root-8') AND id<=130000",
		"roots": `SELECT DISTINCT api_group_key, session_id,
			CASE WHEN timestamp >= '2026-11-10T00:00:01' AND timestamp < '2026-11-11T00:00:00' AND timestamp LIKE '%Z' THEN NULL ELSE timestamp END
			FROM usage_events WHERE timestamp >= '2026-11-10T00:00:00' AND timestamp < '2026-11-11T00:00:01'
			AND session_id <> '' AND parent_session_id IS NULL AND id <= 130000`,
	} {
		var plans []struct{ Detail string }
		if err := db.Raw("EXPLAIN QUERY PLAN " + query).Scan(&plans).Error; err != nil {
			b.Fatal(err)
		}
		b.Logf("%s plan: %+v", name, plans)
	}
	for _, days := range []int{1, 7, 90} {
		for _, key := range []string{"", "key-0"} {
			label := fmt.Sprintf("%dd/key=%s", days, key)
			b.Run(label, func(b *testing.B) {
				filter := dto.UsageSessionQuery{StartTime: anchor.Add(-time.Duration(days) * 24 * time.Hour), EndTime: anchor, EndExclusive: true, APIGroupKey: key}
				b.ResetTimer()
				for n := 0; n < b.N; n++ {
					start := time.Now()
					page, err := repository.ListUsageSessionsWithFilter(db, filter)
					if err != nil {
						b.Fatal(err)
					}
					b.ReportMetric(float64(time.Since(start).Microseconds())/1000, "first-ms")
					body, _ := json.Marshal(page)
					b.ReportMetric(float64(len(body)), "first-bytes")
					b.ReportMetric(float64(page.TotalCount), "roots")
					if page.HasMore {
						last := page.Sessions[len(page.Sessions)-1]
						next := filter
						next.UpperEventID = page.UpperEventID
						next.AfterTimestamp = &last.LatestActivity
						next.AfterEventID = last.LatestEventID
						start = time.Now()
						if _, err := repository.ListUsageSessionsWithFilter(db, next); err != nil {
							b.Fatal(err)
						}
						b.ReportMetric(float64(time.Since(start).Microseconds())/1000, "next-ms")
					}
				}
			})
		}
	}
	b.Run("90d/concurrent-inserts", func(b *testing.B) {
		stop, done, started := make(chan struct{}), make(chan struct{}), make(chan struct{})
		errors := make(chan error, 1)
		var writes, writeMicros atomic.Int64
		go func() {
			defer close(done)
			for {
				select {
				case <-stop:
					return
				default:
				}
				event := sessionEvent("writer", "write-root", "", "2026-11-11T01:00:00Z")
				start := time.Now()
				err := db.Create(&event).Error
				writeMicros.Add(time.Since(start).Microseconds())
				if writes.Load() == 0 {
					close(started)
				}
				if err != nil {
					errors <- err
					return
				}
				writes.Add(1)
			}
		}()
		<-started
		defer func() {
			close(stop)
			<-done
			if count := writes.Load(); count > 0 {
				b.ReportMetric(float64(count), "inserted")
				b.ReportMetric(float64(writeMicros.Load())/float64(count), "write-us")
			}
			select {
			case err := <-errors:
				b.Fatal(err)
			default:
			}
		}()
		filter := dto.UsageSessionQuery{StartTime: anchor.Add(-90 * 24 * time.Hour), EndTime: anchor, EndExclusive: true}
		b.ResetTimer()
		for n := 0; n < b.N; n++ {
			start := time.Now()
			page, err := repository.ListUsageSessionsWithFilter(db, filter)
			if err != nil {
				b.Fatal(err)
			}
			b.ReportMetric(float64(time.Since(start).Microseconds())/1000, "first-ms")
			if len(page.Sessions) != 10 || page.TotalCount != 3001 {
				b.Fatalf("unexpected concurrent page: %+v", page)
			}
			last := page.Sessions[len(page.Sessions)-1]
			next := filter
			next.UpperEventID = page.UpperEventID
			next.AfterTimestamp = &last.LatestActivity
			next.AfterEventID = last.LatestEventID
			start = time.Now()
			if _, err := repository.ListUsageSessionsWithFilter(db, next); err != nil {
				b.Fatal(err)
			}
			b.ReportMetric(float64(time.Since(start).Microseconds())/1000, "next-ms")
		}
	})
}
