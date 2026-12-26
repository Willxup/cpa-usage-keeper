package wrapped

import (
	"context"

	"gorm.io/gorm"
)

// Service 只读，不启动后台任务，也不写数据库。
type Service struct {
	db *gorm.DB
}

func NewService(db *gorm.DB) *Service {
	return &Service{db: db}
}

func (s *Service) Summary(ctx context.Context, year int) (Summary, error) {
	return loadSummary(ctx, s.db, year)
}
