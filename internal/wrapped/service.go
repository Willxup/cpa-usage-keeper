package wrapped

import (
	"context"
	"sync"
	"time"

	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

// Service 只读，不启动后台任务，也不写数据库。
type Service struct {
	db *gorm.DB

	// 扫描原始请求要几秒，同一天只做一次；锁同时让并发打开的页面共用这一次结果。
	mu         sync.Mutex
	highlights Highlights
	key        highlightsKey
}

type highlightsKey struct {
	year int
	day  timeutil.CivilDate
}

func NewService(db *gorm.DB) *Service {
	return &Service{db: db}
}

// Summary 每次都实时汇总。
func (s *Service) Summary(ctx context.Context, year int) (Summary, error) {
	return loadSummary(ctx, s.db, year)
}

// Highlights 当天首次调用时扫描原始请求，之后直接返回内存里的结果。
func (s *Service) Highlights(ctx context.Context, year int) (Highlights, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := highlightsKey{year: year, day: timeutil.DateOf(timeutil.NormalizeStorageTime(time.Now()))}
	if s.key == key {
		return s.highlights, nil
	}
	highlights, err := loadHighlights(ctx, s.db, year)
	if err != nil {
		return Highlights{}, err
	}
	s.highlights, s.key = highlights, key
	return highlights, nil
}
