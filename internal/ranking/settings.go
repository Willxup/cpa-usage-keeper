package ranking

import (
	"context"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"encoding/json"
	"fmt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"time"
)

const (
	clientKey = "ranking.client"
	reportKey = "ranking.report_state"
)

type ClientState struct {
	FallbackServerID string `json:"fallback_server_id,omitempty"`
	ServerID         string `json:"server_id,omitempty"`
	ServerIDSource   string `json:"server_id_source,omitempty"`
	WriterSecret     string `json:"writer_secret,omitempty"`
	Status           string `json:"status"`
	ActivatedDay     string `json:"activated_day,omitempty"`
	Seat
	PendingRequestID    string     `json:"pending_request_id,omitempty"`
	PendingAvatarID     string     `json:"pending_avatar_id,omitempty"`
	PendingAuthorizeURL string     `json:"pending_authorize_url,omitempty"`
	PendingExpiresAt    *time.Time `json:"pending_expires_at,omitempty"`
}
type DayState struct {
	Revision     int64      `json:"revision"`
	AckedDigest  string     `json:"acked_digest"`
	LastSyncedAt *time.Time `json:"last_synced_at"`
}
type ReportState struct {
	Days map[string]DayState `json:"days"`
}

type Settings struct{ db *gorm.DB }

func NewSettings(db *gorm.DB) Settings { return Settings{db} }
func (s Settings) load(ctx context.Context, key string, v any) error {
	row, found, err := repository.GetAppSetting(ctx, s.db, key)
	if err != nil || !found {
		return err
	}
	if row.Value == nil || row.ValueType != entities.AppSettingValueTypeJSON {
		return fmt.Errorf("invalid %s setting", key)
	}
	return json.Unmarshal([]byte(*row.Value), v)
}
func (s Settings) save(ctx context.Context, key string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	raw := string(data)
	db := s.db
	// 失败的 SQL 也不能将含有 writer_secret 的绑定参数写入日志。
	if key == clientKey {
		db = db.Session(&gorm.Session{Logger: logger.Discard})
	}
	_, err = repository.UpsertAppSetting(ctx, db, entities.AppSetting{SettingKey: key, ValueType: entities.AppSettingValueTypeJSON, Value: &raw})
	return err
}
func (s Settings) LoadClient(ctx context.Context) (ClientState, error) {
	out := ClientState{Status: "unregistered"}
	err := s.load(ctx, clientKey, &out)
	return out, err
}
func (s Settings) SaveClient(ctx context.Context, v ClientState) error {
	return s.save(ctx, clientKey, v)
}
func (s Settings) LoadReports(ctx context.Context) (ReportState, error) {
	out := ReportState{Days: make(map[string]DayState)}
	err := s.load(ctx, reportKey, &out)
	return out, err
}
func (s Settings) SaveReports(ctx context.Context, v ReportState, now time.Time) error {
	today := now.UTC()
	yesterday := today.AddDate(0, 0, -1).Format(time.DateOnly)
	for d := range v.Days {
		if d != today.Format(time.DateOnly) && d != yesterday {
			delete(v.Days, d)
		}
	}
	return s.save(ctx, reportKey, v)
}
