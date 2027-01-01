package repository

import (
	"context"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

// 控制单事务归档规模，兼顾写锁停顿上限与 SQLite 变量预算。
const usageEventArchiveBatchSize = 5000

// ArchiveExpiredUsageEvents 分批把超过 hot 保留线且已完成派生聚合的事件原子移动到冷表。
func ArchiveExpiredUsageEvents(ctx context.Context, db *gorm.DB, now time.Time) (dto.UsageEventArchiveResult, error) {
	if db == nil {
		return dto.UsageEventArchiveResult{}, fmt.Errorf("database is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	result := dto.UsageEventArchiveResult{Status: dto.UsageEventArchiveStatusEmpty}
	// 首个非空候选批次校验一次聚合追平水位并固定 safeMaxID；后续批次只归档 id <= safeMaxID，避免每批重复扫描 EXISTS JOIN。
	var safeMaxID int64
	for {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		archived, nextSafeMaxID, status, err := archiveExpiredUsageEventsBatch(ctx, db, now, safeMaxID)
		if err != nil {
			return result, err
		}
		if nextSafeMaxID > 0 {
			safeMaxID = nextSafeMaxID
		}
		result.Archived += archived
		if status == dto.UsageEventArchiveStatusAggregationLagging {
			result.Status = status
			return result, nil
		}
		if archived == 0 {
			return result, nil
		}
		result.Status = dto.UsageEventArchiveStatusArchived
	}
}

func archiveExpiredUsageEventsBatch(ctx context.Context, db *gorm.DB, now time.Time, safeMaxID int64) (int64, int64, dto.UsageEventArchiveStatus, error) {
	archived := int64(0)
	resolvedSafeMaxID := safeMaxID
	status := dto.UsageEventArchiveStatusEmpty
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// 和归档清理一样按本地日期比较，避免 UTC 零点小数秒在文本排序中被提前归档。
		cutoff := usageEventsArchiveCutoff(now).Format("2006-01-02")
		var ids []int64
		query := tx.Model(&entities.UsageEvent{}).
			Select("id").
			Where("timestamp < ?", cutoff)
		if resolvedSafeMaxID > 0 {
			query = query.Where("id <= ?", resolvedSafeMaxID)
		}
		if err := query.Order("timestamp asc, id asc").
			Limit(usageEventArchiveBatchSize).
			Pluck("id", &ids).Error; err != nil {
			return fmt.Errorf("load usage events archive batch: %w", err)
		}
		if len(ids) == 0 {
			return nil
		}

		// 只有首次确有过期候选时才检查保守门禁，避免没有归档积压时误报水位阻塞，也避免每批重复执行高开销 EXISTS。
		if resolvedSafeMaxID == 0 {
			maxEventID, safe, err := usageEventAggregationsCaughtUp(tx)
			if err != nil {
				return err
			}
			if !safe {
				status = dto.UsageEventArchiveStatusAggregationLagging
				return nil
			}
			resolvedSafeMaxID = maxEventID
		}

		// INSERT SELECT 避免千万级归档在 Go 内存中反序列化完整事件；列清单是 hot/archive 共享契约。
		// 同一事务内 RowsAffected == len(ids) 已确保全部候选完整写入冷表，无需额外 SELECT COUNT(*) 回读校验。
		columns := entities.UsageEventStorageColumns
		insertSQL := fmt.Sprintf("INSERT INTO usage_events_archive (%s) SELECT %s FROM usage_events WHERE id IN ?", columns, columns)
		insertResult := tx.Exec(insertSQL, ids)
		if insertResult.Error != nil {
			return fmt.Errorf("archive usage events: %w", insertResult.Error)
		}
		if insertResult.RowsAffected != int64(len(ids)) {
			return fmt.Errorf("archive usage events: expected %d inserted rows, got %d", len(ids), insertResult.RowsAffected)
		}

		deleteResult := tx.Unscoped().Where("id IN ?", ids).Delete(&entities.UsageEvent{})
		if deleteResult.Error != nil {
			return fmt.Errorf("delete archived usage events from hot table: %w", deleteResult.Error)
		}
		if deleteResult.RowsAffected != int64(len(ids)) {
			return fmt.Errorf("delete archived usage events from hot table: expected %d rows, got %d", len(ids), deleteResult.RowsAffected)
		}
		archived = int64(len(ids))
		status = dto.UsageEventArchiveStatusArchived
		return nil
	})
	if err != nil {
		return 0, resolvedSafeMaxID, status, err
	}
	return archived, resolvedSafeMaxID, status, nil
}

func databaseContext(db *gorm.DB) context.Context {
	if db != nil && db.Statement != nil && db.Statement.Context != nil {
		return db.Statement.Context
	}
	return context.Background()
}

// cleanupUsageEventArchive 按请求时间清理冷表；ID 游标避免每批重复扫描保留记录。
func cleanupUsageEventArchive(db *gorm.DB, now time.Time, retentionDays int) (int64, error) {
	if retentionDays < usageEventsRetentionDays {
		return 0, nil
	}
	local := now.In(time.Local)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.Local)
	// 极大保留值覆盖所有有效历史，避免 AddDate 的整数溢出反向删除数据。
	if retentionDays/366 > day.Year() {
		return 0, nil
	}
	// 存储时间按项目时区归一化；只比较日期，避免 UTC 的 Z 后缀让零点小数秒排在整秒之前。
	cutoff := day.AddDate(0, 0, -retentionDays).Format("2006-01-02")
	var deleted, afterID int64
	for {
		if err := databaseContext(db).Err(); err != nil {
			return deleted, err
		}
		var ids []int64
		err := db.Model(&entities.UsageEventArchive{}).
			Where("id > ? AND timestamp < ?", afterID, cutoff).
			Order("id ASC").Limit(usageEventArchiveBatchSize).Pluck("id", &ids).Error
		if err != nil {
			return deleted, fmt.Errorf("load expired archive batch: %w", err)
		}
		if len(ids) == 0 {
			return deleted, nil
		}
		result := db.Unscoped().Where("id IN ? AND timestamp < ?", ids, cutoff).Delete(&entities.UsageEventArchive{})
		if result.Error != nil {
			return deleted, fmt.Errorf("delete expired archive batch: %w", result.Error)
		}
		deleted += result.RowsAffected
		afterID = ids[len(ids)-1]
	}
}
