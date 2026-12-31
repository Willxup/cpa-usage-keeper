package latency

import (
	"fmt"
	"sort"
	"time"

	"cpa-usage-keeper/internal/activity"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
)

// aggregateKey 与 usage_latency_stats 的最终唯一键完全一致。
type aggregateKey struct {
	BucketType  entities.UsageLatencyBucketType
	BucketStart time.Time
	APIGroupKey string
}

// aggregateRowBuilder 保存尚未编码的一页内聚合状态。
type aggregateRowBuilder struct {
	SampleCount   int64
	MaxTTFTMS     int64
	MaxLatencyMS  int64
	TTFTSketch    *Sketch
	LatencySketch *Sketch
	SamplePoints  *SampleSet
}

const (
	// HourRetentionDays 为最长 24 小时查询保留三天 hourly 数据。
	HourRetentionDays = 3
	// DayRetentionDays 覆盖页面允许选择的最近 365 个自然日。
	DayRetentionDays = 365
)

// RetentionBucketStartCutoff 返回仍应保留的最早 bucket_start。
func RetentionBucketStartCutoff(bucketType entities.UsageLatencyBucketType, now time.Time) (time.Time, error) {
	if now.IsZero() {
		return time.Time{}, fmt.Errorf("latency retention time is zero")
	}
	normalizedNow := timeutil.NormalizeStorageTime(now)
	switch bucketType {
	case entities.UsageLatencyBucketHour:
		// 按本地钟面减去分秒，避免 time.Truncate 在非整小时 UTC 偏移下产生 xx:15/xx:45 桶。
		return localHourStart(normalizedNow.Add(-HourRetentionDays * 24 * time.Hour)), nil
	case entities.UsageLatencyBucketDay:
		// 365 个自然日包含今天，因此最早一天是本地今天向前 364 天。
		today := time.Date(normalizedNow.Year(), normalizedNow.Month(), normalizedNow.Day(), 0, 0, 0, 0, normalizedNow.Location())
		return today.AddDate(0, 0, -(DayRetentionDays - 1)), nil
	default:
		return time.Time{}, fmt.Errorf("unsupported latency bucket type %q", bucketType)
	}
}

// RowState 保存单页内已聚合且裁剪完成的活对象，供存储层直接合并旧 BLOB 而无需先编码再解码。
type RowState struct {
	BucketType    entities.UsageLatencyBucketType
	BucketStart   time.Time
	APIGroupKey   string
	SampleCount   int64
	MaxTTFTMS     int64
	MaxLatencyMS  int64
	TTFTSketch    *Sketch
	LatencySketch *Sketch
	SamplePoints  *SampleSet
}

// Encode 将活聚合状态编码为持久化实体行，供无旧行直写或兼容路径使用。
func (state RowState) Encode() (entities.UsageLatencyStat, error) {
	ttftSketch, err := state.TTFTSketch.MarshalBinary()
	if err != nil {
		return entities.UsageLatencyStat{}, fmt.Errorf("encode TTFT sketch: %w", err)
	}
	latencySketch, err := state.LatencySketch.MarshalBinary()
	if err != nil {
		return entities.UsageLatencyStat{}, fmt.Errorf("encode latency sketch: %w", err)
	}
	samplePoints, err := state.SamplePoints.MarshalBinary()
	if err != nil {
		return entities.UsageLatencyStat{}, fmt.Errorf("encode latency sample points: %w", err)
	}
	return entities.UsageLatencyStat{
		BucketType: state.BucketType, BucketStart: state.BucketStart, APIGroupKey: state.APIGroupKey,
		SampleCount: state.SampleCount, MaxTTFTMS: state.MaxTTFTMS, MaxLatencyMS: state.MaxLatencyMS,
		FormatVersion: FormatVersion, TTFTSketch: ttftSketch, LatencySketch: latencySketch, SamplePoints: samplePoints,
	}, nil
}

// BuildRowStates 把有效 generate 事件聚合成已排序且每桶仅 Trim 一次的活对象集合。
func BuildRowStates(events []entities.UsageEvent, now time.Time) ([]RowState, error) {
	hourCutoff, err := RetentionBucketStartCutoff(entities.UsageLatencyBucketHour, now)
	if err != nil {
		return nil, err
	}
	dayCutoff, err := RetentionBucketStartCutoff(entities.UsageLatencyBucketDay, now)
	if err != nil {
		return nil, err
	}
	builders := make(map[aggregateKey]*aggregateRowBuilder)
	for _, event := range events {
		// 失败、非 generate、缺少正 TTFT 或非正总延迟都不是 Latency 样本。
		if event.Failed || event.Generate == nil || !*event.Generate || event.TTFTMS == nil || *event.TTFTMS <= 0 || event.LatencyMS <= 0 {
			continue
		}
		timestamp := timeutil.NormalizeStorageTime(event.Timestamp)
		apiGroupKey := activity.NormalizeAPIGroupKey(event.APIGroupKey)
		hourStart := localHourStart(timestamp)
		dayStart := time.Date(timestamp.Year(), timestamp.Month(), timestamp.Day(), 0, 0, 0, 0, timestamp.Location())
		for _, key := range []aggregateKey{
			{BucketType: entities.UsageLatencyBucketHour, BucketStart: hourStart, APIGroupKey: apiGroupKey},
			{BucketType: entities.UsageLatencyBucketDay, BucketStart: dayStart, APIGroupKey: apiGroupKey},
		} {
			// checkpoint 仍覆盖全部事件 ID；只跳过页面已经无法查询的过期存储粒度。
			if key.BucketType == entities.UsageLatencyBucketHour && key.BucketStart.Before(hourCutoff) {
				continue
			}
			if key.BucketType == entities.UsageLatencyBucketDay && key.BucketStart.Before(dayCutoff) {
				continue
			}
			builder := builders[key]
			if builder == nil {
				builder = &aggregateRowBuilder{TTFTSketch: NewSketch(), LatencySketch: NewSketch(), SamplePoints: NewSampleSet()}
				builders[key] = builder
			}
			if err := builder.add(event.ID, *event.TTFTMS, event.LatencyMS); err != nil {
				return nil, fmt.Errorf("build latency row for event %d: %w", event.ID, err)
			}
		}
	}

	states := make([]RowState, 0, len(builders))
	for key, builder := range builders {
		// 整页所有事件累加完成后统一裁剪一次，消除每次 Add 的 O(1000) 建堆开销。
		builder.SamplePoints.Trim()
		states = append(states, RowState{
			BucketType: key.BucketType, BucketStart: key.BucketStart, APIGroupKey: key.APIGroupKey,
			SampleCount: builder.SampleCount, MaxTTFTMS: builder.MaxTTFTMS, MaxLatencyMS: builder.MaxLatencyMS,
			TTFTSketch: builder.TTFTSketch, LatencySketch: builder.LatencySketch, SamplePoints: builder.SamplePoints,
		})
	}
	// 固定写入顺序让 migration/runtime 和失败日志保持可复核。
	sort.Slice(states, func(left, right int) bool {
		if states[left].BucketType != states[right].BucketType {
			return states[left].BucketType < states[right].BucketType
		}
		if !states[left].BucketStart.Equal(states[right].BucketStart) {
			return states[left].BucketStart.Before(states[right].BucketStart)
		}
		return states[left].APIGroupKey < states[right].APIGroupKey
	})
	return states, nil
}

// BuildRows 把有效 generate 事件同时聚合成同表 hour/day rows，输入切片只读。
func BuildRows(events []entities.UsageEvent, now time.Time) ([]entities.UsageLatencyStat, error) {
	states, err := BuildRowStates(events, now)
	if err != nil {
		return nil, err
	}
	// map 转最终行时编码一次；同一页内不反复序列化中间状态。
	rows := make([]entities.UsageLatencyStat, 0, len(states))
	for _, state := range states {
		row, err := state.Encode()
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	return rows, nil
}

func localHourStart(timestamp time.Time) time.Time {
	return timestamp.Add(-time.Duration(timestamp.Minute())*time.Minute - time.Duration(timestamp.Second())*time.Second - time.Duration(timestamp.Nanosecond()))
}

func (builder *aggregateRowBuilder) add(eventID, ttftMS, latencyMS int64) error {
	// 三种表示必须共同成功；任一错误都让整页 BuildRowStates 失败并保持零写入。
	if err := builder.TTFTSketch.Add(ttftMS); err != nil {
		return err
	}
	if err := builder.LatencySketch.Add(latencyMS); err != nil {
		return err
	}
	if err := builder.SamplePoints.AddDeferred(eventID, ttftMS, latencyMS); err != nil {
		return err
	}
	builder.SampleCount++
	if ttftMS > builder.MaxTTFTMS {
		builder.MaxTTFTMS = ttftMS
	}
	if latencyMS > builder.MaxLatencyMS {
		builder.MaxLatencyMS = latencyMS
	}
	return nil
}
