package repository

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/backup"
	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/logging"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/repository/migration"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/mattn/go-sqlite3"
	"github.com/sirupsen/logrus"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

const (
	// go-sqlite3 的 DSN 不支持 mmap_size，读写池分别在物理连接创建时设置。
	sqliteWriterDriverName = "sqlite3_keeper"
	sqliteReaderDriverName = "sqlite3_keeper_reader"
	// sqliteWriterMaxOpenConnections 保证整个应用同一时刻只有一条 SQLite 写连接。
	sqliteWriterMaxOpenConnections = 1
	// sqliteWriterMaxIdleConnections 常驻唯一 writer，避免写事务反复创建物理连接。
	sqliteWriterMaxIdleConnections = 1
	// sqliteReaderMaxOpenConnections 允许突发统计查询按需扩到八条独立只读连接。
	sqliteReaderMaxOpenConnections = 8
	// sqliteReaderMaxIdleConnections 允许已经按需建立的四条 reader 在空闲后继续复用。
	sqliteReaderMaxIdleConnections = 4
	// 仅 64 位读连接映射文件，每条最多 32 MiB，避免启动扫描在 writer 上保留映射。
	sqliteReaderMmapSize = 32 << 20
	// sqliteWALAutoCheckpointPages 把自动 checkpoint 间隔放宽到 4000 页（约 16 MiB），减少写入抖动。
	sqliteWALAutoCheckpointPages = 4000
	// sqliteJournalSizeLimitBytes 限制 checkpoint 后保留的 WAL 上限为 64 MiB，避免磁盘无界膨胀。
	sqliteJournalSizeLimitBytes = 67108864
)

func init() {
	sql.Register(sqliteWriterDriverName, &sqlite3.SQLiteDriver{ConnectHook: sqliteConnectionHook(0)})
	sql.Register(sqliteReaderDriverName, &sqlite3.SQLiteDriver{ConnectHook: sqliteConnectionHook(sqliteReaderMmapSize)})
}

func sqliteConnectionHook(mmapSize int) func(*sqlite3.SQLiteConn) error {
	return func(conn *sqlite3.SQLiteConn) error {
		if _, err := conn.Exec("PRAGMA temp_store = MEMORY", nil); err != nil {
			return fmt.Errorf("set sqlite temp_store: %w", err)
		}
		if strconv.IntSize == 64 {
			if _, err := conn.Exec(fmt.Sprintf("PRAGMA mmap_size = %d", mmapSize), nil); err != nil {
				return fmt.Errorf("set sqlite mmap_size: %w", err)
			}
		}
		return nil
	}
}

func newSQLiteGORMConfig() *gorm.Config {
	return &gorm.Config{
		Logger:  logging.NewGORMLogger(),
		NowFunc: func() time.Time { return timeutil.NormalizeStorageTime(time.Now()) },
		// 项目内无 savepoint 局部回滚语义，且多语句写入均已显式使用 db.Transaction；关闭默认事务和嵌套 savepoint 减少往返。
		DisableNestedTransaction: true,
		SkipDefaultTransaction:   true,
	}
}

// OpenDatabasePools 为文件库注册 GORM 官方读写路由，并保持旧内存库的单池语义。
func OpenDatabasePools(cfg config.Config) (*gorm.DB, *gorm.DB, error) {
	// writer 始终先完成 WAL、schema 和迁移，避免初始化查询或写入在 reader 创建前被自动路由。
	db, err := OpenDatabase(cfg)
	if err != nil {
		return nil, nil, err
	}
	return openReadPoolForWriter(cfg, db)
}

// OpenUnmigratedDatabasePools 只准备 writer/WAL 和只读池，供启动引导先保护旧库再执行 migration。
// 调用方负责先持久化初始化身份，并在旧库完成备份之前避免运行任何业务 migration。
func OpenUnmigratedDatabasePools(cfg config.Config) (*gorm.DB, *gorm.DB, error) {
	db, err := OpenDatabaseConnection(cfg)
	if err != nil {
		return nil, nil, err
	}
	return openReadPoolForWriter(cfg, db)
}

// openReadPoolForWriter 给文件库配独立只读池，内存库复用 writer；失败关闭已打开的池，成功交调用方管理。
func openReadPoolForWriter(cfg config.Config, db *gorm.DB) (*gorm.DB, *gorm.DB, error) {
	// :memory: 和临时内存 URI 按连接隔离，必须复用 writer 才能保持原来同一份数据库。
	if sqliteDatabaseRequiresSinglePool(cfg.SQLitePath) {
		return db, db, nil
	}
	// 文件数据库先打开硬只读 reader；它仍与 writer 指向同一个 app.db 和 WAL/SHM。
	reader, err := OpenReadDatabase(cfg)
	if err != nil {
		closeDatabasePool(db)
		return nil, nil, err
	}
	readerSQL, err := reader.DB()
	if err != nil {
		closeDatabasePool(reader)
		closeDatabasePool(db)
		return nil, nil, fmt.Errorf("configure sqlite read database resolver: %w", err)
	}

	// dbresolver 只负责路由：Query/Row 使用 reader，Create/Update/Delete 和默认事务继续使用 writer。
	resolver := dbresolver.Register(dbresolver.Config{
		Replicas: []gorm.Dialector{sqlite.New(sqlite.Config{Conn: readerSQL})},
	})
	if err := db.Use(resolver); err != nil {
		closeDatabasePool(reader)
		closeDatabasePool(db)
		return nil, nil, fmt.Errorf("register sqlite database resolver: %w", err)
	}

	// 第一个句柄供全部业务代码统一使用；第二个句柄仅保留 reader 的生命周期和池状态入口。
	return db, reader, nil
}

// closeDatabasePool 回收尚未交给 App 的局部数据库池；初始化错误不能遗留文件描述符。
func closeDatabasePool(db *gorm.DB) {
	if db == nil {
		return
	}
	if sqlDB, err := db.DB(); err == nil {
		_ = sqlDB.Close()
	}
}

// OpenDatabase 统一创建 GORM SQLite 连接，并按新库/旧库分支执行初始化或迁移。
func OpenDatabase(cfg config.Config) (*gorm.DB, error) {
	// 先判断物理文件是否存在，后续用它区分全新数据库和需要跑迁移的旧库。
	databaseExists, err := sqliteDatabaseFileExists(cfg.SQLitePath)
	if err != nil {
		return nil, err
	}
	db, err := OpenDatabaseConnection(cfg)
	if err != nil {
		return nil, err
	}
	closeOnError := true
	defer func() {
		if closeOnError {
			closeDatabasePool(db)
		}
	}()
	// 空文件和新文件先固定 fresh 身份，再沿与 App 相同的建表完成合同初始化。
	hasTables, err := sqliteDatabaseHasTables(db)
	if err != nil {
		return nil, err
	}
	if !databaseExists || !hasTables {
		if _, err := BootstrapPricingInitialization(context.Background(), db); err != nil {
			return nil, err
		}
		if err := EnsurePricingBootstrapInbox(context.Background(), db); err != nil {
			return nil, err
		}
		if err := InitializeFreshPricingDatabase(context.Background(), db); err != nil {
			return nil, err
		}
		closeOnError = false
		return db, nil
	}
	// 现有同步入口维持原行为；App 的未迁移入口必须先完成 M1 再调用同一 migration helper。
	if err := RunDatabaseMigrationsWithBackup(context.Background(), db, db, cfg.BackupDir); err != nil {
		return nil, fmt.Errorf("run schema migrations: %w", err)
	}
	closeOnError = false
	return db, nil
}

// RunDatabaseMigrationsWithBackup 在旧数据保护完成后补齐仍 pending 的已注册版本。
// 文件库 App 传独立 reader 生成一致备份；原同步入口保持单池备份合同。
func RunDatabaseMigrationsWithBackup(ctx context.Context, writer, backupSource *gorm.DB, backupDir string) error {
	if writer == nil || backupSource == nil {
		return fmt.Errorf("database migration pools are missing")
	}
	sqlDB, err := backupSource.DB()
	if err != nil {
		return fmt.Errorf("open database migration backup source: %w", err)
	}
	migrationBackupWriter := backup.NewWriter(backupDir)
	beforeDestructiveMigration := func(hookCtx context.Context, version string) error {
		backupPath, err := migrationBackupWriter.WriteDatabase(hookCtx, sqlDB, time.Now())
		if err != nil {
			return err
		}
		logrus.WithFields(logrus.Fields{"version": version, "backup_path": backupPath}).Info("database backed up before destructive migration")
		return nil
	}
	writer = writer.WithContext(ctx)
	if err := migration.Run(writer, migration.RunOptions{BeforeDestructiveMigration: beforeDestructiveMigration}); err != nil {
		return err
	}
	// 旧库保护和迁移都成功后再为最终索引更新查询统计，优化失败不阻断启动。
	_ = writer.Clauses(dbresolver.Write).Exec("PRAGMA optimize").Error
	return nil
}

// OpenDatabaseConnection 只打开唯一 writer 并设置连接级 SQLite 约束，不执行建表或业务迁移。
func OpenDatabaseConnection(cfg config.Config) (*gorm.DB, error) {
	// SQLite DSN 统一补齐 busy_timeout/foreign_keys/synchronous/cache_size/stmt_cache_size，调用方只需要传项目配置里的路径。
	dsn := sqliteDSN(cfg.SQLitePath)
	// GORM 自动时间也先落到项目 TZ，再由 storageTime serializer 输出统一字符串。
	db, err := gorm.Open(sqlite.New(sqlite.Config{
		DriverName: sqliteWriterDriverName,
		DSN:        dsn,
	}), newSQLiteGORMConfig())
	if err != nil {
		return nil, fmt.Errorf("open sqlite database %s: %w", filepath.Clean(cfg.SQLitePath), err)
	}
	// GORM 已经创建底层连接池；后续任一初始化步骤失败都必须在返回前统一回收。
	closeOnError := true
	defer func() {
		if closeOnError {
			closeDatabasePool(db)
		}
	}()

	// SQLite 写入仍是单 writer，连接池限制成单连接，避免同进程多个连接互相抢写锁。
	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("configure sqlite database: %w", err)
	}
	// writer 的打开连接上限固定为一，database/sql 会让其它写操作在池外排队。
	sqlDB.SetMaxOpenConns(sqliteWriterMaxOpenConnections)
	// 唯一 writer 空闲时继续常驻，保持连接级 PRAGMA 和写入时延稳定。
	sqlDB.SetMaxIdleConns(sqliteWriterMaxIdleConnections)

	// WAL 让读写并发更友好，但 writer 之间仍串行；读取 PRAGMA 返回值，不能把“执行无报错”误当成已经进入 WAL。
	var journalMode string
	if err := db.Raw("PRAGMA journal_mode=WAL").Scan(&journalMode).Error; err != nil {
		return nil, fmt.Errorf("enable sqlite WAL: %w", err)
	}
	// 文件库的独立 reader 依赖 WAL；内存库不支持 WAL，继续沿用原来的单池 memory journal 语义。
	if !sqliteDatabaseRequiresSinglePool(cfg.SQLitePath) && !strings.EqualFold(strings.TrimSpace(journalMode), "wal") {
		return nil, fmt.Errorf("enable sqlite WAL: journal mode is %q", journalMode)
	}
	// writer 连接级 WAL checkpoint 与日志上限；busy_timeout/foreign_keys/synchronous/cache_size 已由 DSN 生效，不再重复执行。
	if err := db.Exec(fmt.Sprintf("PRAGMA wal_autocheckpoint=%d", sqliteWALAutoCheckpointPages)).Error; err != nil {
		return nil, fmt.Errorf("set sqlite wal_autocheckpoint: %w", err)
	}
	if err := db.Exec(fmt.Sprintf("PRAGMA journal_size_limit=%d", sqliteJournalSizeLimitBytes)).Error; err != nil {
		return nil, fmt.Errorf("set sqlite journal_size_limit: %w", err)
	}

	// 未迁移连接交给调用方；初始化身份、备份和历史 schema 均由后续阶段显式控制。
	closeOnError = false
	return db, nil
}

// OpenReadDatabase 为文件库创建独立只读池；既可用于未迁移引导，也可在完整 schema 初始化后服务业务查询。
func OpenReadDatabase(cfg config.Config) (*gorm.DB, error) {
	// writer 必须先开启 WAL；业务 schema 是否已初始化由调用方的启动阶段决定。
	dsn, err := sqliteReadDSN(cfg.SQLitePath)
	// 内存库或非法 query 参数无法形成独立硬只读 URI，必须在打开连接前明确失败。
	if err != nil {
		return nil, fmt.Errorf("build sqlite read database DSN %s: %w", filepath.Clean(cfg.SQLitePath), err)
	}
	// reader 沿用项目时区，文件映射按读池的上限单独设置。
	db, err := gorm.Open(sqlite.New(sqlite.Config{
		DriverName: sqliteReaderDriverName,
		DSN:        dsn,
	}), newSQLiteGORMConfig())
	// 只读文件或 DSN 无法打开时直接终止 App 初始化，禁止静默退回 writer 连接。
	if err != nil {
		return nil, fmt.Errorf("open sqlite read database %s: %w", filepath.Clean(cfg.SQLitePath), err)
	}
	// reader 在完成池配置前仍属于局部资源，中途失败时不能遗留只读文件句柄。
	closeOnError := true
	defer func() {
		if closeOnError {
			closeDatabasePool(db)
		}
	}()

	// 取出 GORM 底层 database/sql 池，读并发上限必须配置在这个共享池上。
	sqlDB, err := db.DB()
	// 无法取得底层池代表 reader 配置不完整，不能向上层暴露半初始化连接。
	if err != nil {
		return nil, fmt.Errorf("configure sqlite read database: %w", err)
	}
	// 最多八条 reader 同时执行纯查询；第九个读取由 database/sql 排队等待空闲连接。
	sqlDB.SetMaxOpenConns(sqliteReaderMaxOpenConnections)
	// 峰值结束后允许保留最多四条已建立 reader；SetMaxIdleConns 本身不会主动预热连接。
	sqlDB.SetMaxIdleConns(sqliteReaderMaxIdleConnections)
	// reader 配置已完成，连接池开始由调用方负责生命周期。
	closeOnError = false
	// 返回文件库的独立 reader；上层只把它用于生命周期和连接池状态管理。
	return db, nil
}

// sqliteDSN 在调用方没有自定义 query 参数时追加 SQLite 连接级默认参数。
func sqliteDSN(path string) string {
	// 保留调用方显式传入的 DSN 参数，避免覆盖测试或特殊部署配置。
	trimmed := strings.TrimSpace(path)
	if strings.Contains(trimmed, "?") {
		return trimmed
	}
	return trimmed + "?_busy_timeout=15000&_foreign_keys=on&_synchronous=NORMAL&_cache_size=-8192&_stmt_cache_size=16"
}

// sqliteReadDSN 把文件路径规范化为 SQLite URI，并强制底层只读模式与连接级 query_only 保护。
func sqliteReadDSN(path string) (string, error) {
	// 内存数据库无法同时使用 mode=memory 和 mode=ro，调用方必须复用原 writer 池。
	if sqliteDatabaseRequiresSinglePool(path) {
		return "", fmt.Errorf("memory database requires the writer pool")
	}
	// 文件名和 query 参数分开处理，避免简单追加产生重复 mode 或 _query_only 参数。
	trimmed := strings.TrimSpace(path)
	filename, rawQuery, hasQuery := strings.Cut(trimmed, "?")
	query, err := url.ParseQuery(rawQuery)
	if err != nil {
		return "", fmt.Errorf("parse sqlite query parameters: %w", err)
	}
	// 无自定义 query 时补齐只读连接默认参数；硬只读连接不需要 _foreign_keys 检查。
	if !hasQuery {
		query.Set("_busy_timeout", "15000")
		query.Set("_synchronous", "NORMAL")
		query.Set("_cache_size", "-4096")
		query.Set("_stmt_cache_size", "64")
	}
	// Set 会删除同名冲突值，保证调用方不能用参数顺序关闭 reader 的两层保护。
	query.Set("mode", "ro")
	query.Set("_query_only", "on")
	query.Set("cache", "private")

	// go-sqlite3 只有 file: URI 才会把 mode=ro 交给 SQLite；绝对化还能避免相对路径被误作 URI authority。
	uriFilename := filename
	if !strings.HasPrefix(strings.ToLower(uriFilename), "file:") {
		absoluteFilename, err := filepath.Abs(uriFilename)
		if err != nil {
			return "", fmt.Errorf("resolve sqlite file path: %w", err)
		}
		uriFilename = helper.BuildSQLiteFileURI(absoluteFilename)
	}
	// 返回唯一 query string；SQLite core 处理 mode=ro，驱动处理下划线开头的 PRAGMA 参数。
	return uriFilename + "?" + query.Encode(), nil
}

// sqliteDatabaseRequiresSinglePool 判断路径是否创建连接私有的内存/临时数据库。
func sqliteDatabaseRequiresSinglePool(path string) bool {
	// 空路径和裸 :memory: 都会为每条 SQLite 连接创建互不相同的数据库。
	trimmed := strings.TrimSpace(path)
	filename, rawQuery, _ := strings.Cut(trimmed, "?")
	if filename == "" || strings.EqualFold(filename, ":memory:") || strings.EqualFold(filename, "file::memory:") {
		return true
	}
	// 命名 URI 的 mode=memory 同样属于内存库；解析失败留给 DSN 构造函数返回明确错误。
	query, err := url.ParseQuery(rawQuery)
	return err == nil && strings.EqualFold(strings.TrimSpace(query.Get("mode")), "memory")
}

// sqliteDatabaseFileExists 判断磁盘数据库文件是否存在；内存库和空路径都按新库处理。
func sqliteDatabaseFileExists(path string) (bool, error) {
	// 内存 DSN 没有物理文件；必须在 os.Stat 前识别，避免 Windows 把 file::memory: 当成非法文件名。
	if sqliteDatabaseRequiresSinglePool(path) {
		return false, nil
	}
	trimmed := strings.TrimSpace(path)
	if before, _, ok := strings.Cut(trimmed, "?"); ok {
		trimmed = before
	}
	_, err := os.Stat(trimmed)
	if err == nil {
		return true, nil
	}
	if os.IsNotExist(err) {
		return false, nil
	}
	return false, fmt.Errorf("check sqlite database %s: %w", filepath.Clean(trimmed), err)
}

// sqliteDatabaseHasTables 用业务表数量判断文件是否已经初始化过。
func sqliteDatabaseHasTables(db *gorm.DB) (bool, error) {
	var count int64
	// sqlite_% 是 SQLite 内部表，不能用来判断项目 schema 是否存在。
	if err := db.Raw("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").Scan(&count).Error; err != nil {
		return false, fmt.Errorf("check sqlite database tables: %w", err)
	}
	return count > 0, nil
}

// usageEventInsertColumns 与 entities.UsageEventStorageColumns 除主键 id 外逐列对齐；
// 多行参数化 INSERT ... RETURNING id 兼容 SQLite 3.35+ 与 PostgreSQL，避免热入库走 GORM 逐字段反射。
const (
	usageEventInsertColumnsWithoutID = "event_key, api_group_key, is_native_key, access_provider, provider, endpoint, auth_type, request_id, execution_id, trace_id, session_id, parent_session_id, node_kind, is_fork, is_compaction, client_ip, x_forwarded_for, user_agent, model, model_alias, response_model, reasoning_effort, service_tier, effective_service_tier, response_service_tier, executor_type, timestamp, source, auth_index, failed, status_code, generate, stream, latency_ms, ttft_ms, input_tokens, output_tokens, reasoning_tokens, cached_tokens, cache_read_tokens, cache_creation_tokens, total_tokens, cost_usd, cost_available, created_at, cache_creation_short_tokens, cache_creation_long_tokens"
	usageEventInsertColumnCount      = 47
	usageEventInsertRowPlaceholder   = "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
	usageEventInsertWithIDRowHolder  = "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
)

// InsertUsageEvents 按 Redis inbox 消费结果批量落库；request_id/event_key 重复也保留为独立事件。
func InsertUsageEvents(db *gorm.DB, events []entities.UsageEvent) (int, int, error) {
	if db == nil {
		return 0, 0, fmt.Errorf("database is nil")
	}
	if len(events) == 0 {
		return 0, 0, nil
	}

	// 仍保留 deduped 返回位是为了兼容上层结果结构；当前语义固定为不去重。
	inserted := 0
	// 使用直接多行参数化 SQL 写入热表；若调用方注册了自定义 GORM Create 回调则回退 GORM 路径以维持回调契约。
	useDirectSQL := !hasCustomGORMCallbacks(db.Callback().Create())
	batchSize := min(maxRepositoryInsertBatchSize, sqliteVariableLimit/(usageEventInsertColumnCount+1))
	if !useDirectSQL {
		batchSize = insertBatchSize(entities.UsageEvent{})
	}
	defaultCreatedAt := timeutil.NormalizeStorageTime(time.Now())

	err := db.Transaction(func(tx *gorm.DB) error {
		ctx := databaseContext(tx)
		// 按仓储安全批次拆分写入，避免单条 INSERT 的 SQLite 变量数量超过预算。
		for start := 0; start < len(events); start += batchSize {
			end := min(start+batchSize, len(events))
			batch := events[start:end]
			// 入库前统一规范时间，确保 storageTime 字符串比较和后续增量聚合使用同一时区语义。
			for index := range batch {
				batch[index].Timestamp = timeutil.NormalizeStorageTime(batch[index].Timestamp)
				if batch[index].CreatedAt.IsZero() {
					batch[index].CreatedAt = defaultCreatedAt
				} else {
					batch[index].CreatedAt = timeutil.NormalizeStorageTime(batch[index].CreatedAt)
				}
			}

			if !useDirectSQL || tx.Statement == nil || tx.Statement.ConnPool == nil {
				// Redis 队列是消费型数据源，同 request_id/event_key 的消息也代表独立消费记录。
				result := tx.Create(&batch)
				if result.Error != nil {
					return fmt.Errorf("insert usage events: %w", result.Error)
				}
				inserted += int(result.RowsAffected)
				continue
			}

			count, err := insertUsageEventsBatchDirect(ctx, tx.Statement.ConnPool, batch)
			if err != nil {
				return fmt.Errorf("insert usage events: %w", err)
			}
			inserted += count
		}
		return nil
	})
	if err != nil {
		return 0, 0, err
	}

	return inserted, 0, nil
}

// scanInsertedIDs 依次扫描多行 INSERT ... RETURNING id 的结果并回填主键切片。
func scanInsertedIDs(rows *sql.Rows, expected int, assign func(index int, id int64)) (int, error) {
	defer rows.Close()
	scanned := 0
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return scanned, err
		}
		if scanned < expected {
			assign(scanned, id)
		}
		scanned++
	}
	if err := rows.Err(); err != nil {
		return scanned, err
	}
	if scanned != expected {
		return scanned, fmt.Errorf("expected %d inserted rows, got %d", expected, scanned)
	}
	return scanned, nil
}

// insertUsageEventsBatchDirect 用单条多行参数化 INSERT ... RETURNING id 落库并回填主键 ID。
func insertUsageEventsBatchDirect(ctx context.Context, conn gorm.ConnPool, batch []entities.UsageEvent) (int, error) {
	includeID := false
	for index := range batch {
		if batch[index].ID > 0 {
			includeID = true
			break
		}
	}

	columns := usageEventInsertColumnsWithoutID
	rowPlaceholder := usageEventInsertRowPlaceholder
	colCount := usageEventInsertColumnCount
	if includeID {
		columns = "id, " + usageEventInsertColumnsWithoutID
		rowPlaceholder = usageEventInsertWithIDRowHolder
		colCount++
	}

	var builder strings.Builder
	builder.Grow(len("INSERT INTO usage_events () VALUES  RETURNING id") + len(columns) + len(batch)*(len(rowPlaceholder)+1))
	builder.WriteString("INSERT INTO usage_events (")
	builder.WriteString(columns)
	builder.WriteString(") VALUES ")
	args := make([]any, 0, len(batch)*colCount)
	for index := range batch {
		if index > 0 {
			builder.WriteByte(',')
		}
		builder.WriteString(rowPlaceholder)
		event := &batch[index]
		if includeID {
			if event.ID > 0 {
				args = append(args, event.ID)
			} else {
				args = append(args, nil)
			}
		}
		generate := true
		if event.Generate != nil {
			generate = *event.Generate
		}
		args = append(args,
			event.EventKey,
			event.APIGroupKey,
			event.IsNativeKey,
			event.AccessProvider,
			event.Provider,
			event.Endpoint,
			event.AuthType,
			event.RequestID,
			event.ExecutionID,
			event.TraceID,
			event.SessionID,
			event.ParentSessionID,
			event.NodeKind,
			event.IsFork,
			event.IsCompaction,
			event.ClientIP,
			event.XForwardedFor,
			event.UserAgent,
			event.Model,
			event.ModelAlias,
			event.ResponseModel,
			event.ReasoningEffort,
			event.ServiceTier,
			event.EffectiveServiceTier,
			event.ResponseServiceTier,
			event.ExecutorType,
			timeutil.FormatStorageTime(event.Timestamp),
			event.Source,
			event.AuthIndex,
			event.Failed,
			event.StatusCode,
			generate,
			event.Stream,
			event.LatencyMS,
			event.TTFTMS,
			event.InputTokens,
			event.OutputTokens,
			event.ReasoningTokens,
			event.CachedTokens,
			event.CacheReadTokens,
			event.CacheCreationTokens,
			event.TotalTokens,
			event.CostUSD,
			event.CostAvailable,
			timeutil.FormatStorageTime(event.CreatedAt),
			event.CacheCreationShortTokens,
			event.CacheCreationLongTokens,
		)
	}
	builder.WriteString(" RETURNING id")

	rows, err := conn.QueryContext(ctx, builder.String(), args...)
	if err != nil {
		return 0, err
	}
	return scanInsertedIDs(rows, len(batch), func(index int, id int64) {
		batch[index].ID = id
	})
}

const usageEventsRetentionDays = 90

// CleanupStorage 是每日维护任务的统一仓储入口：先清 inbox、归档 raw events，再清限期统计并条件式整理空闲页。
func CleanupStorage(db *gorm.DB, now time.Time, rawRetentionDays int) (dto.StorageCleanupResult, error) {
	redisResult, err := CleanupRedisUsageInbox(db, now)
	if err != nil {
		return dto.StorageCleanupResult{RedisInbox: redisResult}, err
	}
	usageEventsArchive, err := ArchiveExpiredUsageEvents(databaseContext(db), db, now)
	result := dto.StorageCleanupResult{
		RedisInbox:               redisResult,
		UsageEventsArchived:      usageEventsArchive.Archived,
		UsageEventsArchiveStatus: usageEventsArchive.Status,
	}
	if err != nil {
		return result, err
	}
	// 仅在归档步骤成功后清理冷表，热表及聚合水位保护保持原样。
	result.UsageEventsArchiveDeleted, err = cleanupUsageEventArchive(db, now, rawRetentionDays)
	if err != nil {
		return result, err
	}
	// Activity 的 short/medium/long 分别按自身 retention 清理，daily 永久保留。
	if err := CleanupUsageActivityStats(db, now); err != nil {
		return result, err
	}
	// Latency 小时保留 3 天、自然日保留 365 天；空闲页由后面的条件式 VACUUM 统一评估。
	if err := CleanupUsageLatencyStats(db, now); err != nil {
		return result, err
	}
	vacuumResult, err := maybeVacuumStorage(db)
	result.Vacuum = vacuumResult
	if err != nil {
		return result, err
	}
	// 每日维护完成后尽力收缩 WAL 并更新查询优化器统计，不让只读/内存测试环境因非关键 PRAGMA 失败。
	writeDB := db.Clauses(dbresolver.Write)
	_ = writeDB.Exec("PRAGMA wal_checkpoint(TRUNCATE)").Error
	_ = writeDB.Exec("PRAGMA optimize").Error
	return result, nil
}

func usageEventAggregationsCaughtUp(tx *gorm.DB) (int64, bool, error) {
	// 当前最大 event ID 是三个全局 checkpoint 和每行 Identity cursor 的共同安全目标。
	var maxEventID int64
	if err := tx.Model(&entities.UsageEvent{}).Select("COALESCE(MAX(id), 0)").Scan(&maxEventID).Error; err != nil {
		return 0, false, fmt.Errorf("load usage event archive watermark: %w", err)
	}
	// 空 hot 表没有待聚合数据，也没有需要归档的事件。
	if maxEventID == 0 {
		return 0, true, nil
	}

	// 同一事务内一次读取三行，避免分别查询时观察到不一致水位。
	var checkpoints []entities.UsageAggregationCheckpoint
	names := []entities.UsageAggregationCheckpointName{
		entities.UsageAggregationCheckpointOverview,
		entities.UsageAggregationCheckpointActivity,
		entities.UsageAggregationCheckpointLatency,
	}
	if err := tx.Where("name IN ?", names).Find(&checkpoints).Error; err != nil {
		return 0, false, fmt.Errorf("load usage aggregation archive watermarks: %w", err)
	}
	// 缺行、重复异常或任一 cursor 落后都必须保守保留 raw events。
	ready := make(map[entities.UsageAggregationCheckpointName]bool, len(names))
	for _, checkpoint := range checkpoints {
		ready[checkpoint.Name] = checkpoint.LastAggregatedUsageEventID >= maxEventID
	}
	for _, name := range names {
		if !ready[name] {
			return maxEventID, false, nil
		}
	}

	// Identity 没有全局 checkpoint；复用兼容追赶的同一 EXISTS 判断，但保持在当前 archive 事务内读取。
	pendingIdentity, err := hasPendingUsageIdentityAggregation(tx)
	if err != nil {
		return 0, false, fmt.Errorf("check identity archive watermark: %w", err)
	}
	// 任一 active/deleted identity 仍有 delta 时都禁止事件离开 hot 表。
	return maxEventID, !pendingIdentity, nil
}

func usageEventsArchiveCutoff(now time.Time) time.Time {
	localNow := now.In(time.Local)
	localDayStart := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, time.Local)
	return localDayStart.AddDate(0, 0, -usageEventsRetentionDays)
}

// Vacuum 提供单独的 SQLite 收缩入口，供需要只做文件整理的调用方使用。
func Vacuum(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("database is nil")
	}
	return db.Exec("VACUUM").Error
}
