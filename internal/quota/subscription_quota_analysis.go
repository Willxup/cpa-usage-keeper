package quota

import (
	"context"
	"time"

	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
)

// GetSubscriptionQuotaAnalysis 复制已完成任务的套餐，供尚无持久化套餐的身份使用。
func (s *Service) GetSubscriptionQuotaAnalysis(ctx context.Context) (dto.SubscriptionQuotaAnalysis, error) {
	now := time.Now()
	cached := make(map[string]SubscriptionInfo)
	s.refreshMu.Lock()
	for authIndex, task := range s.refreshTasks {
		if task.Status == RefreshTaskStatusCompleted && task.Quota != nil && task.Quota.Subscription != nil {
			cached[authIndex] = *task.Quota.Subscription
		}
	}
	s.refreshMu.Unlock()
	return repository.BuildSubscriptionQuotaAnalysis(ctx, s.db, now, cached)
}
