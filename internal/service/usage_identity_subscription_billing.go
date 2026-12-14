package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"gorm.io/plugin/dbresolver"
)

var (
	// ErrSubscriptionBillingUnsupported 表示目标不是可编辑的认证文件，或当前续订方式不允许该操作。
	ErrSubscriptionBillingUnsupported = errors.New("subscription billing is not supported for this identity")
	// ErrSubscriptionBillingConflict 表示请求基于的到期时间已过时。
	ErrSubscriptionBillingConflict = errors.New("subscription billing changed")
)

// SubscriptionBillingInput 是编辑弹框提交的完整设置；上次续订字段沿用库内值。
type SubscriptionBillingInput struct {
	AutoRenew     bool
	Interval      SubscriptionBillingInterval
	IntervalCount int
	PeriodEnd     time.Time
	// ExpectedPeriodEnd 是编辑框打开时看到的到期时间（已顺延的值），为空表示打开时未设置订阅。
	ExpectedPeriodEnd *time.Time
}

// SubscriptionBillingSnapshot 是续订前的可恢复状态，撤销时由前端原样提交。
type SubscriptionBillingSnapshot struct {
	PeriodEnd     time.Time
	AnchorDay     int
	LastRenewedAt *time.Time
	LastRenewedBy *SubscriptionRenewedBy
}

// UsageIdentitySubscriptionBillingManager 是认证文件订阅计费信息的写入能力。
type UsageIdentitySubscriptionBillingManager interface {
	SetUsageIdentitySubscriptionBilling(context.Context, int64, SubscriptionBillingInput) (entities.UsageIdentity, error)
	ClearUsageIdentitySubscriptionBilling(context.Context, int64) (entities.UsageIdentity, error)
	RenewUsageIdentitySubscriptionBilling(context.Context, int64, time.Time) (entities.UsageIdentity, SubscriptionBillingSnapshot, error)
	UndoUsageIdentitySubscriptionBillingRenewal(context.Context, int64, time.Time, SubscriptionBillingSnapshot) (entities.UsageIdentity, error)
}

// SubscriptionBillingClock 提供响应里即时顺延自动续订所用的时钟，与服务写入路径共用同一时间来源。
type SubscriptionBillingClock interface {
	SubscriptionBillingNow() time.Time
}

func (s *usageIdentityService) SubscriptionBillingNow() time.Time {
	return s.now()
}

// SubscriptionBillingOf 从身份实体还原订阅计费信息；只有认证文件且必需列齐全时才视为已设置。
func SubscriptionBillingOf(item entities.UsageIdentity) (SubscriptionBilling, bool) {
	if item.AuthType != entities.UsageIdentityAuthTypeCredential ||
		item.SubscriptionBillingAutoRenew == nil ||
		item.SubscriptionBillingInterval == nil ||
		item.SubscriptionBillingIntervalCount == nil ||
		item.SubscriptionBillingAnchorDay == nil ||
		item.SubscriptionBillingPeriodEnd == nil {
		return SubscriptionBilling{}, false
	}
	billing := SubscriptionBilling{
		AutoRenew:     *item.SubscriptionBillingAutoRenew,
		Interval:      SubscriptionBillingInterval(*item.SubscriptionBillingInterval),
		IntervalCount: *item.SubscriptionBillingIntervalCount,
		AnchorDay:     *item.SubscriptionBillingAnchorDay,
		PeriodEnd:     *item.SubscriptionBillingPeriodEnd,
		LastRenewedAt: item.SubscriptionBillingLastRenewedAt,
	}
	if item.SubscriptionBillingLastRenewedBy != nil {
		renewedBy := SubscriptionRenewedBy(*item.SubscriptionBillingLastRenewedBy)
		billing.LastRenewedBy = &renewedBy
	}
	return billing, true
}

// ValidateSubscriptionBillingSnapshot 校验撤销请求带回的续订前状态。
func ValidateSubscriptionBillingSnapshot(snapshot SubscriptionBillingSnapshot) error {
	if snapshot.PeriodEnd.IsZero() {
		return fmt.Errorf("%w: previous period end is required", ErrInvalidSubscriptionBilling)
	}
	if snapshot.AnchorDay < 1 || snapshot.AnchorDay > 31 {
		return fmt.Errorf("%w: previous anchor day must be between 1 and 31", ErrInvalidSubscriptionBilling)
	}
	if (snapshot.LastRenewedAt == nil) != (snapshot.LastRenewedBy == nil) {
		return fmt.Errorf("%w: previous last renewal time and source must be set together", ErrInvalidSubscriptionBilling)
	}
	if snapshot.LastRenewedBy != nil && *snapshot.LastRenewedBy != SubscriptionRenewedByManual && *snapshot.LastRenewedBy != SubscriptionRenewedByAuto {
		return fmt.Errorf("%w: previous last renewal source must be manual or auto", ErrInvalidSubscriptionBilling)
	}
	return nil
}

func (s *usageIdentityService) SetUsageIdentitySubscriptionBilling(ctx context.Context, id int64, input SubscriptionBillingInput) (entities.UsageIdentity, error) {
	current, err := s.findEditableSubscriptionBillingIdentity(ctx, id)
	if err != nil {
		return entities.UsageIdentity{}, err
	}
	billing, err := NewSubscriptionBilling(input.AutoRenew, input.Interval, input.IntervalCount, input.PeriodEnd)
	if err != nil {
		return entities.UsageIdentity{}, err
	}
	// 多位管理员同时编辑时，编辑框打开后的状态可能已被他人续订、修改、清除或首次设置；
	// 与打开时看到的不一致就返回冲突，旧草稿不覆盖对方的结果。
	stored, ok := SubscriptionBillingOf(current)
	if !ok {
		if input.ExpectedPeriodEnd != nil {
			return entities.UsageIdentity{}, ErrSubscriptionBillingConflict
		}
		return s.writeSubscriptionBilling(ctx, id, &billing, nil)
	}
	// 读取时自动续订只在响应里顺延，这里按同一时钟顺延库内旧值，得到用户在页面上看到的状态。
	visible, _ := RollForwardSubscriptionBilling(stored, s.now())
	if input.ExpectedPeriodEnd == nil || !visible.PeriodEnd.Equal(*input.ExpectedPeriodEnd) {
		return entities.UsageIdentity{}, ErrSubscriptionBillingConflict
	}
	// 编辑只改设置本身，上次续订记录（包括页面已显示的自动续订）仍由续订按钮和自动顺延维护。
	billing.LastRenewedAt = visible.LastRenewedAt
	billing.LastRenewedBy = visible.LastRenewedBy
	// 月/年周期的到期日仍是原锚点截断后的那天（如锚点 31 日、到期 2 月 28 日）时沿用原锚点，
	// 只改续订方式或周期不会让月底订阅漂成 28 日。锚点只在服务端维护，日周期不使用锚点，不沿用。
	if visible.Interval != SubscriptionBillingIntervalDay && billing.Interval != SubscriptionBillingIntervalDay && subscriptionBillingAnchorFits(visible.AnchorDay, billing.PeriodEnd) {
		billing.AnchorDay = visible.AnchorDay
	}
	// 按读到的库内到期时间条件写入，读写之间有人续订或修改时同样返回冲突。
	return s.writeSubscriptionBilling(ctx, id, &billing, &stored.PeriodEnd)
}

func (s *usageIdentityService) ClearUsageIdentitySubscriptionBilling(ctx context.Context, id int64) (entities.UsageIdentity, error) {
	if _, err := s.findEditableSubscriptionBillingIdentity(ctx, id); err != nil {
		return entities.UsageIdentity{}, err
	}
	return s.writeSubscriptionBilling(ctx, id, nil, nil)
}

func (s *usageIdentityService) RenewUsageIdentitySubscriptionBilling(ctx context.Context, id int64, expectedPeriodEnd time.Time) (entities.UsageIdentity, SubscriptionBillingSnapshot, error) {
	billing, err := s.currentSubscriptionBilling(ctx, id, expectedPeriodEnd)
	if err != nil {
		return entities.UsageIdentity{}, SubscriptionBillingSnapshot{}, err
	}
	if billing.AutoRenew {
		return entities.UsageIdentity{}, SubscriptionBillingSnapshot{}, ErrSubscriptionBillingUnsupported
	}
	previous := SubscriptionBillingSnapshot{
		PeriodEnd:     billing.PeriodEnd,
		AnchorDay:     billing.AnchorDay,
		LastRenewedAt: billing.LastRenewedAt,
		LastRenewedBy: billing.LastRenewedBy,
	}
	// 秒级截断让到期时间和续订时间在界面与条件写中保持同一精度。
	renewed := RenewSubscriptionBilling(billing, s.now().Truncate(time.Second))
	updated, err := s.writeSubscriptionBilling(ctx, id, &renewed, &previous.PeriodEnd)
	if err != nil {
		return entities.UsageIdentity{}, SubscriptionBillingSnapshot{}, err
	}
	return updated, previous, nil
}

func (s *usageIdentityService) UndoUsageIdentitySubscriptionBillingRenewal(ctx context.Context, id int64, expectedPeriodEnd time.Time, previous SubscriptionBillingSnapshot) (entities.UsageIdentity, error) {
	if err := ValidateSubscriptionBillingSnapshot(previous); err != nil {
		return entities.UsageIdentity{}, err
	}
	billing, err := s.currentSubscriptionBilling(ctx, id, expectedPeriodEnd)
	if err != nil {
		return entities.UsageIdentity{}, err
	}
	restored := billing
	restored.PeriodEnd = previous.PeriodEnd
	restored.AnchorDay = previous.AnchorDay
	restored.LastRenewedAt = previous.LastRenewedAt
	restored.LastRenewedBy = previous.LastRenewedBy
	return s.writeSubscriptionBilling(ctx, id, &restored, &billing.PeriodEnd)
}

// rollForwardAutoRenewSubscriptions 把到期的自动续订写回下一期；按到期时间排序依赖库内值，其他读取只在响应里即时顺延。
func (s *usageIdentityService) rollForwardAutoRenewSubscriptions(ctx context.Context) error {
	now := s.now()
	due, err := repository.ListDueAutoRenewSubscriptionBillings(ctx, s.db, now)
	if err != nil {
		return err
	}
	for _, item := range due {
		billing, ok := SubscriptionBillingOf(item)
		if !ok {
			continue
		}
		rolled, changed := RollForwardSubscriptionBilling(billing, now)
		if !changed {
			continue
		}
		err := repository.SetUsageIdentitySubscriptionBilling(ctx, s.db, item.ID, subscriptionBillingColumns(rolled), &billing.PeriodEnd)
		// 并发请求已顺延或用户刚改过设置时，以对方写入的结果为准。
		if err != nil && !errors.Is(err, repository.ErrUsageIdentitySubscriptionBillingConflict) {
			return fmt.Errorf("roll forward subscription billing for identity %d: %w", item.ID, err)
		}
	}
	return nil
}

func (s *usageIdentityService) findEditableSubscriptionBillingIdentity(ctx context.Context, id int64) (entities.UsageIdentity, error) {
	if id <= 0 {
		return entities.UsageIdentity{}, ErrInvalidID
	}
	item, err := repository.FindUsageIdentityByID(ctx, s.db.Clauses(dbresolver.Write), id)
	if err != nil {
		return entities.UsageIdentity{}, err
	}
	if item.AuthType != entities.UsageIdentityAuthTypeCredential || item.IsDeleted {
		return entities.UsageIdentity{}, ErrSubscriptionBillingUnsupported
	}
	return item, nil
}

func (s *usageIdentityService) currentSubscriptionBilling(ctx context.Context, id int64, expectedPeriodEnd time.Time) (SubscriptionBilling, error) {
	item, err := s.findEditableSubscriptionBillingIdentity(ctx, id)
	if err != nil {
		return SubscriptionBilling{}, err
	}
	billing, ok := SubscriptionBillingOf(item)
	if !ok || !billing.PeriodEnd.Equal(expectedPeriodEnd) {
		return SubscriptionBilling{}, ErrSubscriptionBillingConflict
	}
	return billing, nil
}

func (s *usageIdentityService) writeSubscriptionBilling(ctx context.Context, id int64, billing *SubscriptionBilling, expectedPeriodEnd *time.Time) (entities.UsageIdentity, error) {
	var columns *repository.UsageIdentitySubscriptionBillingColumns
	if billing != nil {
		columns = subscriptionBillingColumns(*billing)
	}
	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, s.db, id, columns, expectedPeriodEnd); err != nil {
		if errors.Is(err, repository.ErrUsageIdentitySubscriptionBillingConflict) {
			return entities.UsageIdentity{}, ErrSubscriptionBillingConflict
		}
		return entities.UsageIdentity{}, err
	}
	return repository.FindUsageIdentityByID(ctx, s.db.Clauses(dbresolver.Write), id)
}

func subscriptionBillingColumns(billing SubscriptionBilling) *repository.UsageIdentitySubscriptionBillingColumns {
	columns := &repository.UsageIdentitySubscriptionBillingColumns{
		AutoRenew:     billing.AutoRenew,
		Interval:      string(billing.Interval),
		IntervalCount: billing.IntervalCount,
		AnchorDay:     billing.AnchorDay,
		PeriodEnd:     billing.PeriodEnd,
		LastRenewedAt: billing.LastRenewedAt,
	}
	if billing.LastRenewedBy != nil {
		renewedBy := string(*billing.LastRenewedBy)
		columns.LastRenewedBy = &renewedBy
	}
	return columns
}
