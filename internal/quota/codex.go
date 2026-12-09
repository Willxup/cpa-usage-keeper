package quota

import (
	"context"
	"net/url"
	"strings"
	"time"

	"cpa-usage-keeper/internal/cpa/dto/apicall"
	"cpa-usage-keeper/internal/entities"

	"github.com/sirupsen/logrus"
)

type codexProvider struct {
	caller ManagementClient
	config APICallConfig
}

func NewCodexProvider(caller ManagementClient, config APICallConfig) ProviderHandler {
	return codexProvider{caller: caller, config: config}
}

func (p codexProvider) Check(ctx context.Context, input ProviderInput) (ProviderOutput, error) {
	// 官方接口已允许不带账号 ID；同步到账号时追加 header，否则只使用通用认证头刷新限额。
	headers := copyHeaders(p.config.Headers)
	if accountID := optionalAccountID(input.Identity.AccountID); accountID != "" {
		headers = mergeHeaders(headers, map[string]string{"Chatgpt-Account-Id": accountID})
	}
	// 统一调用 CPA api-call，由后端补齐固定 URL/header 和当前账号的动态 header。
	request := apicall.Request{
		AuthIndex: input.Identity.Identity,
		Method:    p.config.Method,
		URL:       p.config.URL,
		Header:    headers,
	}
	response, err := p.caller.CallManagementAPI(ctx, request)
	if err != nil {
		return ProviderOutput{}, err
	}
	usage, err := parseCodexUsagePayload(response)
	if err != nil {
		return ProviderOutput{}, err
	}
	observedAt := time.Now()
	// usage 未明确给出 reset credit 数量时，按 CPAMC 的 best-effort 语义补查详情接口；明确 0 不触发额外请求。
	if usage.RateLimitResetCredits == nil || usage.RateLimitResetCredits.AvailableCount == nil {
		credits, creditsErr := p.ListResetCredits(ctx, input)
		if creditsErr == nil {
			availableCount := credits.AvailableCount
			// 兼容详情接口只有可用 credit 明细而缺少聚合 count 的响应。
			if availableCount == nil && len(credits.Credits) > 0 {
				count := len(credits.Credits)
				availableCount = &count
			}
			if availableCount != nil {
				count := *availableCount
				usage.RateLimitResetCredits = &CodexRateLimitResetCredits{AvailableCount: &count}
			}
		}
	}
	return ProviderOutput{Provider: "codex", Result: CodexResult{Usage: usage}, ObservedAt: observedAt}, nil
}

// FetchSubscriptionActiveUntil 是主动刷新附带的可选查询；失败不影响已取得的额度。
func (p codexProvider) FetchSubscriptionActiveUntil(ctx context.Context, input ProviderInput) *time.Time {
	accountID := optionalAccountID(input.Identity.AccountID)
	if accountID == "" {
		return nil
	}
	response, err := p.caller.CallManagementAPI(ctx, apicall.Request{
		AuthIndex: input.Identity.Identity,
		Method:    "GET",
		URL:       CodexSubscriptionsURL + "?account_id=" + url.QueryEscape(accountID),
		Header:    p.requestHeaders(input.Identity),
	})
	if err != nil {
		return nil
	}
	return parseCodexSubscriptionActiveUntil(response)
}

func optionalAccountID(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}

func (p codexProvider) Reset(ctx context.Context, input ProviderInput, creditID *string) (ProviderResetOutput, error) {
	headers := p.requestHeaders(input.Identity)
	// reset 与普通限额刷新共用同一份 auth header，但调用官方 consume 端点消费一次 reset credit。
	redeemRequestID, err := newRedeemRequestID()
	if err != nil {
		return ProviderResetOutput{}, err
	}
	data := map[string]string{"redeem_request_id": redeemRequestID}
	if creditID != nil {
		data["credit_id"] = *creditID
	}
	request := apicall.Request{
		AuthIndex: input.Identity.Identity,
		Method:    "POST",
		URL:       CodexRateLimitResetCreditsConsumeURL,
		Header:    headers,
		Data:      data,
	}
	response, err := p.caller.CallManagementAPI(ctx, request)
	if err != nil {
		return ProviderResetOutput{}, err
	}
	output, err := parseCodexResetCreditResponse(response)
	if err != nil || output.Code != "reset" {
		return output, err
	}
	// 官方重置已消费次数；随后清除 CPA 的路由冷却，失败只标记部分成功，避免重复消费。
	if err := p.caller.ResetQuota(ctx, input.Identity.Identity); err != nil {
		output.RecoveryFailed = true
		logrus.WithError(err).WithField("auth_index", input.Identity.Identity).Warn("Codex quota reset succeeded but CPA account recovery failed")
	}
	return output, nil
}

func (p codexProvider) ListResetCredits(ctx context.Context, input ProviderInput) (ProviderResetCreditsOutput, error) {
	// 过期明细只由弹窗按需调用，不进入手动、自动或 Header quota cache 链路。
	headers := mergeHeaders(p.requestHeaders(input.Identity), map[string]string{
		"Accept":      "application/json",
		"OpenAI-Beta": "codex-1",
		"Originator":  "Codex Desktop",
	})
	response, err := p.caller.CallManagementAPI(ctx, apicall.Request{
		AuthIndex: input.Identity.Identity,
		Method:    "GET",
		URL:       CodexRateLimitResetCreditsURL,
		Header:    headers,
	})
	if err != nil {
		return ProviderResetCreditsOutput{}, err
	}
	return parseCodexResetCreditsResponse(response)
}

func (p codexProvider) requestHeaders(identity entities.UsageIdentity) map[string]string {
	headers := copyHeaders(p.config.Headers)
	if accountID := optionalAccountID(identity.AccountID); accountID != "" {
		headers = mergeHeaders(headers, map[string]string{"Chatgpt-Account-Id": accountID})
	}
	return headers
}
