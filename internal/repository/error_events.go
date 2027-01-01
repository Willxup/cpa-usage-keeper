package repository

import (
	"context"
	"fmt"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

const (
	defaultErrorEventPageSize = 50
	errorEventInsertColumns   = "timestamp, received_at, provider, model, auth_id, auth_index, status_code, body, code, retryable, auth_status, auth_status_message, auth_disabled, auth_unavailable, auth_next_retry_after, auth_quota_exceeded, auth_quota_reason, auth_quota_next_recover_at, auth_quota_backoff_level, auth_model_name, auth_model_status, auth_model_status_message, auth_model_unavailable, auth_model_next_retry_after, auth_model_quota_exceeded, auth_model_quota_reason, auth_model_quota_next_recover_at, auth_model_quota_backoff_level"
	errorEventInsertColCount  = 28
	errorEventInsertRowHolder = "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
)

// ErrorEventCursor 使用错误发生时间和本地主键共同定位下一页，避免相同 timestamp 漏行或重复。
type ErrorEventCursor struct {
	// Timestamp 是上一页末行的 CPA 事件时间。
	Timestamp time.Time
	// ID 是上一页末行的 Keeper 本地主键，用于相同 Timestamp 下的稳定次序。
	ID int64
}

// ErrorEventPage 是单个 Credential 的 Error Events 游标页，不执行无用的 total count 查询。
type ErrorEventPage struct {
	// Events 最多包含请求的 pageSize 行，不包含用于探测下一页的额外行。
	Events []entities.ErrorEvent
	// HasMore 表示查询曾取到第 pageSize+1 行。
	HasMore bool
}

// InsertErrorEvent 将已经完成契约解码的 Error Event 直接写入最终表，不创建 Inbox 或重试状态。
func InsertErrorEvent(ctx context.Context, db *gorm.DB, event *entities.ErrorEvent) error {
	if db == nil {
		return fmt.Errorf("database is nil")
	}
	if event == nil {
		return fmt.Errorf("CPA error event is nil")
	}
	if err := db.WithContext(ctx).Create(event).Error; err != nil {
		return fmt.Errorf("insert CPA error event: %w", err)
	}
	return nil
}

// InsertErrorEventsBatch 在单个事务内按多行参数化 INSERT ... RETURNING id 批量写入 Error Events。
// SQL 兼容 SQLite 3.35+ 与 PostgreSQL。
func InsertErrorEventsBatch(ctx context.Context, db *gorm.DB, events []entities.ErrorEvent) error {
	if db == nil {
		return fmt.Errorf("database is nil")
	}
	if len(events) == 0 {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	batchSize := min(maxRepositoryInsertBatchSize, sqliteVariableLimit/errorEventInsertColCount)
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		txCtx := databaseContext(tx)
		for start := 0; start < len(events); start += batchSize {
			end := min(start+batchSize, len(events))
			batch := events[start:end]
			for index := range batch {
				batch[index].Timestamp = timeutil.NormalizeStorageTime(batch[index].Timestamp)
				batch[index].ReceivedAt = timeutil.NormalizeStorageTime(batch[index].ReceivedAt)
			}
			if err := insertErrorEventsBatchDirect(txCtx, tx.Statement.ConnPool, batch); err != nil {
				return fmt.Errorf("insert CPA error events batch: %w", err)
			}
		}
		return nil
	})
}

func insertErrorEventsBatchDirect(ctx context.Context, conn gorm.ConnPool, batch []entities.ErrorEvent) error {
	var builder strings.Builder
	builder.Grow(len("INSERT INTO error_events () VALUES  RETURNING id") + len(errorEventInsertColumns) + len(batch)*(len(errorEventInsertRowHolder)+1))
	builder.WriteString("INSERT INTO error_events (")
	builder.WriteString(errorEventInsertColumns)
	builder.WriteString(") VALUES ")
	args := make([]any, 0, len(batch)*errorEventInsertColCount)
	for index := range batch {
		if index > 0 {
			builder.WriteByte(',')
		}
		builder.WriteString(errorEventInsertRowHolder)
		event := &batch[index]
		args = append(args,
			timeutil.FormatStorageTime(event.Timestamp),
			timeutil.FormatStorageTime(event.ReceivedAt),
			event.Provider,
			event.Model,
			event.AuthID,
			event.AuthIndex,
			event.StatusCode,
			event.Body,
			event.Code,
			event.Retryable,
			event.AuthStatus,
			event.AuthStatusMessage,
			event.AuthDisabled,
			event.AuthUnavailable,
			formatStorageTimePtr(event.AuthNextRetryAfter),
			event.AuthQuotaExceeded,
			event.AuthQuotaReason,
			formatStorageTimePtr(event.AuthQuotaNextRecoverAt),
			event.AuthQuotaBackoffLevel,
			event.AuthModelName,
			event.AuthModelStatus,
			event.AuthModelStatusMessage,
			event.AuthModelUnavailable,
			formatStorageTimePtr(event.AuthModelNextRetryAfter),
			event.AuthModelQuotaExceeded,
			event.AuthModelQuotaReason,
			formatStorageTimePtr(event.AuthModelQuotaNextRecoverAt),
			event.AuthModelQuotaBackoffLevel,
		)
	}
	builder.WriteString(" RETURNING id")

	rows, err := conn.QueryContext(ctx, builder.String(), args...)
	if err != nil {
		return err
	}
	_, err = scanInsertedIDs(rows, len(batch), func(index int, id int64) {
		batch[index].ID = id
	})
	return err
}

// ListErrorEventsByAuthIndex 按稳定 auth_index 查询详情页，固定使用 timestamp/id 倒序游标。
func ListErrorEventsByAuthIndex(ctx context.Context, db *gorm.DB, authIndex string, cursor *ErrorEventCursor, pageSize int) (ErrorEventPage, error) {
	if db == nil {
		return ErrorEventPage{}, fmt.Errorf("database is nil")
	}
	authIndex = strings.TrimSpace(authIndex)
	if authIndex == "" {
		return ErrorEventPage{}, fmt.Errorf("auth index is required")
	}
	if pageSize <= 0 {
		pageSize = defaultErrorEventPageSize
	}

	query := db.WithContext(ctx).Model(&entities.ErrorEvent{}).Where("auth_index = ?", authIndex)
	if cursor != nil {
		// storageTime serializer 把 time.Time 写成统一文本；游标比较使用同一格式避免驱动隐式转换差异。
		cursorTimestamp := timeutil.FormatStorageTime(cursor.Timestamp)
		query = query.Where(
			"(timestamp < ? OR (timestamp = ? AND id < ?))",
			cursorTimestamp,
			cursorTimestamp,
			cursor.ID,
		)
	}

	// 多取一行只用于判断 has_more；返回前裁掉探测行，不执行 total count。
	var events []entities.ErrorEvent
	if err := query.Order("timestamp DESC, id DESC").Limit(pageSize + 1).Find(&events).Error; err != nil {
		return ErrorEventPage{}, fmt.Errorf("list CPA error events: %w", err)
	}
	hasMore := len(events) > pageSize
	if hasMore {
		events = events[:pageSize]
	}
	return ErrorEventPage{Events: events, HasMore: hasMore}, nil
}
