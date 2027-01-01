package ranking

import (
	"context"
	"cpa-usage-keeper/internal/repository"
	"encoding/json"
	"errors"
	"github.com/sirupsen/logrus"
	"math"
	"time"
)

var errRankingBindingChanged = errors.New("ranking seat binding changed during sync")

type syncRoundOutcome struct {
	park     bool
	disabled bool
	retryAt  time.Time
}

// Run 只有计时器和手动唤醒共用的一个执行循环；未参榜或已退榜时直接挂起等待唤醒，零定时器与零 DB 空轮询。
func (s *Service) Run(ctx context.Context) error {
	park := s.shouldParkWorker(ctx)
	var delay time.Duration
	if !park {
		delay = s.jitter(10*time.Second, 90*time.Second)
	}
	for {
		if park {
			select {
			case <-ctx.Done():
				return nil
			case <-s.wake:
			}
		} else {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-timer.C:
			case <-s.wake:
				timer.Stop()
			}
		}
		if ctx.Err() != nil {
			return nil
		}
		outcome, err := s.syncRound(ctx)
		if err != nil {
			logrus.WithError(err).Warn("ranking: daily sync deferred")
		}
		park = outcome.park
		if park {
			continue
		}
		if outcome.disabled {
			delay = s.jitter(30*time.Minute, 40*time.Minute)
		} else {
			delay = s.jitter(5*time.Minute, 10*time.Minute)
		}
		delay = max(delay, outcome.retryAt.Sub(s.now()))
	}
}

func (s *Service) shouldParkWorker(ctx context.Context) bool {
	s.mu.Lock()
	c, err := s.store.LoadClient(ctx)
	s.mu.Unlock()
	return err == nil && c.Status != "active" && c.Status != "disabled"
}

// withClientLock 在短锁下重载并校验当前席位绑定；若未退榜或换绑则执行局部状态更新。
func (s *Service) withClientLock(ctx context.Context, expectedSecret string, fn func(*ClientState) error) (ClientState, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	latest, err := s.store.LoadClient(ctx)
	if err != nil {
		return ClientState{}, false, err
	}
	if latest.WriterSecret != expectedSecret || (latest.Status != "active" && latest.Status != "disabled") {
		return latest, false, nil
	}
	return latest, true, fn(&latest)
}

func (s *Service) syncRound(ctx context.Context) (syncRoundOutcome, error) {
	// syncMu 串行化后台周期与手动触发；远端 HTTP 与快照扫描期间释放 s.mu，防止阻塞 /api/ranking/status。
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	s.mu.Lock()
	c, err := s.store.LoadClient(ctx)
	retryAt := s.retryAt
	s.mu.Unlock()
	if err != nil {
		return syncRoundOutcome{}, err
	}
	disabled := c.Status == "disabled"
	if !disabled && c.Status != "active" {
		return syncRoundOutcome{park: true}, nil
	}
	if s.now().Before(retryAt) {
		return syncRoundOutcome{disabled: disabled, retryAt: retryAt}, nil
	}
	if c.WriterSecret == "" {
		return syncRoundOutcome{disabled: disabled}, errors.New("ranking credential missing")
	}
	s.mu.Lock()
	r, err := s.store.LoadReports(ctx)
	s.mu.Unlock()
	if err != nil {
		return syncRoundOutcome{disabled: disabled}, err
	}
	now := s.now().UTC()
	var firstErr error
	for _, day := range []time.Time{now.AddDate(0, 0, -1), now} {
		if len(c.ActivatedDay) == len(time.DateOnly) && day.Format(time.DateOnly) < c.ActivatedDay {
			continue
		}
		err = s.syncDay(ctx, &c, &r, day)
		if ctx.Err() != nil {
			s.mu.Lock()
			curRetryAt := s.retryAt
			s.mu.Unlock()
			return syncRoundOutcome{disabled: c.Status == "disabled", retryAt: curRetryAt}, ctx.Err()
		}
		if err == nil {
			continue
		}
		if errors.Is(err, errRankingBindingChanged) {
			return syncRoundOutcome{park: c.Status != "active" && c.Status != "disabled", disabled: c.Status == "disabled"}, nil
		}
		if isBusiness(err, 403, "client_withdrawn") {
			logrus.Warn("ranking: seat withdrawn")
			_, _, clearErr := s.withClientLock(ctx, c.WriterSecret, func(latest *ClientState) error {
				return s.clearBinding(ctx, *latest, "withdrawn")
			})
			return syncRoundOutcome{park: clearErr == nil}, clearErr
		}
		if isBusiness(err, 403, "client_disabled") {
			logrus.Warn("ranking: seat disabled")
			_, _, saveErr := s.withClientLock(ctx, c.WriterSecret, func(latest *ClientState) error {
				if latest.Status == "disabled" {
					return nil
				}
				latest.Status = "disabled"
				return s.store.SaveClient(ctx, *latest)
			})
			return syncRoundOutcome{disabled: true}, saveErr
		}
		var remote *HTTPError
		if errors.As(err, &remote) && (remote.Status == 429 || remote.Status == 503) && remote.RetryAfter > 0 {
			nextRetry := s.now().Add(time.Duration(remote.RetryAfter) * time.Second)
			s.mu.Lock()
			s.retryAt = nextRetry
			s.mu.Unlock()
			return syncRoundOutcome{disabled: c.Status == "disabled", retryAt: nextRetry}, err
		}
		// 单日失败不妨碍其他开放日上报。
		logrus.WithError(err).WithField("utc_day", day.Format(time.DateOnly)).Warn("ranking: day sync failed")
		if firstErr == nil {
			firstErr = err
		}
	}
	return syncRoundOutcome{disabled: c.Status == "disabled"}, firstErr
}

func (s *Service) syncDay(ctx context.Context, c *ClientState, r *ReportState, day time.Time) error {
	key := day.Format(time.DateOnly)
	state := r.Days[key]
	for attempt := 0; attempt < 2; attempt++ {
		// 冲突后重新读取完整快照；部分扫描、查询错误或取消绝不转为空数组发送。
		snapshot, err := repository.LoadRankingSnapshot(ctx, s.db, day)
		if err != nil {
			return err
		}
		var skip bool
		writerSecret := c.WriterSecret
		latest, valid, err := s.withClientLock(ctx, writerSecret, func(latest *ClientState) error {
			*c = *latest
			if (len(snapshot.Items) == 0 && state.AckedDigest == "") || (attempt == 0 && snapshot.Digest == state.AckedDigest && c.Status != "disabled") {
				skip = true
				return nil
			}
			if state.Revision == math.MaxInt64 {
				return errors.New("ranking revision exhausted")
			}
			state.Revision++
			r.Days[key] = state
			return s.store.SaveReports(ctx, *r, s.now())
		})
		if err != nil {
			return err
		}
		if !valid {
			*c = latest
			return errRankingBindingChanged
		}
		if skip {
			return nil
		}

		payload, err := json.Marshal(struct {
			Version         int                      `json:"schema_version"`
			Revision        int64                    `json:"revision,string"`
			ReportingClient string                   `json:"reporting_client"`
			Items           []repository.RankingItem `json:"items"`
		}{1, state.Revision, ReportingClient, snapshot.Items})
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		// 远端 HTTP 上报全程不持有 s.mu，确保 /api/ranking/status 与并发退榜立即响应。
		err = s.client.PutDailyReport(ctx, writerSecret, key, payload)
		var remote *HTTPError
		if attempt == 0 && errors.As(err, &remote) && remote.Status == 409 && remote.Code == "revision_conflict" {
			n, parseErr := remote.Revision.Int64()
			if parseErr == nil && n >= 0 {
				state.Revision = max(state.Revision, n)
				continue
			}
		}
		if err != nil {
			return err
		}
		now := s.now().UTC()
		latest, valid, err = s.withClientLock(ctx, writerSecret, func(latest *ClientState) error {
			state.LastSyncedAt = &now
			state.AckedDigest = snapshot.Digest
			r.Days[key] = state
			if err := s.store.SaveReports(ctx, *r, now); err != nil {
				return err
			}
			if latest.Status == "disabled" {
				latest.Status = "active"
				return s.store.SaveClient(ctx, *latest)
			}
			return nil
		})
		*c = latest
		if err != nil {
			return err
		}
		if !valid {
			return errRankingBindingChanged
		}
		return nil
	}
	return nil
}
