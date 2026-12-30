package repository

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

// HasProcessableRedisUsageInbox 只判断是否存在需要前台优先处理的 inbox 行。
func HasProcessableRedisUsageInbox(ctx context.Context, db *gorm.DB) (bool, error) {
	// nil 数据库无法执行 inbox 优先级检查。
	if db == nil {
		return false, fmt.Errorf("database is nil")
	}
	// marker 只承接一行常量，不读取 raw_message 等大字段。
	var marker int
	// pending 和 process_failed 与实际 process runner 的可处理集合保持一致。
	err := db.WithContext(ctx).
		Model(&entities.RedisUsageInbox{}).
		Select("1").
		Where("status = ? OR status = ?", RedisUsageInboxStatusPending, RedisUsageInboxStatusProcessFailed).
		Limit(1).
		Scan(&marker).Error
	// 查询失败时 runner 不得猜测 inbox 为空。
	if err != nil {
		return false, fmt.Errorf("check processable redis usage inbox: %w", err)
	}
	// 读到常量 1 表示前台仍有可处理行，聚合必须立即让路。
	return marker == 1, nil
}

const redisUsageInboxProcessingColumns = "id, source, raw_message, status, attempt_count, usage_event_key, popped_at"

const (
	RedisUsageInboxStatusPending       = "pending"
	RedisUsageInboxStatusProcessed     = "processed"
	RedisUsageInboxStatusDecodeFailed  = "decode_failed"
	RedisUsageInboxStatusProcessFailed = "process_failed"
	RedisUsageInboxStatusDiscarded     = "discarded"
	// RedisUsageInboxSourceUnknown 表示历史或异常写入路径无法可靠还原真实来源。
	RedisUsageInboxSourceUnknown = "unknown"

	redisUsageInboxMaxErrorLength     = 1024
	redisUsageInboxMaxProcessAttempts = 5
	// 每行 CASE 映射占 2 个变量，WHERE IN 再占 1 个；900 行约 2700 个变量，远低于 16000 变量预算。
	redisUsageInboxProcessedBatchSize = 900
	// 单批清理 5000 行，避免大积压清理长期持有唯一 writer 写锁。
	redisUsageInboxCleanupBatchSize = 5000
	redisUsageInboxInsertColumns    = "source, message_hash, raw_message, status, attempt_count, last_error, usage_event_key, popped_at, processed_at, created_at, updated_at"
	redisUsageInboxInsertColCount   = 11
	redisUsageInboxInsertRowHolder  = "(?,?,?,?,?,?,?,?,?,?,?)"
)

// RedisUsageInboxProcessedUpdate 保存单条 inbox 与最终 usage event 的稳定映射。
type RedisUsageInboxProcessedUpdate struct {
	ID       int64
	EventKey string
}

// RedisUsageInboxFailedUpdate 保存单条 inbox 的批量失败状态更新输入。
type RedisUsageInboxFailedUpdate struct {
	ID  int64
	Err error
}

func InsertRedisUsageInboxRawMessages(db *gorm.DB, source string, messages []string, poppedAt time.Time) ([]entities.RedisUsageInbox, error) {
	// inputs 统一走结构化 DTO，避免 raw message 快捷入口和测试入口出现两套入库逻辑。
	inputs := make([]dto.RedisInboxInsert, 0, len(messages))
	for _, message := range messages {
		// source 原样传给标准入口，真正的 trim/兜底只在一个地方完成。
		inputs = append(inputs, dto.RedisInboxInsert{Source: source, RawMessage: message, PoppedAt: poppedAt})
	}
	// InsertRedisUsageInboxMessages 是唯一实际批量写入入口。
	return InsertRedisUsageInboxMessages(db, inputs)
}

func InsertRedisUsageInboxMessages(db *gorm.DB, inputs []dto.RedisInboxInsert) ([]entities.RedisUsageInbox, error) {
	if len(inputs) == 0 {
		return nil, nil
	}

	batchNow := timeutil.NormalizeStorageTime(time.Now())
	rows := make([]entities.RedisUsageInbox, 0, len(inputs))
	// 先把 Redis 原始消息转换成 inbox 行，后续落库只处理标准化后的模型数据。
	for _, input := range inputs {
		hash := sha256.Sum256([]byte(input.RawMessage))
		rows = append(rows, entities.RedisUsageInbox{
			Source:       redisUsageInboxSource(input.Source),
			MessageHash:  hex.EncodeToString(hash[:]),
			RawMessage:   input.RawMessage,
			Status:       RedisUsageInboxStatusPending,
			AttemptCount: 0,
			PoppedAt:     timeutil.NormalizeStorageTime(input.PoppedAt),
			CreatedAt:    batchNow,
			UpdatedAt:    batchNow,
		})
	}

	batchSize := min(maxRepositoryInsertBatchSize, sqliteVariableLimit/redisUsageInboxInsertColCount)
	if err := db.Transaction(func(tx *gorm.DB) error {
		ctx := databaseContext(tx)
		// 使用标准多行 INSERT ... RETURNING id（SQLite 3.35+ / PostgreSQL），避开 GORM 逐行反射。
		for start := 0; start < len(rows); start += batchSize {
			end := min(start+batchSize, len(rows))
			if err := insertRedisUsageInboxBatchDirect(ctx, tx.Statement.ConnPool, rows[start:end]); err != nil {
				return fmt.Errorf("insert redis usage inbox batch [%d:%d]: %w", start, end, err)
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return rows, nil
}

func insertRedisUsageInboxBatchDirect(ctx context.Context, conn gorm.ConnPool, batch []entities.RedisUsageInbox) error {
	var builder strings.Builder
	builder.Grow(len("INSERT INTO redis_usage_inboxes () VALUES  RETURNING id") + len(redisUsageInboxInsertColumns) + len(batch)*(len(redisUsageInboxInsertRowHolder)+1))
	builder.WriteString("INSERT INTO redis_usage_inboxes (")
	builder.WriteString(redisUsageInboxInsertColumns)
	builder.WriteString(") VALUES ")
	args := make([]any, 0, len(batch)*redisUsageInboxInsertColCount)
	for index := range batch {
		if index > 0 {
			builder.WriteByte(',')
		}
		builder.WriteString(redisUsageInboxInsertRowHolder)
		row := &batch[index]
		args = append(args,
			row.Source,
			row.MessageHash,
			row.RawMessage,
			row.Status,
			row.AttemptCount,
			row.LastError,
			row.UsageEventKey,
			timeutil.FormatStorageTime(row.PoppedAt),
			formatStorageTimePtr(row.ProcessedAt),
			timeutil.FormatStorageTime(row.CreatedAt),
			timeutil.FormatStorageTime(row.UpdatedAt),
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

func redisUsageInboxSource(value string) string {
	// 统一去掉配置或调用方传入来源名两端空白，避免同一来源出现多个字符串形态。
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		// 空来源不能写入非空列，也不能伪造成某个真实拉取方式。
		return RedisUsageInboxSourceUnknown
	}
	// 非空来源保持调用方完整语义，例如 redis_subscribe:usage 或 redis_pull:queue。
	return trimmed
}

func MarkRedisUsageInboxProcessed(db *gorm.DB, id int64, eventKey string, processedAt time.Time) error {
	nowFormatted := timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now()))
	return db.Clauses(dbresolver.Write).Exec(
		`UPDATE redis_usage_inboxes
		 SET status = ?, usage_event_key = ?, processed_at = ?, last_error = '', updated_at = ?
		 WHERE id = ?`,
		RedisUsageInboxStatusProcessed,
		eventKey,
		timeutil.FormatStorageTime(processedAt),
		nowFormatted,
		id,
	).Error
}

// MarkRedisUsageInboxProcessedBatch 分批更新 processed 状态，同时保持每个 inbox ID 对应自己的 event key。
func MarkRedisUsageInboxProcessedBatch(db *gorm.DB, updates []RedisUsageInboxProcessedUpdate, processedAt time.Time) error {
	if len(updates) == 0 {
		return nil
	}
	processedAtFormatted := timeutil.FormatStorageTime(processedAt)
	updatedAtFormatted := timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now()))
	writeDB := db.Clauses(dbresolver.Write)
	for start := 0; start < len(updates); start += redisUsageInboxProcessedBatchSize {
		end := min(start+redisUsageInboxProcessedBatchSize, len(updates))
		batch := updates[start:end]
		args := make([]any, 0, len(batch)*3+3)
		var sqlBuilder strings.Builder
		sqlBuilder.Grow(160 + len(batch)*20)
		sqlBuilder.WriteString("UPDATE redis_usage_inboxes SET status = ?, usage_event_key = CASE id")
		args = append(args, RedisUsageInboxStatusProcessed)
		for _, update := range batch {
			sqlBuilder.WriteString(" WHEN ? THEN ?")
			args = append(args, update.ID, update.EventKey)
		}
		sqlBuilder.WriteString(" ELSE usage_event_key END, processed_at = ?, last_error = '', updated_at = ? WHERE id IN (")
		args = append(args, processedAtFormatted, updatedAtFormatted)
		for index, update := range batch {
			if index > 0 {
				sqlBuilder.WriteByte(',')
			}
			sqlBuilder.WriteByte('?')
			args = append(args, update.ID)
		}
		sqlBuilder.WriteByte(')')

		// 直接在已开启的事务连接上调用 ExecContext 绕过 GORM clause.Expr.Build（同时保留 Info 级日志可观测性）。
		querySQL := sqlBuilder.String()
		if txConn, ok := writeDB.Statement.ConnPool.(gorm.TxCommitter); ok && txConn != nil && !hasCustomGORMCallbacks(writeDB.Callback().Raw()) {
			startedAt := time.Now()
			res, err := writeDB.Statement.ConnPool.ExecContext(databaseContext(writeDB), querySQL, args...)
			var affected int64
			if err == nil && res != nil {
				affected, _ = res.RowsAffected()
			}
			if writeDB.Logger != nil {
				writeDB.Logger.Trace(databaseContext(writeDB), startedAt, func() (string, int64) {
					return querySQL, affected
				}, err)
			}
			if err != nil {
				return fmt.Errorf("mark redis usage inbox processed batch [%d:%d]: %w", start, end, err)
			}
			continue
		}
		result := writeDB.Exec(querySQL, args...)
		if result.Error != nil {
			return fmt.Errorf("mark redis usage inbox processed batch [%d:%d]: %w", start, end, result.Error)
		}
	}
	return nil
}

// MarkRedisUsageInboxProcessFailedBatch 批量记录处理失败的 inbox 行，超出最大重试次数时标记 discarded。
func MarkRedisUsageInboxProcessFailedBatch(db *gorm.DB, updates []RedisUsageInboxFailedUpdate) error {
	if db == nil {
		return fmt.Errorf("database is nil")
	}
	if len(updates) == 0 {
		return nil
	}
	updatedAtFormatted := timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now()))
	writeDB := db.Clauses(dbresolver.Write)
	for start := 0; start < len(updates); start += redisUsageInboxProcessedBatchSize {
		end := min(start+redisUsageInboxProcessedBatchSize, len(updates))
		batch := updates[start:end]
		args := make([]any, 0, len(batch)*3+4)
		var sqlBuilder strings.Builder
		sqlBuilder.Grow(220 + len(batch)*20)
		sqlBuilder.WriteString("UPDATE redis_usage_inboxes SET status = CASE WHEN attempt_count + 1 >= ? THEN ? ELSE ? END, attempt_count = attempt_count + 1, last_error = CASE id")
		args = append(args, redisUsageInboxMaxProcessAttempts, RedisUsageInboxStatusDiscarded, RedisUsageInboxStatusProcessFailed)
		for _, update := range batch {
			sqlBuilder.WriteString(" WHEN ? THEN ?")
			args = append(args, update.ID, boundedRedisUsageInboxError(update.Err))
		}
		sqlBuilder.WriteString(" ELSE last_error END, updated_at = ? WHERE id IN (")
		args = append(args, updatedAtFormatted)
		for index, update := range batch {
			if index > 0 {
				sqlBuilder.WriteByte(',')
			}
			sqlBuilder.WriteByte('?')
			args = append(args, update.ID)
		}
		sqlBuilder.WriteByte(')')

		result := writeDB.Exec(sqlBuilder.String(), args...)
		if result.Error != nil {
			return fmt.Errorf("mark redis usage inbox process failed batch [%d:%d]: %w", start, end, result.Error)
		}
	}
	return nil
}

func MarkRedisUsageInboxDecodeFailed(db *gorm.DB, id int64, decodeErr error) error {
	return markRedisUsageInboxFailed(db, id, RedisUsageInboxStatusDecodeFailed, decodeErr)
}

func MarkRedisUsageInboxProcessFailed(db *gorm.DB, id int64, processErr error) error {
	// 使用 Table 避免 GORM Model+map 触发 jinzhu/now 解析，同时保留 GORM Update 回调契约。
	return db.Table("redis_usage_inboxes").Where("id = ?", id).Updates(map[string]any{
		"status": gorm.Expr(
			"CASE WHEN attempt_count + ? >= ? THEN ? ELSE ? END",
			1,
			redisUsageInboxMaxProcessAttempts,
			RedisUsageInboxStatusDiscarded,
			RedisUsageInboxStatusProcessFailed,
		),
		"attempt_count": gorm.Expr("attempt_count + ?", 1),
		"last_error":    boundedRedisUsageInboxError(processErr),
		"updated_at":    timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
	}).Error
}

// ListProcessableRedisUsageInbox 返回待处理和可重试的数据，不返回已解码失败或已丢弃的数据。
func ListProcessableRedisUsageInbox(db *gorm.DB, limit int) ([]entities.RedisUsageInbox, error) {
	query := db.Select(redisUsageInboxProcessingColumns).Where("status = ? OR status = ?", RedisUsageInboxStatusPending, RedisUsageInboxStatusProcessFailed).Order("id asc")
	if limit > 0 {
		query = query.Limit(limit)
	}
	var rows []entities.RedisUsageInbox
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func ListPendingRedisUsageInbox(db *gorm.DB, limit int) ([]entities.RedisUsageInbox, error) {
	query := db.Select(redisUsageInboxProcessingColumns).Where("status = ?", RedisUsageInboxStatusPending).Order("id asc")
	if limit > 0 {
		query = query.Limit(limit)
	}
	var rows []entities.RedisUsageInbox
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// CleanupRedisUsageInbox 分批清理已完成和失败的 Redis inbox 原始消息，pending 数据永远不在这里删除。
// processed 保留到下一个本地日开始后才清理；decode_failed/process_failed/discarded 保留 7 天便于排查。
func CleanupRedisUsageInbox(db *gorm.DB, now time.Time) (dto.RedisUsageInboxCleanupResult, error) {
	localNow := now.In(time.Local)
	localDayStart := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, time.Local)
	processedCutoff := timeutil.FormatStorageTime(localDayStart)
	failedCutoff := timeutil.FormatStorageTime(now.AddDate(0, 0, -7))
	result := dto.RedisUsageInboxCleanupResult{}

	processedDeleted, err := deleteRedisUsageInboxInChunks(db, func(query *gorm.DB) *gorm.DB {
		return query.Where("status = ? AND processed_at IS NOT NULL AND processed_at < ?", RedisUsageInboxStatusProcessed, processedCutoff)
	})
	result.ProcessedDeleted = processedDeleted
	if err != nil {
		return result, err
	}

	failedStatuses := []string{RedisUsageInboxStatusDecodeFailed, RedisUsageInboxStatusProcessFailed, RedisUsageInboxStatusDiscarded}
	failedDeleted, err := deleteRedisUsageInboxInChunks(db, func(query *gorm.DB) *gorm.DB {
		return query.Where("status IN ? AND updated_at < ?", failedStatuses, failedCutoff)
	})
	result.FailedDeleted = failedDeleted
	if err != nil {
		return result, err
	}

	return result, nil
}

func deleteRedisUsageInboxInChunks(db *gorm.DB, filter func(*gorm.DB) *gorm.DB) (int64, error) {
	var totalDeleted int64
	ctx := databaseContext(db)
	for {
		if err := ctx.Err(); err != nil {
			return totalDeleted, err
		}
		var ids []int64
		if err := filter(db.Model(&entities.RedisUsageInbox{})).
			Select("id").
			Limit(redisUsageInboxCleanupBatchSize).
			Pluck("id", &ids).Error; err != nil {
			return totalDeleted, err
		}
		if len(ids) == 0 {
			return totalDeleted, nil
		}
		deleted := db.Where("id IN ?", ids).Delete(&entities.RedisUsageInbox{})
		if deleted.Error != nil {
			return totalDeleted, deleted.Error
		}
		totalDeleted += deleted.RowsAffected
		if len(ids) < redisUsageInboxCleanupBatchSize {
			return totalDeleted, nil
		}
	}
}

func markRedisUsageInboxFailed(db *gorm.DB, id int64, status string, err error) error {
	return db.Table("redis_usage_inboxes").Where("id = ?", id).Updates(map[string]any{
		"status":        status,
		"attempt_count": gorm.Expr("attempt_count + ?", 1),
		"last_error":    boundedRedisUsageInboxError(err),
		"updated_at":    timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
	}).Error
}

func boundedRedisUsageInboxError(err error) string {
	if err == nil {
		return ""
	}
	message := err.Error()
	if len(message) <= redisUsageInboxMaxErrorLength {
		return message
	}
	message = message[:redisUsageInboxMaxErrorLength]
	for !utf8.ValidString(message) {
		message = message[:len(message)-1]
	}
	return message
}
