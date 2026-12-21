package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
	"cpa-usage-keeper/internal/entities"
)

type pluginQuotaClient interface {
	FetchPluginQuota(context.Context, string, string) (*pluginquota.Response, error)
}

type pluginProvider struct{ caller ManagementClient }

// PluginQuotaSupported 返回 nil 表示不是插件渠道，沿用原有 provider 选择规则。
func PluginQuotaSupported(identity entities.UsageIdentity) *bool {
	provider := normalizeIdentityType(identity.Type)
	// Zen Free 只返回固定渠道名，没有可刷新的额度，即使 CPA 声明了插件。
	if provider == "opencode-zen-free" {
		return new(false)
	}
	id := pluginquota.ID(provider)
	if id == "" {
		return nil
	}
	return new(identity.QuotaPluginID != nil && *identity.QuotaPluginID == id)
}

// ReconcilePluginQuotas 只在完整凭证快照提交后清除丢失能力的任务。
// worker 写回前已有任务指针检查，删除后不会把旧额度重新放进缓存。
func (s *Service) ReconcilePluginQuotas(identities []entities.UsageIdentity) {
	available := make(map[string]string)
	for _, identity := range identities {
		if ok := PluginQuotaSupported(identity); ok != nil && *ok {
			available[strings.TrimSpace(identity.Identity)] = normalizeIdentityType(identity.Type)
		}
	}
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	for index, task := range s.refreshTasks {
		provider := normalizeIdentityType(task.Type)
		if pluginquota.ID(provider) != "" && available[index] != provider {
			delete(s.refreshTasks, index)
		}
	}
}

func (p pluginProvider) Check(ctx context.Context, input ProviderInput) (ProviderOutput, error) {
	client, ok := p.caller.(pluginQuotaClient)
	if !ok {
		return ProviderOutput{}, ErrUnsupportedType
	}
	provider := normalizeIdentityType(input.Identity.Type)
	response, err := client.FetchPluginQuota(ctx, provider, input.Identity.Identity)
	if err != nil {
		if response == nil || response.StatusCode < 400 {
			return ProviderOutput{}, err
		}
		return ProviderOutput{}, ProviderHTTPError{StatusCode: response.StatusCode, Message: pluginQuotaErrorMessage(response)}
	}
	return ProviderOutput{Provider: provider, Result: response}, nil
}

// 只返回固定提示。CPA 包装的插件错误可能带有地址、凭证或响应正文，不能透传，也不能改写巡检状态码。
func pluginQuotaErrorMessage(response *pluginquota.Response) string {
	const failed = "CPA plugin quota request failed"
	if response.StatusCode == http.StatusUnauthorized {
		return "CPA management authentication failed"
	}
	var body struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(response.Body, &body) != nil {
		return failed
	}
	switch response.StatusCode {
	case http.StatusForbidden:
		switch {
		case strings.HasPrefix(body.Error, "IP banned due to too many failed attempts. Try again in "):
			return "CPA management access temporarily restricted"
		case body.Error == "remote management disabled":
			return "CPA remote management disabled"
		case body.Error == "remote management key not set":
			return "CPA management key not configured"
		}
	case http.StatusNotFound:
		switch body.Error {
		case "auth not found":
			return "CPA credential not found"
		case "quota provider not found for plugin":
			return "CPA quota plugin unavailable"
		}
	case http.StatusBadGateway:
		switch body.Error {
		case "failed to fetch quota: invalid zcode credential",
			"failed to fetch quota: invalid WorkBuddy credential",
			"failed to fetch quota: invalid Trae credential",
			"failed to fetch quota: invalid Doubao Work credential",
			"failed to fetch quota: invalid Qoder credential",
			"failed to fetch quota: this Qoder credential has no usage token; sign in again":
			return "Incomplete credential"
		case "failed to fetch quota: WorkBuddy sign-in has expired; sign in again",
			"failed to fetch quota: WorkBuddy AI sign-in has expired; sign in again",
			"failed to fetch quota: Doubao Work sign-in has expired; sign in again":
			return "Credential sign-in expired"
		}
	}
	return failed
}

func pluginSubscription(provider string) subscriptionResolver {
	return func(result any) *SubscriptionInfo {
		data, ok := result.(*pluginquota.Response)
		if !ok || data.Subscription == nil {
			return nil
		}
		sub := data.Subscription
		// 缺少套餐名时插件回退到渠道名，不能覆盖凭证已存套餐。
		if (provider == "qoder" && strings.EqualFold(strings.TrimSpace(sub.Plan), "Qoder")) ||
			(provider == "doubaowork" && strings.EqualFold(strings.TrimSpace(sub.Plan), "Doubao Work")) {
			return nil
		}
		return &SubscriptionInfo{Provider: provider, Plan: sub.Plan, TierName: sub.TierName, TierID: sub.TierID}
	}
}

func normalizePluginQuota(provider string, data *pluginquota.Response) []QuotaRow {
	switch provider {
	case "doubaowork":
		return doubaoWorkRows(data)
	case "trae":
		return traeRows(data)
	case "qoder":
		return qoderRows(data)
	case "workbuddy":
		return workBuddyRows(data)
	case "zcode":
		return zcodeRows(data)
	}
	return nil
}

// 成功响应也可能只有套餐或信息项；空状态沿用已有 unknown 计数。
func pluginInspection(provider string, rows []QuotaRow) InspectionResultStatus {
	switch provider {
	case "trae":
		for _, row := range rows {
			if row.Metric == "unlimited" || (row.Remaining != nil && *row.Remaining > 0) {
				return InspectionResultStatusNormal
			}
			if row.Remaining != nil && *row.Remaining == 0 {
				return InspectionResultStatusLimitReached
			}
		}
	case "qoder", "doubaowork":
		// 仅套餐、仅卡券或所有可见池归零均不能确认账号已被限流。
		for _, row := range rows {
			if row.Metric != "times" && row.Remaining != nil && *row.Remaining > 0 {
				return InspectionResultStatusNormal
			}
		}
	case "workbuddy":
		return inspectWorkBuddy(rows)
	case "zcode":
		// 老套餐只有 5h；按实际返回的有效窗口判断，任一耗尽优先。
		hasWindow := false
		for _, row := range rows {
			if row.Scope != "window" || row.RemainingFraction == nil {
				continue
			}
			if *row.RemainingFraction == 0 {
				return InspectionResultStatusLimitReached
			}
			hasWindow = true
		}
		if hasWindow {
			return InspectionResultStatusNormal
		}
	}
	return ""
}

func pluginFact(key, metric string, value *float64) QuotaRow {
	return QuotaRow{Key: key, Scope: "balance", Metric: metric, Remaining: value}
}
