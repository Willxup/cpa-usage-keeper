package wrapped

import (
	"context"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

const fiveHourWindowSeconds = 5 * 60 * 60

// Quota 统计额度见底的周期数，以及最快用光一个 5 小时窗口的分钟数。
type Quota struct {
	EmptyCycles         int      `json:"empty_cycles"`
	FastestEmptyMinutes *float64 `json:"fastest_empty_minutes"`
}

func loadQuota(ctx context.Context, db *gorm.DB, year int) (*Quota, error) {
	start := time.Date(year, time.January, 1, 0, 0, 0, 0, time.Local)
	var rows []struct {
		WindowSeconds   int64
		WindowStartedAt string
		EmptyAt         string
		Observations    int64
	}
	// 观测少于三档时，可能一开始看到的就是空额度，不能用来算用光的速度。
	err := db.WithContext(ctx).Table("quota_percent_segments AS s").
		Joins("JOIN quota_cycles AS c ON c.id = s.cycle_id").
		Select(`c.window_seconds, CAST(c.window_started_at AS TEXT) AS window_started_at,
			CAST(MIN(CASE WHEN s.remaining_percent = 0 THEN s.first_observed_at END) AS TEXT) AS empty_at, COUNT(*) AS observations`).
		Where("c.window_started_at >= ? AND c.window_started_at < ?", timeutil.FormatSortableStorageTime(start), timeutil.FormatSortableStorageTime(start.AddDate(1, 0, 0))).
		Group("c.id").Having("MIN(s.remaining_percent) = 0").Find(&rows).Error
	if err != nil {
		return nil, fmt.Errorf("load wrapped quota cycles: %w", err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	quota := &Quota{EmptyCycles: len(rows)}
	for _, row := range rows {
		if row.WindowSeconds != fiveHourWindowSeconds || row.Observations < 3 {
			continue
		}
		startedAt, err := timeutil.ParseStorageTime(row.WindowStartedAt)
		if err != nil {
			return nil, fmt.Errorf("parse wrapped quota window: %w", err)
		}
		emptyAt, err := timeutil.ParseStorageTime(row.EmptyAt)
		if err != nil {
			return nil, fmt.Errorf("parse wrapped quota exhaustion: %w", err)
		}
		minutes := emptyAt.Sub(startedAt).Minutes()
		if minutes > 0 && (quota.FastestEmptyMinutes == nil || minutes < *quota.FastestEmptyMinutes) {
			quota.FastestEmptyMinutes = &minutes
		}
	}
	return quota, nil
}
