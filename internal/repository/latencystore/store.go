package latencystore

import (
	"encoding/binary"
	"fmt"
	"math"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/latency"
	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

const (
	// loadKeyBatchSize 限制三字段 composite IN 的参数数量和单次返回行数。
	loadKeyBatchSize = 200
	// insertBatchSize 控制新 Latency 行批量插入单语句规模（每行 12 列）。
	latencyInsertBatchSize = 200
	latencyInsertColumns   = "bucket_type, bucket_start, api_group_key, sample_count, max_ttft_ms, max_latency_ms, format_version, ttft_sketch, latency_sketch, sample_points, created_at, updated_at"
	latencyInsertRowHolder = "(?,?,?,?,?,?,?,?,?,?,?,?)"
)

// rowKey 使用可比较的存储时间字符串表示最终唯一键。
type rowKey struct {
	BucketType  entities.UsageLatencyBucketType
	BucketStart string
	APIGroupKey string
}

// decodedRow 只在单页内存合并期间存在，不逃逸为第二级缓存。
type decodedRow struct {
	TTFTSketch    *latency.Sketch
	LatencySketch *latency.Sketch
	SamplePoints  *latency.SampleSet
}

// incomingLatencyEntry 同时保留原始已编码行（若有）与单次解码/活聚合对象，避免 PrepareRows 内二次解码。
type incomingLatencyEntry struct {
	raw        entities.UsageLatencyStat
	hasRaw     bool
	bucketType entities.UsageLatencyBucketType
	bucketAt   time.Time
	apiGroup   string
	samples    int64
	maxTTFT    int64
	maxLatency int64
	decoded    decodedRow
}

// DiagnosticsAggregate 是查询端合并后的只读诊断状态，不包含任何待写回字段。
type DiagnosticsAggregate struct {
	SampleCount   int64
	MaxTTFTMS     int64
	MaxLatencyMS  int64
	TTFTSketch    *latency.Sketch
	LatencySketch *latency.Sketch
	SamplePoints  *latency.SampleSet
}

// MergeDiagnosticsRows 严格解码并合并查询命中的 Latency rows；任一坏行都不暴露部分结果。
func MergeDiagnosticsRows(rows []entities.UsageLatencyStat) (DiagnosticsAggregate, error) {
	aggregate := DiagnosticsAggregate{}
	ttftMerger := latency.NewQuerySketchMerger()
	latencyMerger := latency.NewQuerySketchMerger()
	sampleMerger := latency.NewQuerySampleMerger()
	for index, row := range rows {
		if err := decodeQueryLatencyRow(row, sampleMerger, ttftMerger, latencyMerger); err != nil {
			return DiagnosticsAggregate{}, fmt.Errorf("decode latency diagnostics row %d: %w", index, err)
		}
		if aggregate.SampleCount > math.MaxInt64-row.SampleCount {
			return DiagnosticsAggregate{}, fmt.Errorf("sample count overflow")
		}
		aggregate.SampleCount += row.SampleCount
		aggregate.MaxTTFTMS = max(aggregate.MaxTTFTMS, row.MaxTTFTMS)
		aggregate.MaxLatencyMS = max(aggregate.MaxLatencyMS, row.MaxLatencyMS)
	}
	// 全部行成功后才转移查询私有状态；失败返回零聚合，不暴露部分合并值。
	aggregate.TTFTSketch = ttftMerger.TakeSketch()
	aggregate.LatencySketch = latencyMerger.TakeSketch()
	// 合并后再次核对全局计数，防止单行合法但跨行累计状态出现不一致。
	if aggregate.TTFTSketch.Count() != uint64(aggregate.SampleCount) || aggregate.LatencySketch.Count() != uint64(aggregate.SampleCount) {
		return DiagnosticsAggregate{}, fmt.Errorf("merged latency payload counts do not match sample_count %d", aggregate.SampleCount)
	}
	aggregate.SamplePoints = sampleMerger.TakeSamples()
	return aggregate, nil
}

// decodeQueryLatencyRow 直接校验编码样本并筛选候选点，避免为每个查询行构造 SampleSet map。
func decodeQueryLatencyRow(row entities.UsageLatencyStat, sampleMerger *latency.QuerySampleMerger, ttftMerger, latencyMerger *latency.QuerySketchMerger) error {
	if row.FormatVersion != latency.FormatVersion {
		return fmt.Errorf("unsupported format version %d", row.FormatVersion)
	}
	if row.SampleCount < 0 || row.MaxTTFTMS <= 0 || row.MaxLatencyMS <= 0 {
		return fmt.Errorf("invalid latency counters")
	}
	ttftCount, err := ttftMerger.MergeBinary(row.TTFTSketch)
	if err != nil {
		return fmt.Errorf("decode TTFT sketch: %w", err)
	}
	latencyCount, err := latencyMerger.MergeBinary(row.LatencySketch)
	if err != nil {
		return fmt.Errorf("decode latency sketch: %w", err)
	}
	count, err := sampleMerger.MergeBinary(row.SamplePoints)
	if err != nil {
		return fmt.Errorf("decode sample points: %w", err)
	}
	if ttftCount != uint64(row.SampleCount) || latencyCount != uint64(row.SampleCount) || int64(count) > row.SampleCount {
		return fmt.Errorf("latency payload counts do not match sample_count %d", row.SampleCount)
	}
	return nil
}

// ApplyRows 保留 migration 的同事务入口；运行时使用 PrepareRows/PrepareRowStates 与 WritePreparedRows 分离 Reader/Writer。
func ApplyRows(tx *gorm.DB, rows []entities.UsageLatencyStat, now time.Time) error {
	prepared, err := PrepareRows(tx, rows, now)
	if err != nil {
		return err
	}
	return WritePreparedRows(tx, prepared)
}

// PrepareRows 批量读取旧唯一键，并在调用方提供的 Reader 上完成单次解码和内存合并。
func PrepareRows(db *gorm.DB, rows []entities.UsageLatencyStat, now time.Time) ([]entities.UsageLatencyStat, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}
	if len(rows) == 0 {
		return []entities.UsageLatencyStat{}, nil
	}
	keys := make([]rowKey, 0, len(rows))
	entryByKey := make(map[rowKey]incomingLatencyEntry, len(rows))
	for _, row := range rows {
		key := latencyRowKey(row)
		if _, exists := entryByKey[key]; exists {
			return nil, fmt.Errorf("duplicate latency row key %+v", key)
		}
		// 仅解码一次并在合并阶段直接复用，消除旧版 PrepareRows + mergeLatencyRows 双重解码。
		decoded, err := decodeLatencyRow(row)
		if err != nil {
			return nil, fmt.Errorf("decode incoming latency row %+v: %w", key, err)
		}
		keys = append(keys, key)
		entryByKey[key] = incomingLatencyEntry{
			raw: row, hasRaw: true,
			bucketType: row.BucketType, bucketAt: row.BucketStart, apiGroup: row.APIGroupKey,
			samples: row.SampleCount, maxTTFT: row.MaxTTFTMS, maxLatency: row.MaxLatencyMS,
			decoded: decoded,
		}
	}
	return prepareLatencyEntries(db, keys, entryByKey, now)
}

// PrepareRowStates 直接接收 BuildRowStates 产出的活聚合对象，在 Reader 上与旧 BLOB 合并并只编码最终行一次。
func PrepareRowStates(db *gorm.DB, states []latency.RowState, now time.Time) ([]entities.UsageLatencyStat, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}
	if len(states) == 0 {
		return []entities.UsageLatencyStat{}, nil
	}
	keys := make([]rowKey, 0, len(states))
	entryByKey := make(map[rowKey]incomingLatencyEntry, len(states))
	for _, state := range states {
		key := rowKey{BucketType: state.BucketType, BucketStart: timeutil.FormatStorageTime(state.BucketStart), APIGroupKey: state.APIGroupKey}
		if _, exists := entryByKey[key]; exists {
			return nil, fmt.Errorf("duplicate latency row key %+v", key)
		}
		if state.SampleCount < 0 || state.MaxTTFTMS <= 0 || state.MaxLatencyMS <= 0 {
			return nil, fmt.Errorf("invalid latency counters for %+v", key)
		}
		if state.TTFTSketch == nil || state.LatencySketch == nil || state.SamplePoints == nil {
			return nil, fmt.Errorf("incomplete latency state for %+v", key)
		}
		if state.TTFTSketch.Count() != uint64(state.SampleCount) || state.LatencySketch.Count() != uint64(state.SampleCount) || int64(state.SamplePoints.Count()) > state.SampleCount {
			return nil, fmt.Errorf("latency state counts do not match sample_count %d", state.SampleCount)
		}
		keys = append(keys, key)
		entryByKey[key] = incomingLatencyEntry{
			bucketType: state.BucketType, bucketAt: state.BucketStart, apiGroup: state.APIGroupKey,
			samples: state.SampleCount, maxTTFT: state.MaxTTFTMS, maxLatency: state.MaxLatencyMS,
			decoded: decodedRow{
				TTFTSketch:    state.TTFTSketch,
				LatencySketch: state.LatencySketch,
				SamplePoints:  state.SamplePoints,
			},
		}
	}
	return prepareLatencyEntries(db, keys, entryByKey, now)
}

func prepareLatencyEntries(db *gorm.DB, keys []rowKey, entryByKey map[rowKey]incomingLatencyEntry, now time.Time) ([]entities.UsageLatencyStat, error) {
	normalizedNow := timeutil.NormalizeStorageTime(now)
	// 每块最多 200 个三字段 key，并在读取后立即完成合并，避免整页旧 BLOB 同时常驻内存。
	prepared := make([]entities.UsageLatencyStat, 0, len(keys))
	for start := 0; start < len(keys); start += loadKeyBatchSize {
		end := min(start+loadKeyBatchSize, len(keys))
		values := make([][]any, 0, end-start)
		for _, key := range keys[start:end] {
			values = append(values, []any{key.BucketType, key.BucketStart, key.APIGroupKey})
		}
		var existing []entities.UsageLatencyStat
		if err := db.Where("(bucket_type, bucket_start, api_group_key) IN ?", values).Find(&existing).Error; err != nil {
			return nil, fmt.Errorf("load latency rows [%d:%d]: %w", start, end, err)
		}
		existingByKey := make(map[rowKey]entities.UsageLatencyStat, len(existing))
		for _, row := range existing {
			existingByKey[latencyRowKey(row)] = row
		}
		// 当前块合并完成后 existing slice/map 即可回收；prepared 只保留最终编码结果。
		for _, key := range keys[start:end] {
			incoming := entryByKey[key]
			existingRow, exists := existingByKey[key]
			merged, err := mergeLatencyEntry(existingRow, incoming, exists, normalizedNow)
			if err != nil {
				return nil, fmt.Errorf("merge latency row %+v: %w", key, err)
			}
			prepared = append(prepared, merged)
		}
	}
	return prepared, nil
}

// WritePreparedRows 只写已经合并完成的最终 BLOB；通过轻量头部校验取代整块反序列化，并用直接参数化 SQL 落库。
func WritePreparedRows(tx *gorm.DB, rows []entities.UsageLatencyStat) error {
	if tx == nil {
		return fmt.Errorf("database is nil")
	}
	if len(rows) == 0 {
		return nil
	}
	seen := make(map[rowKey]struct{}, len(rows))
	inserts := make([]entities.UsageLatencyStat, 0)
	for _, row := range rows {
		key := latencyRowKey(row)
		if _, exists := seen[key]; exists {
			return fmt.Errorf("duplicate latency row key %+v", key)
		}
		if err := validatePreparedLatencyRowHeader(row); err != nil {
			return fmt.Errorf("validate prepared latency row %+v: %w", key, err)
		}
		seen[key] = struct{}{}
		if row.ID > 0 {
			// 直接参数化 UPDATE 保留旧行 ID/CreatedAt，避免 GORM Model+map 时间解析反射。
			result := tx.Exec(
				`UPDATE usage_latency_stats
				 SET sample_count = ?, max_ttft_ms = ?, max_latency_ms = ?, format_version = ?, ttft_sketch = ?, latency_sketch = ?, sample_points = ?, updated_at = ?
				 WHERE id = ?`,
				row.SampleCount,
				row.MaxTTFTMS,
				row.MaxLatencyMS,
				row.FormatVersion,
				row.TTFTSketch,
				row.LatencySketch,
				row.SamplePoints,
				timeutil.FormatStorageTime(row.UpdatedAt),
				row.ID,
			)
			if result.Error != nil {
				return fmt.Errorf("update latency row %d: %w", row.ID, result.Error)
			}
			if result.RowsAffected != 1 {
				return fmt.Errorf("update latency row %d affected %d rows", row.ID, result.RowsAffected)
			}
			continue
		}
		inserts = append(inserts, row)
	}
	return insertPreparedLatencyRows(tx, inserts)
}

func insertPreparedLatencyRows(tx *gorm.DB, rows []entities.UsageLatencyStat) error {
	for start := 0; start < len(rows); start += latencyInsertBatchSize {
		end := min(start+latencyInsertBatchSize, len(rows))
		batch := rows[start:end]
		var sqlBuilder strings.Builder
		sqlBuilder.Grow(len("INSERT INTO usage_latency_stats () VALUES ") + len(latencyInsertColumns) + len(batch)*(len(latencyInsertRowHolder)+1))
		sqlBuilder.WriteString("INSERT INTO usage_latency_stats (")
		sqlBuilder.WriteString(latencyInsertColumns)
		sqlBuilder.WriteString(") VALUES ")
		args := make([]any, 0, len(batch)*12)
		for index, row := range batch {
			if index > 0 {
				sqlBuilder.WriteByte(',')
			}
			sqlBuilder.WriteString(latencyInsertRowHolder)
			args = append(args,
				row.BucketType,
				timeutil.FormatStorageTime(row.BucketStart),
				row.APIGroupKey,
				row.SampleCount,
				row.MaxTTFTMS,
				row.MaxLatencyMS,
				row.FormatVersion,
				row.TTFTSketch,
				row.LatencySketch,
				row.SamplePoints,
				timeutil.FormatStorageTime(row.CreatedAt),
				timeutil.FormatStorageTime(row.UpdatedAt),
			)
		}
		if err := tx.Exec(sqlBuilder.String(), args...).Error; err != nil {
			return fmt.Errorf("insert latency rows [%d:%d]: %w", start, end, err)
		}
	}
	return nil
}

// validatePreparedLatencyRowHeader 在 O(1) 内校验版本、计数与写入样本上限，消除写入路径上第三次全量 BLOB 解码。
func validatePreparedLatencyRowHeader(row entities.UsageLatencyStat) error {
	if row.FormatVersion != latency.FormatVersion {
		return fmt.Errorf("unsupported format version %d", row.FormatVersion)
	}
	if row.SampleCount < 0 || row.MaxTTFTMS <= 0 || row.MaxLatencyMS <= 0 {
		return fmt.Errorf("invalid latency counters")
	}
	if len(row.TTFTSketch) == 0 || row.TTFTSketch[0] != latency.FormatVersion {
		return fmt.Errorf("invalid TTFT sketch header")
	}
	if len(row.LatencySketch) == 0 || row.LatencySketch[0] != latency.FormatVersion {
		return fmt.Errorf("invalid latency sketch header")
	}
	if len(row.SamplePoints) < 2 || row.SamplePoints[0] != latency.FormatVersion {
		return fmt.Errorf("invalid sample points header")
	}
	sampleCount, readBytes := binary.Uvarint(row.SamplePoints[1:])
	if readBytes <= 0 {
		return fmt.Errorf("invalid sample points count")
	}
	if sampleCount > latency.MaxSamplePoints {
		return fmt.Errorf("has %d sample points above write limit %d", sampleCount, latency.MaxSamplePoints)
	}
	if sampleCount > uint64(row.SampleCount) {
		return fmt.Errorf("latency payload counts do not match sample_count %d", row.SampleCount)
	}
	return nil
}

func latencyRowKey(row entities.UsageLatencyStat) rowKey {
	return rowKey{BucketType: row.BucketType, BucketStart: timeutil.FormatStorageTime(row.BucketStart), APIGroupKey: row.APIGroupKey}
}

func decodeLatencyRow(row entities.UsageLatencyStat) (decodedRow, error) {
	// 表版本和三个 BLOB 版本必须一致，避免部分升级后混合解析。
	if row.FormatVersion != latency.FormatVersion {
		return decodedRow{}, fmt.Errorf("unsupported format version %d", row.FormatVersion)
	}
	if row.SampleCount < 0 || row.MaxTTFTMS <= 0 || row.MaxLatencyMS <= 0 {
		return decodedRow{}, fmt.Errorf("invalid latency counters")
	}
	ttftSketch, err := latency.UnmarshalSketch(row.TTFTSketch)
	if err != nil {
		return decodedRow{}, fmt.Errorf("decode TTFT sketch: %w", err)
	}
	latencySketch, err := latency.UnmarshalSketch(row.LatencySketch)
	if err != nil {
		return decodedRow{}, fmt.Errorf("decode latency sketch: %w", err)
	}
	samplePoints, err := latency.UnmarshalSampleSet(row.SamplePoints)
	if err != nil {
		return decodedRow{}, fmt.Errorf("decode sample points: %w", err)
	}
	// 两个 Sketch 必须覆盖全部样本；兼容读取的旧 BLOB 最多 2500 点，新写入最多 1000 点。
	if ttftSketch.Count() != uint64(row.SampleCount) || latencySketch.Count() != uint64(row.SampleCount) || int64(samplePoints.Count()) > row.SampleCount {
		return decodedRow{}, fmt.Errorf("latency payload counts do not match sample_count %d", row.SampleCount)
	}
	return decodedRow{TTFTSketch: ttftSketch, LatencySketch: latencySketch, SamplePoints: samplePoints}, nil
}

func mergeLatencyEntry(existing entities.UsageLatencyStat, incoming incomingLatencyEntry, hasExisting bool, now time.Time) (entities.UsageLatencyStat, error) {
	if !hasExisting {
		if incoming.hasRaw {
			incoming.raw.CreatedAt = now
			incoming.raw.UpdatedAt = now
			return incoming.raw, nil
		}
		state := latency.RowState{
			BucketType: incoming.bucketType, BucketStart: incoming.bucketAt, APIGroupKey: incoming.apiGroup,
			SampleCount: incoming.samples, MaxTTFTMS: incoming.maxTTFT, MaxLatencyMS: incoming.maxLatency,
			TTFTSketch: incoming.decoded.TTFTSketch, LatencySketch: incoming.decoded.LatencySketch, SamplePoints: incoming.decoded.SamplePoints,
		}
		row, err := state.Encode()
		if err != nil {
			return entities.UsageLatencyStat{}, err
		}
		row.CreatedAt = now
		row.UpdatedAt = now
		return row, nil
	}
	existingDecoded, err := decodeLatencyRow(existing)
	if err != nil {
		return entities.UsageLatencyStat{}, err
	}
	if existing.SampleCount > math.MaxInt64-incoming.samples {
		return entities.UsageLatencyStat{}, fmt.Errorf("sample count overflow")
	}
	if err := existingDecoded.TTFTSketch.Merge(incoming.decoded.TTFTSketch); err != nil {
		return entities.UsageLatencyStat{}, err
	}
	if err := existingDecoded.LatencySketch.Merge(incoming.decoded.LatencySketch); err != nil {
		return entities.UsageLatencyStat{}, err
	}
	if err := existingDecoded.SamplePoints.Merge(incoming.decoded.SamplePoints); err != nil {
		return entities.UsageLatencyStat{}, err
	}
	ttftSketch, err := existingDecoded.TTFTSketch.MarshalBinary()
	if err != nil {
		return entities.UsageLatencyStat{}, err
	}
	latencySketch, err := existingDecoded.LatencySketch.MarshalBinary()
	if err != nil {
		return entities.UsageLatencyStat{}, err
	}
	samplePoints, err := existingDecoded.SamplePoints.MarshalBinary()
	if err != nil {
		return entities.UsageLatencyStat{}, err
	}
	existing.SampleCount += incoming.samples
	existing.MaxTTFTMS = max(existing.MaxTTFTMS, incoming.maxTTFT)
	existing.MaxLatencyMS = max(existing.MaxLatencyMS, incoming.maxLatency)
	existing.FormatVersion = latency.FormatVersion
	existing.TTFTSketch = ttftSketch
	existing.LatencySketch = latencySketch
	existing.SamplePoints = samplePoints
	existing.UpdatedAt = now
	return existing, nil
}
