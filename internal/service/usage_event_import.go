package service

import (
	"bufio"
	"context"
	"encoding/csv"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

const (
	UsageEventImportMaxRequestBytes = 32 << 20
	usageEventImportRowLimit        = 200_000
	usageEventImportSkippedRowLimit = 100
	usageEventImportBatchSize       = 1000
)

var (
	ErrUsageImportInvalidFile    = errors.New("upload a valid CSV or XLSX file with a header row")
	ErrUsageImportMissingHeaders = errors.New("the file must contain timestamp, model, input_tokens, and output_tokens headers")
	ErrUsageImportInvalidTarget  = errors.New("select an available credential and API key")
	ErrUsageImportRowLimit       = errors.New("the file exceeds the 200,000 data row limit")
	ErrUsageImportFileTooLarge   = errors.New("the upload or its uncompressed XLSX contents exceed the size limit")
	ErrImportBusy                = errors.New("another usage event import is running")
	ErrCostsBusy                 = errors.New("cost statistics are being updated")
)

type UsageEventImportFile struct {
	Name       string
	Reader     io.ReaderAt
	Size       int64
	IdentityID string
	APIKeyID   string
}

// UsageEventImportSkippedRow 是一条被跳过的文件行，行号与表格软件中看到的一致。
type UsageEventImportSkippedRow struct {
	Row    int    `json:"row"`
	Reason string `json:"reason"`
}

type UsageEventImportResult struct {
	TotalRows     int `json:"total_rows"`
	ImportedCount int `json:"imported_count"`
	SkippedCount  int `json:"skipped_count"`
	// SkippedRows 按行号升序最多列出前 100 行，超出部分只计入 SkippedCount。
	SkippedRows []UsageEventImportSkippedRow `json:"skipped_rows"`
	// Incomplete 表示已有批次提交后后续写入失败；重新导入同一文件时已写入记录会按重复跳过。
	Incomplete bool `json:"incomplete,omitempty"`
}

type UsageEventImportService struct {
	sync    *SyncService
	running atomic.Bool
}

func NewUsageEventImportService(sync *SyncService) *UsageEventImportService {
	return &UsageEventImportService{sync: sync}
}

// Import 先限制并发上传，读完请求后再占用价格重算协调许可，避免网络上传拖住重算。
func (s *UsageEventImportService) Import(ctx context.Context, loadFile func() (UsageEventImportFile, error)) (UsageEventImportResult, error) {
	result := UsageEventImportResult{SkippedRows: []UsageEventImportSkippedRow{}}
	if !s.running.CompareAndSwap(false, true) {
		return result, ErrImportBusy
	}
	defer s.running.Store(false)
	now := s.sync.now()
	upload, err := loadFile()
	if err != nil {
		return result, err
	}
	leave, err := s.sync.usageWork.tryEnter(ctx)
	if err != nil {
		return result, err
	}
	defer leave()

	readRow, closeFile, err := openUsageImportFile(ctx, upload)
	if err != nil {
		return result, usageImportReadError(ctx, err)
	}
	defer closeFile()
	_, header, err := readRow()
	if err != nil {
		return result, usageImportReadError(ctx, err)
	}
	columns, err := usageImportColumns(header)
	if err != nil {
		return result, err
	}
	target, err := loadUsageImportTarget(ctx, s.sync.db, upload)
	if err != nil {
		return result, err
	}

	index := newUsageImportDuplicateIndex()
	// 行号和指纹与事件一一对应，查重结束后可就地压缩事件切片。
	var events []entities.UsageEvent
	var candidates []usageImportCandidate
	fields := make(map[string]string, len(columns))
	for {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		row, cells, err := readRow()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return result, usageImportReadError(ctx, err)
		}
		result.TotalRows++
		if result.TotalRows > usageEventImportRowLimit {
			return result, ErrUsageImportRowLimit
		}
		clear(fields)
		invalidCell := false
		for _, cell := range cells {
			if field := columns[cell.column]; field != "" {
				invalidCell = invalidCell || cell.invalid && usageImportReadFields[field]
				fields[field] = cell.text
			}
		}
		if invalidCell {
			result.skip(row, "invalid_field")
			continue
		}
		event, reason := parseUsageImportEvent(fields, now)
		if reason != "" {
			result.skip(row, reason)
			continue
		}
		target.apply(&event)
		execution, fingerprint := usageImportExecution(event), usageImportFingerprint(event)
		if index.contains(execution, fingerprint) {
			result.skip(row, "duplicate")
			continue
		}
		index.add(execution, fingerprint)
		events = append(events, event)
		candidates = append(candidates, usageImportCandidate{row: row, fingerprint: fingerprint})
	}

	if len(events) == 0 {
		return result, nil
	}
	events, err = removeExistingUsageImportEvents(ctx, s.sync.db, events, candidates, index, &result)
	if err != nil || len(events) == 0 {
		return result, err
	}

	resolver := s.sync.pricingCatalog.NewResolver()
	for i := range events {
		fee := resolver.CalculateFee(repository.UsageEventCostSubject(events[i]))
		if fee.TotalCostUSD < 0 || math.IsNaN(fee.TotalCostUSD) || math.IsInf(fee.TotalCostUSD, 0) {
			fee = pricing.FeeResult{}
		}
		events[i].CostUSD = &fee.TotalCostUSD
		events[i].CostAvailable = &fee.Available
	}
	slices.SortStableFunc(events, func(a, b entities.UsageEvent) int { return a.Timestamp.Compare(b.Timestamp) })
	writeDB := s.sync.db.WithContext(ctx).Clauses(dbresolver.Write).Session(&gorm.Session{})

	// 后一批失败或请求取消时，已提交的批次仍需唤醒缓存和后台统计。
	defer func() {
		if result.ImportedCount > 0 {
			s.notifyCommitted(events[:result.ImportedCount], now)
		}
	}()
	for batch := range slices.Chunk(events, usageEventImportBatchSize) {
		if err := writeDB.Transaction(func(tx *gorm.DB) error {
			_, _, err := repository.InsertUsageEvents(tx, batch)
			return err
		}); err != nil {
			result.Incomplete = result.ImportedCount > 0
			return result, fmt.Errorf("commit usage event import batch: %w", err)
		}
		result.ImportedCount += len(batch)
	}
	return result, nil
}

func (s *UsageEventImportService) notifyCommitted(events []entities.UsageEvent, now time.Time) {
	if s.sync.usageAggregation != nil {
		s.sync.usageAggregation.NotifyUsageEventsCommitted(events)
	}
	if s.sync.recentUsage != nil {
		cutoff := now.Add(-5 * time.Hour)
		recentStart := sort.Search(len(events), func(i int) bool { return !events[i].Timestamp.Before(cutoff) })
		if recentStart < len(events) {
			s.sync.recentUsage.TryAppend(events[recentStart:])
		}
	}
	if s.sync.usageEventsLive != nil {
		s.sync.usageEventsLive.NotifyUsageEventsCommitted(events)
	}
}

func (r *UsageEventImportResult) skip(row int, reason string) {
	r.SkippedCount++
	// 库内重复在解析结束后才确认，因此按行号保留最小的前 100 行，而不是按发现顺序截断。
	if len(r.SkippedRows) == usageEventImportSkippedRowLimit {
		if row >= r.SkippedRows[len(r.SkippedRows)-1].Row {
			return
		}
		r.SkippedRows = r.SkippedRows[:len(r.SkippedRows)-1]
	}
	at, _ := slices.BinarySearchFunc(r.SkippedRows, row, func(item UsageEventImportSkippedRow, target int) int { return item.Row - target })
	r.SkippedRows = slices.Insert(r.SkippedRows, at, UsageEventImportSkippedRow{Row: row, Reason: reason})
}

type usageImportCell struct {
	column  int
	text    string
	invalid bool // XLSX 公式错误值，位于导入列时整行按数据有误跳过。
}

// usageImportNextRow 返回下一条非空数据行及其在文件中的行号。
type usageImportNextRow func() (int, []usageImportCell, error)

func openUsageImportFile(ctx context.Context, upload UsageEventImportFile) (usageImportNextRow, func() error, error) {
	if upload.Size > UsageEventImportMaxRequestBytes {
		return nil, nil, ErrUsageImportFileTooLarge
	}
	if upload.Size <= 0 || upload.Reader == nil {
		return nil, nil, ErrUsageImportInvalidFile
	}
	switch strings.ToLower(filepath.Ext(upload.Name)) {
	case ".csv":
		return newUsageImportCSV(io.NewSectionReader(upload.Reader, 0, upload.Size)), func() error { return nil }, nil
	case ".xlsx":
		return newUsageImportXLSX(ctx, upload.Reader, upload.Size)
	default:
		return nil, nil, ErrUsageImportInvalidFile
	}
}

func usageImportReadError(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if errors.Is(err, ErrUsageImportFileTooLarge) {
		return ErrUsageImportFileTooLarge
	}
	return ErrUsageImportInvalidFile
}

func newUsageImportCSV(input io.Reader) usageImportNextRow {
	reader := csv.NewReader(usageImportWithoutBOM(input))
	reader.FieldsPerRecord = -1
	reader.ReuseRecord = true
	var cells []usageImportCell
	return func() (int, []usageImportCell, error) {
		for {
			record, err := reader.Read()
			if err != nil {
				return 0, nil, err
			}
			cells = cells[:0]
			for col, value := range record {
				if !utf8.ValidString(value) {
					return 0, nil, ErrUsageImportInvalidFile
				}
				// 导出时单引号加在原始文本之前，公式起始符之前可能还有空格。
				if after, ok := strings.CutPrefix(value, "'"); ok {
					candidate := strings.TrimLeft(after, " \t\r\n")
					if candidate != "" && strings.ContainsRune("=+-@", rune(candidate[0])) {
						value = after
					}
				}
				if value = strings.TrimSpace(value); value != "" {
					cells = append(cells, usageImportCell{column: col, text: value})
				}
			}
			if len(cells) > 0 {
				// 多行字段以记录起始的物理行为准，与表格软件打开 CSV 时看到的行号一致。
				line, _ := reader.FieldPos(0)
				return line, cells, nil
			}
		}
	}
}

func usageImportWithoutBOM(input io.Reader) *bufio.Reader {
	reader := bufio.NewReader(input)
	const bom = "\xEF\xBB\xBF"
	if prefix, _ := reader.Peek(len(bom)); string(prefix) == bom {
		_, _ = reader.Discard(len(bom))
	}
	return reader
}

func usageImportColumns(header []usageImportCell) (map[int]string, error) {
	columns := make(map[int]string, len(header))
	seen := make(map[string]bool, len(header))
	for _, cell := range header {
		field := strings.ToLower(cell.text)
		if !seen[field] {
			columns[cell.column] = field
			seen[field] = true
		}
	}
	for _, required := range []string{"timestamp", "model", "input_tokens", "output_tokens"} {
		if !seen[required] {
			return nil, ErrUsageImportMissingHeaders
		}
	}
	return columns, nil
}

func usageImportFallbackEventKey(event entities.UsageEvent, fingerprint [32]byte) string {
	if key := firstNonEmpty(event.RequestID, usageImportExecution(event)); key != "" {
		return key
	}
	return hex.EncodeToString(fingerprint[:])
}
