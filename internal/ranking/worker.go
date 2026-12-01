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

// Run 只有计时器和手动唤醒共用的一个执行循环；未参榜时不访问网络。
func (s *Service) Run(ctx context.Context) error {
	delay := s.jitter(10*time.Second, 90*time.Second)
	for {
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		case <-s.wake:
			timer.Stop()
		}
		if ctx.Err() != nil {
			return nil
		}
		disabled, retry, err := s.syncRound(ctx)
		if err != nil {
			logrus.WithError(err).Warn("ranking: daily sync deferred")
		}
		if disabled {
			delay = s.jitter(30*time.Minute, 40*time.Minute)
		} else {
			delay = s.jitter(5*time.Minute, 10*time.Minute)
		}
		delay = max(delay, retry.Sub(s.now()))
	}
}
func (s *Service) syncRound(ctx context.Context) (bool, time.Time, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.store.LoadClient(ctx)
	if err != nil {
		return false, time.Time{}, err
	}
	disabled := c.Status == "disabled"
	if (!disabled && c.Status != "active") || s.now().Before(s.retryAt) {
		return disabled, s.retryAt, nil
	}
	if c.WriterSecret == "" {
		return disabled, time.Time{}, errors.New("ranking credential missing")
	}
	r, err := s.store.LoadReports(ctx)
	if err != nil {
		return disabled, time.Time{}, err
	}
	now := s.now().UTC()
	var firstErr error
	for _, day := range []time.Time{now.AddDate(0, 0, -1), now} {
		if len(c.ActivatedDay) == len(time.DateOnly) && day.Format(time.DateOnly) < c.ActivatedDay {
			continue
		}
		err = s.syncDay(ctx, &c, &r, day)
		if ctx.Err() != nil {
			return c.Status == "disabled", s.retryAt, ctx.Err()
		}
		if err == nil {
			continue
		}
		if isBusiness(err, 403, "client_withdrawn") {
			logrus.Warn("ranking: seat withdrawn")
			return false, time.Time{}, s.clearBinding(ctx, c, "withdrawn")
		}
		if isBusiness(err, 403, "client_disabled") {
			logrus.Warn("ranking: seat disabled")
			if c.Status != "disabled" {
				c.Status = "disabled"
				err = s.store.SaveClient(ctx, c)
			}
			return true, time.Time{}, err
		}
		var remote *HTTPError
		if errors.As(err, &remote) && (remote.Status == 429 || remote.Status == 503) && remote.RetryAfter > 0 {
			s.retryAt = s.now().Add(time.Duration(remote.RetryAfter) * time.Second)
			return c.Status == "disabled", s.retryAt, err
		}
		// 单日失败不妨碍其他开放日上报。
		logrus.WithError(err).WithField("utc_day", day.Format(time.DateOnly)).Warn("ranking: day sync failed")
		if firstErr == nil {
			firstErr = err
		}
	}
	return c.Status == "disabled", time.Time{}, firstErr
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
		if (len(snapshot.Items) == 0 && state.AckedDigest == "") || (attempt == 0 && snapshot.Digest == state.AckedDigest && c.Status != "disabled") {
			return nil
		}
		if state.Revision == math.MaxInt64 {
			return errors.New("ranking revision exhausted")
		}
		state.Revision++
		r.Days[key] = state
		if err := s.store.SaveReports(ctx, *r, s.now()); err != nil {
			return err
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
		err = s.client.PutDailyReport(ctx, c.WriterSecret, key, payload)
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
		state.LastSyncedAt = &now
		state.AckedDigest = snapshot.Digest
		r.Days[key] = state
		if err := s.store.SaveReports(ctx, *r, now); err != nil {
			return err
		}
		if c.Status == "disabled" {
			c.Status = "active"
			return s.store.SaveClient(ctx, *c)
		}
		return nil
	}
	return nil
}
