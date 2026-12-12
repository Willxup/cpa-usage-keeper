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
		// 这里只收到 CPA 管理接口状态，不能根据 502 消息反推凭证鉴权状态。
		message := "CPA plugin quota request failed"
		switch response.StatusCode {
		case http.StatusUnauthorized:
			message = "CPA management authentication failed"
		case http.StatusNotFound:
			var body struct {
				Error string `json:"error"`
			}
			if json.Unmarshal(response.Body, &body) == nil && (body.Error == "auth not found" || body.Error == "quota provider not found for plugin") {
				message = body.Error
			}
		}
		return ProviderOutput{}, ProviderHTTPError{StatusCode: response.StatusCode, Message: message}
	}
	return ProviderOutput{Provider: provider, Result: response}, nil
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
		windows := 0
		for _, row := range rows {
			if row.Scope != "window" || row.RemainingFraction == nil {
				continue
			}
			if *row.RemainingFraction == 0 {
				return InspectionResultStatusLimitReached
			}
			windows++
		}
		if windows == 2 {
			return InspectionResultStatusNormal
		}
	}
	return ""
}

func pluginFact(key, metric string, value *float64) QuotaRow {
	return QuotaRow{Key: key, Scope: "balance", Metric: metric, Remaining: value}
}
