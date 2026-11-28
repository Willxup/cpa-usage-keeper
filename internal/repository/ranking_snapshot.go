package repository

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

type RankingItem struct {
	Model            string   `json:"model"`
	TotalTokens      int64    `json:"total_tokens,string"`
	InputTokens      int64    `json:"input_tokens,string"`
	OutputTokens     int64    `json:"output_tokens,string"`
	CacheReadTokens  int64    `json:"cache_read_tokens,string"`
	CacheWriteTokens int64    `json:"cache_write_tokens,string"`
	ReasoningTokens  int64    `json:"reasoning_tokens,string"`
	RequestCount     int64    `json:"request_count,string"`
	SuccessCount     int64    `json:"success_count,string"`
	TTFTAvgMS        *float64 `json:"ttft_avg_ms"`
	TTFTSamples      int64    `json:"ttft_samples,string"`
	LatencyAvgMS     *float64 `json:"latency_avg_ms"`
	LatencySamples   int64    `json:"latency_samples,string"`
}
type RankingSnapshot struct {
	Items  []RankingItem
	Digest string
}
type rankingTotals struct {
	RankingItem
	ttft, latency float64
}

func addPositive(sum, v int64) int64 {
	if v <= 0 {
		return sum
	}
	if v > math.MaxInt64-sum {
		return math.MaxInt64
	}
	return sum + v
}
func rankingModel(model, response string) string {
	name := strings.TrimSpace(model)
	if name == "" || name == "unknown" {
		name = strings.TrimSpace(response)
	}
	name = strings.TrimSpace(name[strings.LastIndexByte(name, '/')+1:])
	if len(name) > 128 || !utf8.ValidString(name) || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return ""
	}
	return name
}

func LoadRankingSnapshot(ctx context.Context, db *gorm.DB, day time.Time) (RankingSnapshot, error) {
	start := day.UTC().Truncate(24 * time.Hour)
	end := start.AddDate(0, 0, 1)
	// TEXT 时间可能混有不同 offset、旧本地格式和非定长小数。先经时间索引限定候选日期，再按真实 instant 精确切日。
	rows, err := db.WithContext(ctx).Model(&entities.UsageEvent{}).Select(`CAST(timestamp AS TEXT), coalesce(model,''), response_model, coalesce(failed,false), generate, ttft_ms, coalesce(latency_ms,0), coalesce(input_tokens,0), coalesce(output_tokens,0), cache_read_tokens, coalesce(cache_creation_tokens,0), coalesce(reasoning_tokens,0), coalesce(total_tokens,0)`).Where("timestamp >= ? AND timestamp < ?", start.AddDate(0, 0, -1).Format(time.DateOnly), end.AddDate(0, 0, 1).Format(time.DateOnly)).Rows()
	if err != nil {
		return RankingSnapshot{}, err
	}
	defer rows.Close()
	groups := map[string]*rankingTotals{}
	for rows.Next() {
		var stamp string
		var e entities.UsageEvent
		if err := rows.Scan(&stamp, &e.Model, &e.ResponseModel, &e.Failed, &e.Generate, &e.TTFTMS, &e.LatencyMS, &e.InputTokens, &e.OutputTokens, &e.CacheReadTokens, &e.CacheCreationTokens, &e.ReasoningTokens, &e.TotalTokens); err != nil {
			return RankingSnapshot{}, err
		}
		ts, err := timeutil.ParseStorageTime(stamp)
		if err != nil {
			return RankingSnapshot{}, err
		}
		if ts.Before(start) || !ts.Before(end) {
			continue
		}
		model := rankingModel(e.Model, e.ResponseModel)
		if model == "" {
			continue
		}
		g := groups[model]
		if g == nil {
			g = &rankingTotals{RankingItem: RankingItem{Model: model}}
			groups[model] = g
		}
		g.RequestCount++
		if !e.Failed {
			g.SuccessCount++
		}
		g.InputTokens = addPositive(g.InputTokens, e.InputTokens)
		g.OutputTokens = addPositive(g.OutputTokens, e.OutputTokens)
		g.TotalTokens = addPositive(g.TotalTokens, e.TotalTokens)
		g.ReasoningTokens = addPositive(g.ReasoningTokens, e.ReasoningTokens)
		g.CacheReadTokens = addPositive(g.CacheReadTokens, e.CacheReadTokens)
		g.CacheWriteTokens = addPositive(g.CacheWriteTokens, e.CacheCreationTokens)
		if !e.Failed && (e.Generate == nil || *e.Generate) {
			if e.TTFTMS != nil && *e.TTFTMS > 0 {
				g.ttft += float64(*e.TTFTMS)
				g.TTFTSamples++
			}
			if e.LatencyMS > 0 {
				g.latency += float64(e.LatencyMS)
				g.LatencySamples++
			}
		}
	}
	if err := rows.Err(); err != nil {
		return RankingSnapshot{}, err
	}
	if err := ctx.Err(); err != nil {
		return RankingSnapshot{}, err
	}
	items := make([]RankingItem, 0, len(groups))
	for _, g := range groups {
		if g.TTFTSamples > 0 {
			x := g.ttft / float64(g.TTFTSamples)
			g.TTFTAvgMS = &x
		}
		if g.LatencySamples > 0 {
			x := g.latency / float64(g.LatencySamples)
			g.LatencyAvgMS = &x
		}
		items = append(items, g.RankingItem)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Model < items[j].Model })
	data, err := json.Marshal(items)
	if err != nil {
		return RankingSnapshot{}, err
	}
	digest := sha256.Sum256(data)
	return RankingSnapshot{items, hex.EncodeToString(digest[:])}, nil
}
