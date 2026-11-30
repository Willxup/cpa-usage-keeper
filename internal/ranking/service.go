package ranking

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"github.com/sirupsen/logrus"
	"golang.org/x/sync/singleflight"
	"gorm.io/gorm"
	randv2 "math/rand/v2"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrInvalidRequest = errors.New("invalid ranking request")
	ErrState          = errors.New("operation not allowed in current ranking state")
	ErrAvatarNotFound = errors.New("avatar not found")
)

type IdentitySource interface {
	FetchServerID(context.Context) (string, error)
}
type Options struct {
	BaseURL string
	Now     func() time.Time
	Jitter  func(time.Duration, time.Duration) time.Duration
}
type Service struct {
	db          *gorm.DB
	store       Settings
	identity    IdentitySource
	client      *Client
	now         func() time.Time
	jitter      func(time.Duration, time.Duration) time.Duration
	mu          sync.Mutex
	wake        chan struct{}
	triggerMu   sync.Mutex
	lastTrigger time.Time
	retryAt     time.Time
	cacheMu     sync.Mutex
	cache       map[string]cacheEntry
	flight      singleflight.Group
}

func NewService(db *gorm.DB, identity IdentitySource, opt Options) *Service {
	if opt.Now == nil {
		opt.Now = time.Now
	}
	if opt.Jitter == nil {
		opt.Jitter = func(lo, hi time.Duration) time.Duration { return lo + randv2.N(hi-lo+1) }
	}
	return &Service{db: db, store: NewSettings(db), identity: identity, client: NewClient(opt.BaseURL), now: opt.Now, jitter: opt.Jitter, wake: make(chan struct{}, 1), cache: make(map[string]cacheEntry)}
}

type Status struct {
	Status         string `json:"status"`
	ServerID       string `json:"server_id"`
	ServerIDSource string `json:"server_id_source"`
	Seat
	PendingAuthorizeURL string     `json:"pending_authorize_url"`
	PendingExpiresAt    *time.Time `json:"pending_expires_at"`
	TodaySyncedAt       *time.Time `json:"today_synced_at"`
	YesterdaySyncedAt   *time.Time `json:"yesterday_synced_at"`
}
type Authorization struct {
	AuthorizeURL string    `json:"authorize_url"`
	ExpiresAt    time.Time `json:"expires_at"`
}
type Completion struct {
	Status     string `json:"status"`
	RetryAfter int    `json:"retry_after_seconds,omitempty"`
	HTTPStatus int    `json:"-"`
}

func (c *ClientState) clearPending() {
	c.PendingRequestID = ""
	c.PendingAvatarID = ""
	c.PendingAuthorizeURL = ""
	c.PendingExpiresAt = nil
}
func (s *Service) Status(ctx context.Context) (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.store.LoadClient(ctx)
	if err != nil {
		return Status{}, err
	}
	reports, err := s.store.LoadReports(ctx)
	if err != nil {
		return Status{}, err
	}
	now := s.now().UTC()
	if c.Status == "pending_oauth" && c.PendingExpiresAt != nil && !now.Before(*c.PendingExpiresAt) {
		c.Status = "unregistered"
		c.clearPending()
	}
	return Status{Status: c.Status, ServerID: c.ServerID, ServerIDSource: c.ServerIDSource, Seat: c.Seat, PendingAuthorizeURL: c.PendingAuthorizeURL, PendingExpiresAt: c.PendingExpiresAt, TodaySyncedAt: reports.Days[now.Format(time.DateOnly)].LastSyncedAt, YesterdaySyncedAt: reports.Days[now.AddDate(0, 0, -1).Format(time.DateOnly)].LastSyncedAt}, nil
}

func validReturnURL(raw string) bool {
	if strings.TrimSpace(raw) == "" {
		return true
	}
	u, err := url.Parse(raw)
	if err != nil || strings.ContainsAny(raw, " \\") || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	if port := u.Port(); port != "" {
		_, err = strconv.ParseUint(port, 10, 16)
	}
	return err == nil
}
func newServerID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func (s *Service) StartRegistration(ctx context.Context, avatarID, returnTo string) (Authorization, error) {
	returnTo = strings.TrimSpace(returnTo)
	if !validReturnURL(returnTo) {
		return Authorization{}, ErrInvalidRequest
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.store.LoadClient(ctx)
	if err != nil {
		return Authorization{}, err
	}
	switch c.Status {
	case "unregistered", "pending_oauth", "withdrawn":
	default:
		return Authorization{}, ErrState
	}
	now := s.now().UTC()
	if c.Status == "pending_oauth" && c.PendingExpiresAt != nil && !now.Before(*c.PendingExpiresAt) {
		c.Status = "unregistered"
		c.clearPending()
	}
	// 未绑定密钥和本轮身份先落盘；即使 start 响应丢失也能用同一凭据重开。
	if c.ServerID == "" {
		var id string
		if s.identity != nil {
			id, err = s.identity.FetchServerID(ctx)
			if err != nil {
				logrus.WithError(err).Warn("ranking: CPA identity unavailable; using local UUID")
			}
		}
		if id != "" && err == nil {
			c.ServerID = id
			c.ServerIDSource = "cpa"
		} else {
			if c.FallbackServerID == "" {
				c.FallbackServerID = newServerID()
			}
			c.ServerID = c.FallbackServerID
			c.ServerIDSource = "fallback"
		}
	}
	if c.WriterSecret == "" {
		var raw [32]byte
		rand.Read(raw[:])
		c.WriterSecret = base64.RawURLEncoding.EncodeToString(raw[:])
	}
	if err := s.store.SaveClient(ctx, c); err != nil {
		return Authorization{}, err
	}
	if avatarID == "" && c.Status == "pending_oauth" {
		avatarID = c.PendingAvatarID
	}
	ans, err := s.client.StartRegistration(ctx, c.WriterSecret, StartRequest{c.ServerID, returnTo, avatarID})
	if err != nil {
		return Authorization{}, err
	}
	expires := s.now().UTC().Add(10 * time.Minute)
	c.Status = "pending_oauth"
	c.PendingRequestID = ans.RequestID
	c.PendingAvatarID = avatarID
	c.PendingAuthorizeURL = ans.AuthorizeURL
	c.PendingExpiresAt = &expires
	return Authorization{ans.AuthorizeURL, expires}, s.store.SaveClient(ctx, c)
}
func (s *Service) CompleteRegistration(ctx context.Context) (Completion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.store.LoadClient(ctx)
	if err != nil {
		return Completion{}, err
	}
	if c.Status == "active" {
		return Completion{Status: "active", HTTPStatus: 200}, nil
	}
	if c.Status != "pending_oauth" {
		return Completion{}, ErrState
	}
	ans, err := s.client.CompleteRegistration(ctx, c.WriterSecret, c.PendingRequestID)
	if err != nil {
		switch {
		case isBusiness(err, 410, "registration_request_expired"),
			isBusiness(err, 403, "github_authorization_denied"),
			isBusiness(err, 403, "client_disabled"),
			isBusiness(err, 503, "registration_closed"):
			// 注册未完成前上游不会绑定密钥，回退为未注册以便恢复开放或解封后正常发起授权。
			c.Status = "unregistered"
			c.clearPending()
			if saveErr := s.store.SaveClient(ctx, c); saveErr != nil {
				return Completion{}, saveErr
			}
		case isBusiness(err, 403, "client_withdrawn"):
			if clearErr := s.clearBinding(ctx, c, "withdrawn"); clearErr != nil {
				return Completion{}, clearErr
			}
		}
		return Completion{}, err
	}
	if ans.Status == 202 {
		return Completion{"pending_oauth", ans.RetryAfter, 202}, nil
	}
	c.Status = "active"
	c.ActivatedDay = s.now().UTC().Format(time.DateOnly)
	c.Seat = ans.Seat
	c.clearPending()
	if err := s.store.SaveClient(ctx, c); err != nil {
		return Completion{}, err
	}
	s.clearLeaderboardCache()
	s.signal()
	return Completion{Status: "active", HTTPStatus: ans.Status}, nil
}
func (s *Service) CancelPendingRegistration(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.store.LoadClient(ctx)
	if err != nil {
		return err
	}
	if c.Status == "unregistered" {
		return nil
	}
	if c.Status != "pending_oauth" {
		return ErrState
	}
	c.Status = "unregistered"
	c.clearPending()
	return s.store.SaveClient(ctx, c)
}
func (s *Service) Withdraw(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.store.LoadClient(ctx)
	if err != nil {
		return err
	}
	if c.Status == "unregistered" || c.Status == "withdrawn" {
		return nil
	}
	if c.Status != "active" && c.Status != "disabled" {
		return ErrState
	}
	if err := s.client.Withdraw(ctx, c.WriterSecret); err != nil && !isBusiness(err, 403, "client_withdrawn") {
		return err
	}
	s.clearLeaderboardCache()
	return s.clearBinding(ctx, c, "unregistered")
}
func (s *Service) clearLeaderboardCache() {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	for k := range s.cache {
		if k != "avatars" {
			delete(s.cache, k)
		}
	}
}
func (s *Service) clearBinding(ctx context.Context, c ClientState, status string) error {
	// 两个设置同事务清除，不让旧席位的游标影响下次参榜。
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		store := NewSettings(tx)
		if err := store.SaveClient(ctx, ClientState{FallbackServerID: c.FallbackServerID, Status: status}); err != nil {
			return err
		}
		return store.SaveReports(ctx, ReportState{Days: map[string]DayState{}}, s.now())
	})
	if err == nil {
		s.retryAt = time.Time{}
	}
	return err
}
func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}
func (s *Service) TriggerSync(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.triggerMu.Lock()
	now := s.now()
	allowed := s.lastTrigger.IsZero() || now.Sub(s.lastTrigger) >= 10*time.Second
	if allowed {
		s.lastTrigger = now
	}
	s.triggerMu.Unlock()
	if !allowed {
		return nil
	}
	_, _, err := s.syncRound(ctx)
	return err
}
