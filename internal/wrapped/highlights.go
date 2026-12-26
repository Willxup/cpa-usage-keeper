package wrapped

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"sort"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

// Highlights 来自仍保留的原始请求，Since 是其中最早的一天；没有对应记录的分项为空。
type Highlights struct {
	Since       string       `json:"since"`
	Concurrency *Concurrency `json:"concurrency"`
	Longest     *Longest     `json:"longest"`
	Session     *Session     `json:"session"`
	Clients     *Clients     `json:"clients"`
}

// Concurrency 是同时进行的成功请求数峰值。
type Concurrency struct {
	Peak   int    `json:"peak"`
	PeakAt string `json:"peak_at"`
}

type Longest struct {
	Seconds      float64 `json:"seconds"`
	At           string  `json:"at"`
	Model        string  `json:"model"`
	OutputTokens int64   `json:"output_tokens"`
}

// Session 是请求最多的会话；DailyRequests 只列有请求的日子。
type Session struct {
	Requests      int64   `json:"requests"`
	DailyRequests []int64 `json:"daily_requests"`
}

type Clients struct {
	Since string        `json:"since"`
	Items []ClientUsage `json:"items"`
}

// ClientUsage 的 ID 为空表示识别不出的客户端。
type ClientUsage struct {
	ID       string `json:"id"`
	Requests int64  `json:"requests"`
}

// rawTables 依次为热表与归档表，两者列相同。
var rawTables = []any{&entities.UsageEvent{}, &entities.UsageEventArchive{}}

const localClock = "2006-01-02T15:04:05"

func loadHighlights(ctx context.Context, db *gorm.DB, year int) (Highlights, error) {
	scan := rawScan{year: year, agents: map[string]int64{}}
	for _, table := range rawTables {
		if err := scan.read(ctx, db, table); err != nil {
			return Highlights{}, err
		}
	}
	highlights := Highlights{Concurrency: scan.concurrency(), Longest: scan.longest, Clients: scan.clients()}
	if !scan.first.IsZero() {
		highlights.Since = timeutil.DateOf(scan.first).String()
	}
	var err error
	highlights.Session, err = loadLargestSession(ctx, db, year)
	return highlights, err
}

// rawScan 逐行读取，内存只保留每个成功请求的起止毫秒。
type rawScan struct {
	year         int
	first        time.Time
	firstClient  time.Time
	starts, ends []int64
	longest      *Longest
	agents       map[string]int64
}

func (s *rawScan) read(ctx context.Context, db *gorm.DB, table any) error {
	// 不加时间条件：保留的请求大多属于这一年，走时间索引反而要逐行回表，比顺序读慢。
	rows, err := db.WithContext(ctx).Model(table).
		Select("CAST(timestamp AS TEXT), latency_ms, failed, model, output_tokens, user_agent").Rows()
	if err != nil {
		return fmt.Errorf("read wrapped requests: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var timestamp, model string
		var latency, output int64
		var failed bool
		var agent sql.NullString
		if err := rows.Scan(&timestamp, &latency, &failed, &model, &output, &agent); err != nil {
			return fmt.Errorf("scan wrapped request: %w", err)
		}
		at, err := timeutil.ParseStorageTime(timestamp)
		if err != nil {
			return fmt.Errorf("parse wrapped request time: %w", err)
		}
		if at = timeutil.NormalizeStorageTime(at); at.Year() != s.year {
			continue
		}
		if s.first.IsZero() || at.Before(s.first) {
			s.first = at
		}
		if agent.String != "" {
			s.agents[agent.String]++
			if s.firstClient.IsZero() || at.Before(s.firstClient) {
				s.firstClient = at
			}
		}
		if failed || latency <= 0 {
			continue
		}
		s.starts, s.ends = append(s.starts, at.UnixMilli()), append(s.ends, at.UnixMilli()+latency)
		if seconds := float64(latency) / 1000; s.longest == nil || seconds > s.longest.Seconds {
			s.longest = &Longest{Seconds: seconds, At: at.Format(localClock), Model: model, OutputTokens: output}
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read wrapped requests: %w", err)
	}
	return nil
}

// concurrency 同时推进已排序的起点与终点；同一毫秒先结束再开始，首尾相接不算重叠。
func (s *rawScan) concurrency() *Concurrency {
	if len(s.starts) == 0 {
		return nil
	}
	slices.Sort(s.starts)
	slices.Sort(s.ends)
	peak, peakAt, finished := 0, int64(0), 0
	for started, at := range s.starts {
		for s.ends[finished] <= at {
			finished++
		}
		if running := started + 1 - finished; running > peak {
			peak, peakAt = running, at
		}
	}
	return &Concurrency{Peak: peak, PeakAt: timeutil.NormalizeStorageTime(time.UnixMilli(peakAt)).Format(localClock)}
}

func (s *rawScan) clients() *Clients {
	if len(s.agents) == 0 {
		return nil
	}
	requests := map[string]int64{}
	for agent, count := range s.agents {
		id, _ := helper.UsageClientFromUserAgent(agent)
		requests[id] += count
	}
	clients := &Clients{Since: timeutil.DateOf(s.firstClient).String()}
	for id, count := range requests {
		clients.Items = append(clients.Items, ClientUsage{ID: id, Requests: count})
	}
	sort.Slice(clients.Items, func(i, j int) bool {
		left, right := clients.Items[i], clients.Items[j]
		return left.Requests > right.Requests || left.Requests == right.Requests && left.ID < right.ID
	})
	return clients
}

func loadLargestSession(ctx context.Context, db *gorm.DB, year int) (*Session, error) {
	from, to := yearBounds(year)
	sessions := func(table any) *gorm.DB {
		return db.WithContext(ctx).Model(table).Where("session_id <> '' AND timestamp >= ? AND timestamp < ?", from, to)
	}
	var top []struct {
		SessionID string
		Requests  int64
	}
	err := db.WithContext(ctx).Table("(? UNION ALL ?) AS s",
		sessions(rawTables[0]).Select("session_id, COUNT(*) AS requests").Group("session_id"),
		sessions(rawTables[1]).Select("session_id, COUNT(*) AS requests").Group("session_id")).
		Select("session_id, SUM(requests) AS requests").Group("session_id").Order("requests DESC, session_id").Limit(1).Find(&top).Error
	if err != nil {
		return nil, fmt.Errorf("find largest wrapped session: %w", err)
	}
	if len(top) == 0 {
		return nil, nil
	}
	daily := map[string]int64{}
	session := &Session{}
	for _, table := range rawTables {
		var timestamps []string
		if err := sessions(table).Where("session_id = ?", top[0].SessionID).Pluck("CAST(timestamp AS TEXT)", &timestamps).Error; err != nil {
			return nil, fmt.Errorf("load largest wrapped session: %w", err)
		}
		for _, timestamp := range timestamps {
			at, err := timeutil.ParseStorageTime(timestamp)
			if err != nil {
				return nil, fmt.Errorf("parse wrapped session time: %w", err)
			}
			if at = timeutil.NormalizeStorageTime(at); at.Year() == year {
				daily[timeutil.DateOf(at).String()]++
				session.Requests++
			}
		}
	}
	if session.Requests == 0 {
		return nil, nil
	}
	days := make([]string, 0, len(daily))
	for day := range daily {
		days = append(days, day)
	}
	sort.Strings(days)
	for _, day := range days {
		session.DailyRequests = append(session.DailyRequests, daily[day])
	}
	return session, nil
}
