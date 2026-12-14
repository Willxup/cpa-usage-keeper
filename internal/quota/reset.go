package quota

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"

	"cpa-usage-keeper/internal/repository"

	"gorm.io/gorm"
)

type ResetRequest struct {
	AuthIndex      string  `json:"auth_index"`
	CreditID       *string `json:"credit_id,omitempty"`
	GrantID        string  `json:"grant_id,omitempty"`
	OrganizationID string  `json:"organization_id,omitempty"`
}

type ResetResponse struct {
	AuthIndex      string `json:"authIndex"`
	Code           string `json:"code,omitempty"`
	WindowsReset   int    `json:"windowsReset,omitempty"`
	RecoveryFailed bool   `json:"recoveryFailed,omitempty"`
}

type ResetCreditsRequest struct {
	AuthIndex string `json:"auth_index"`
}

type ResetCreditsResponse struct {
	AuthIndex      string                      `json:"authIndex"`
	AvailableCount *int                        `json:"availableCount"`
	Credits        []CodexRateLimitResetCredit `json:"credits"`
}

func (s *Service) GetResetCredits(ctx context.Context, request ResetCreditsRequest) (ResetCreditsResponse, error) {
	if s == nil {
		return ResetCreditsResponse{}, errors.New("quota service is nil")
	}
	authIndex := strings.TrimSpace(request.AuthIndex)
	if authIndex == "" {
		return ResetCreditsResponse{}, fmt.Errorf("%w: auth_index is required", ErrValidation)
	}
	identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, s.db, authIndex)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ResetCreditsResponse{}, fmt.Errorf("%w: %s", ErrNotFound, authIndex)
		}
		return ResetCreditsResponse{}, err
	}
	resolvedType, handler, ok := s.resolveQuotaHandlerForIdentity(identity)
	if !ok || resolvedType != "codex" {
		return ResetCreditsResponse{}, fmt.Errorf("%w: %s", ErrUnsupportedType, normalizeIdentityType(identity.Provider))
	}
	lister, ok := handler.(ProviderResetCreditLister)
	if !ok {
		return ResetCreditsResponse{}, fmt.Errorf("%w: %s", ErrUnsupportedType, normalizeIdentityType(identity.Provider))
	}
	output, err := lister.ListResetCredits(ctx, ProviderInput{Identity: identity})
	if err != nil {
		return ResetCreditsResponse{}, err
	}
	return ResetCreditsResponse{
		AuthIndex:      authIndex,
		AvailableCount: output.AvailableCount,
		Credits:        output.Credits,
	}, nil
}

func (s *Service) Reset(ctx context.Context, request ResetRequest) (ResetResponse, error) {
	if s == nil {
		return ResetResponse{}, errors.New("quota service is nil")
	}
	authIndex := strings.TrimSpace(request.AuthIndex)
	if authIndex == "" {
		return ResetResponse{}, fmt.Errorf("%w: auth_index is required", ErrValidation)
	}
	if request.CreditID != nil && strings.TrimSpace(*request.CreditID) == "" {
		return ResetResponse{}, fmt.Errorf("%w: credit_id must not be empty", ErrValidation)
	}

	// reset 会真实消费官方次数；同一 auth_index 同时只能有一个请求进入 provider。
	if !s.beginReset(authIndex) {
		return ResetResponse{}, fmt.Errorf("%w: %s", ErrResetInProgress, authIndex)
	}
	defer s.finishReset(authIndex)
	// reset 会消费官方次数，只要求命中当前未删除的 Credential；disabled 仅限制自动刷新，不限制用户手动 reset。
	identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, s.db, authIndex)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ResetResponse{}, fmt.Errorf("%w: %s", ErrNotFound, authIndex)
		}
		return ResetResponse{}, err
	}
	resolvedType, handler, ok := s.resolveQuotaHandlerForIdentity(identity)
	if request.CreditID != nil && (!ok || resolvedType != "codex" || request.GrantID != "" || request.OrganizationID != "") {
		return ResetResponse{}, fmt.Errorf("%w: credit_id is only valid for Codex resets", ErrValidation)
	}
	// Claude 弹窗所选 grant 不能在账号类型改变后误走 Codex 消费。
	if (request.GrantID != "" || request.OrganizationID != "") && (!ok || resolvedType != "claude") {
		return ResetResponse{AuthIndex: authIndex, Code: "unavailable"}, nil
	}
	if ok && resolvedType == "claude" {
		resetter, supported := handler.(ClaudeResetProvider)
		if !supported {
			return ResetResponse{}, ErrUnsupportedType
		}
		output, err := resetter.ResetClaude(ctx, ProviderInput{Identity: identity}, request.GrantID, request.OrganizationID)
		if err != nil {
			return ResetResponse{}, err
		}
		return ResetResponse{AuthIndex: authIndex, Code: output.Code, RecoveryFailed: output.RecoveryFailed}, nil
	}
	if !ok || resolvedType != "codex" {
		return ResetResponse{}, fmt.Errorf("%w: %s", ErrUnsupportedType, normalizeIdentityType(identity.Provider))
	}
	// Codex 沿用现有 reset credit 消费链路。
	resetter, ok := handler.(ProviderResetter)
	if !ok {
		return ResetResponse{}, fmt.Errorf("%w: %s", ErrUnsupportedType, normalizeIdentityType(identity.Provider))
	}
	output, err := resetter.Reset(ctx, ProviderInput{Identity: identity}, request.CreditID)
	if err != nil {
		return ResetResponse{}, err
	}
	return ResetResponse{
		AuthIndex:      authIndex,
		Code:           output.Code,
		WindowsReset:   output.WindowsReset,
		RecoveryFailed: output.RecoveryFailed,
	}, nil
}

func (s *Service) beginReset(authIndex string) bool {
	if s == nil {
		return false
	}
	s.resetMu.Lock()
	defer s.resetMu.Unlock()
	if s.resetInFlight == nil {
		s.resetInFlight = make(map[string]struct{})
	}
	if _, exists := s.resetInFlight[authIndex]; exists {
		return false
	}
	s.resetInFlight[authIndex] = struct{}{}
	return true
}

func (s *Service) finishReset(authIndex string) {
	if s == nil {
		return
	}
	s.resetMu.Lock()
	defer s.resetMu.Unlock()
	delete(s.resetInFlight, authIndex)
}

func newRedeemRequestID() (string, error) {
	// Codex consume 接口要求每次请求携带新的 UUID v4，用于服务端去重和审计。
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}
