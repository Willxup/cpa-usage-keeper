package quota

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"

	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
	"cpa-usage-keeper/internal/timeutil"
)

const (
	quotaWindowFiveHourSeconds     int64 = 5 * 60 * 60
	quotaWindowSevenDaySeconds     int64 = 7 * 24 * 60 * 60
	quotaWindowThirtyDaySeconds    int64 = 30 * 24 * 60 * 60
	quotaWindowAverageMonthSeconds int64 = 365 * 24 * 60 * 60 / 12
	antigravityGeminiGroupKey            = "antigravity-gemini-models"
	antigravityClaudeGPTGroupKey         = "antigravity-claude-and-gpt-models"
)

func NormalizeQuotaRows(output ProviderOutput) []QuotaRow {
	// 不在 provider 层强行统一原始结构，只在出口处转换为前端展示需要的 quota rows。
	switch result := output.Result.(type) {
	case *pluginquota.Response:
		return normalizePluginQuota(output.Provider, result)
	case AntigravityResult:
		return normalizeAntigravityQuotaRows(result)
	case *AntigravityResult:
		if result == nil {
			return nil
		}
		return normalizeAntigravityQuotaRows(*result)
	case CodexResult:
		return normalizeCodexQuotaRows(result)
	case *CodexResult:
		if result == nil {
			return nil
		}
		return normalizeCodexQuotaRows(*result)
	case GeminiCLIResult:
		return normalizeGeminiCLIQuotaRows(result)
	case *GeminiCLIResult:
		if result == nil {
			return nil
		}
		return normalizeGeminiCLIQuotaRows(*result)
	case ClaudeResult:
		return normalizeClaudeQuotaRows(result)
	case *ClaudeResult:
		if result == nil {
			return nil
		}
		return normalizeClaudeQuotaRows(*result)
	case KimiResult:
		return normalizeKimiQuotaRows(result)
	case *KimiResult:
		if result == nil {
			return nil
		}
		return normalizeKimiQuotaRows(*result)
	case metaResult:
		return normalizeMetaQuotaRows(result)
	case *metaResult:
		if result == nil {
			return nil
		}
		return normalizeMetaQuotaRows(*result)
	case XAIResult:
		return normalizeXAIQuotaRows(result)
	case *XAIResult:
		if result == nil {
			return nil
		}
		return normalizeXAIQuotaRows(*result)
	default:
		return nil
	}
}

func normalizeMetaQuotaRows(result metaResult) []QuotaRow {
	rows := make([]QuotaRow, 0, 2)
	for _, item := range []struct {
		key, label string
		window     *metaWindow
	}{
		{"meta.window", "Current", result.Window},
		{"meta.weekly", "Weekly", result.Weekly},
	} {
		if item.window == nil {
			continue
		}
		// Meta 不参与本地窗口用量回填或预估；重置时间和时长仅来自上游。
		row := QuotaRow{Key: item.key, Label: item.label, Scope: "meta_window", UsedPercent: item.window.UsedPercent, ResetAt: item.window.ResetAt}
		if minutes := item.window.DurationMinutes; minutes != nil {
			row.Window = &QuotaWindow{Duration: minutes, Unit: "minutes"}
			// 非标准窗口也展示真实时长；仅缺失时长时保留 Current。
			row.Label = fmt.Sprintf("%gmin", *minutes)
			if math.Mod(*minutes, 60) == 0 {
				row.Label = fmt.Sprintf("%gh", *minutes/60)
			}
			seconds := *minutes * 60
			if seconds > 0 && seconds < math.MaxInt64 && math.Trunc(seconds) == seconds {
				wholeSeconds := int64(seconds)
				row.Window.Seconds = &wholeSeconds
				if wholeSeconds == quotaWindowFiveHourSeconds {
					row.Label = "5h"
				} else if wholeSeconds == quotaWindowSevenDaySeconds {
					row.Label = "Weekly"
				}
			}
		}
		rows = append(rows, row)
	}
	return rows
}

func normalizeClaudeQuotaRows(result ClaudeResult) []QuotaRow {
	if result.Usage == nil {
		return nil
	}
	rows := make([]QuotaRow, 0, 8)
	rows = appendClaudeWindowQuotaRow(rows, "five_hour", "5h", "window", result.Usage.FiveHour)
	rows = appendClaudeWindowQuotaRow(rows, "seven_day", "Weekly", "window", result.Usage.SevenDay)
	rows = appendClaudeWindowQuotaRow(rows, "seven_day_oauth_apps", "7d OAuth Apps", "window", result.Usage.SevenDayOAuthApps)
	rows = appendClaudeWindowQuotaRow(rows, "seven_day_opus", "7d Opus", "model", result.Usage.SevenDayOpus)
	rows = appendClaudeWindowQuotaRow(rows, "seven_day_sonnet", "7d Sonnet", "model", result.Usage.SevenDaySonnet)
	rows = appendClaudeWindowQuotaRow(rows, "seven_day_cowork", "7d Cowork", "window", result.Usage.SevenDayCowork)
	rows = appendClaudeWindowQuotaRow(rows, "iguana_necktie", "Iguana Necktie", "window", result.Usage.IguanaNecktie)
	rows = appendClaudeModelWeeklyLimitRows(rows, result.Usage.ModelWeeklyLimits)
	if result.Usage.ExtraUsage != nil {
		rows = append(rows, QuotaRow{
			Key:         "extra_usage",
			Label:       "Extra Usage",
			Scope:       "extra_usage",
			Used:        floatPtr(result.Usage.ExtraUsage.UsedCredits),
			Limit:       floatPtr(result.Usage.ExtraUsage.MonthlyLimit),
			UsedPercent: result.Usage.ExtraUsage.Utilization,
			Allowed:     boolPtr(result.Usage.ExtraUsage.IsEnabled),
		})
	}
	return rows
}

// claudeLegacyModelWeeklyKeys 是 limits[] 中模型在官方顶层字段里已有的周额度行。
var claudeLegacyModelWeeklyKeys = map[string]string{
	"opus":   "seven_day_opus",
	"sonnet": "seven_day_sonnet",
}

// appendClaudeModelWeeklyLimitRows 追加官方 limits[] 中的模型周额度。
// 模型按规范化 key 识别：已有顶层字段（如 seven_day_opus）或同 key 的条目只保留先出现的一行，保证 row key 唯一。
func appendClaudeModelWeeklyLimitRows(rows []QuotaRow, limits []ClaudeModelWeeklyLimit) []QuotaRow {
	for _, limit := range limits {
		slug := claudeModelLimitKey(limit.Model)
		if slug == "" {
			continue
		}
		key, legacy := claudeLegacyModelWeeklyKeys[slug]
		if !legacy {
			key = "seven_day_model." + slug
		}
		if slices.ContainsFunc(rows, func(row QuotaRow) bool { return row.Key == key }) {
			continue
		}
		window := limit.Window
		rows = appendClaudeWindowQuotaRow(rows, key, "7d "+limit.Model, "model", &window)
	}
	return rows
}

// claudeModelLimitKey 把官方模型展示名或 id 转成稳定的 quota key 片段。
func claudeModelLimitKey(model string) string {
	return strings.Trim(strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return '_'
	}, model), "_")
}

func appendClaudeWindowQuotaRow(rows []QuotaRow, key string, label string, scope string, window *ClaudeUsageWindow) []QuotaRow {
	if window == nil {
		return rows
	}
	row := QuotaRow{
		Key:         key,
		Label:       label,
		Scope:       scope,
		UsedPercent: floatPtr(window.Utilization),
		ResetAt:     window.ResetsAt,
	}
	// Claude 只给官方语义明确的 5h 会话窗口和 seven_day 系列补 seconds，其它未知 key 不猜测。
	if key == "five_hour" {
		row.Window = &QuotaWindow{Seconds: intPtr(quotaWindowFiveHourSeconds)}
	} else if strings.HasPrefix(key, "seven_day") {
		row.Window = &QuotaWindow{Seconds: intPtr(quotaWindowSevenDaySeconds)}
	}
	return append(rows, row)
}

func normalizeCodexQuotaRows(result CodexResult) []QuotaRow {
	// Codex 根据 limit_window_seconds 明确区分 5h/Weekly/Monthly；未知窗口回退到 primary/secondary 角色。
	if result.Usage == nil {
		return nil
	}
	rows := make([]QuotaRow, 0, 4+len(result.Usage.AdditionalRateLimits)*2)
	rows = appendCodexWindowQuotaRows(rows, "rate_limit", "5h", "Weekly", "window", "", result.Usage.RateLimit)
	rows = appendCodexWindowQuotaRows(rows, "code_review_rate_limit", "Code Review 5h", "Code Review Weekly", "code_review", "", result.Usage.CodeReviewRateLimit)
	for _, additional := range result.Usage.AdditionalRateLimits {
		// 主限额之外的 code review / spark 等窗口也保留为 extra quota，避免丢失上游数据。
		metric := additional.MeteredFeature
		if metric == "" {
			metric = additional.LimitName
		}
		primaryLabel := additional.LimitName + " 5h"
		secondaryLabel := additional.LimitName + " Weekly"
		rows = appendCodexWindowQuotaRows(rows, "additional_rate_limits."+additional.LimitName, primaryLabel, secondaryLabel, "additional", metric, additional.RateLimit)
	}
	return rows
}

func appendCodexWindowQuotaRows(rows []QuotaRow, keyPrefix string, primaryLabel string, secondaryLabel string, scope string, metric string, info *CodexRateLimitInfo) []QuotaRow {
	if info == nil {
		return rows
	}
	rows = appendCodexWindowQuotaRow(rows, keyPrefix+".primary_window", primaryLabel, scope, metric, info, info.PrimaryWindow)
	rows = appendCodexWindowQuotaRow(rows, keyPrefix+".secondary_window", secondaryLabel, scope, metric, info, info.SecondaryWindow)
	return rows
}

func codexWindowLabel(key string, label string, seconds int64) string {
	switch seconds {
	case quotaWindowFiveHourSeconds:
		return codexKnownWindowLabel(label, "5h")
	case quotaWindowSevenDaySeconds:
		return codexKnownWindowLabel(label, "Weekly")
	case quotaWindowThirtyDaySeconds, quotaWindowAverageMonthSeconds:
		return codexKnownWindowLabel(label, "Monthly")
	}
	return codexRoleWindowLabel(key, label)
}

func codexKnownWindowLabel(label string, replacement string) string {
	if label == "5h" || label == "Weekly" || label == "Monthly" || label == "Window" {
		return replacement
	}
	for _, candidate := range []string{"5h", "Weekly", "Monthly", "Window"} {
		if strings.Contains(label, candidate) {
			return strings.Replace(label, candidate, replacement, 1)
		}
	}
	return label
}

func codexRoleWindowLabel(key string, label string) string {
	role := codexWindowRole(key)
	if role == "" {
		return label
	}
	fallback := codexPrefixedWindowRole(key, role)
	if label == "" || label == "5h" || label == "Weekly" || label == "Monthly" || label == "Window" {
		return fallback
	}
	for _, candidate := range []string{"5h", "Weekly", "Monthly", "Window"} {
		if strings.Contains(label, candidate) {
			return strings.Replace(label, candidate, role, 1)
		}
	}
	return fallback
}

func codexWindowRole(key string) string {
	if strings.HasSuffix(key, ".primary_window") {
		return "Primary"
	}
	if strings.HasSuffix(key, ".secondary_window") {
		return "Secondary"
	}
	return ""
}

func codexPrefixedWindowRole(key string, role string) string {
	if strings.HasPrefix(key, "code_review_rate_limit.") {
		return "Code Review " + role
	}
	if strings.HasPrefix(key, "additional_rate_limits.") {
		name := strings.TrimPrefix(key, "additional_rate_limits.")
		name = strings.TrimSuffix(name, ".primary_window")
		name = strings.TrimSuffix(name, ".secondary_window")
		if name != "" {
			return name + " " + role
		}
	}
	return role
}

func appendCodexWindowQuotaRow(rows []QuotaRow, key string, label string, scope string, metric string, info *CodexRateLimitInfo, window *CodexUsageWindow) []QuotaRow {
	// 每个窗口单独展开为一条 quota row，前端再按窗口秒数决定主/次展示位置。
	if window == nil {
		return rows
	}
	label = codexWindowLabel(key, label, window.LimitWindowSeconds)
	row := QuotaRow{
		Key:               key,
		Label:             label,
		Scope:             scope,
		Metric:            metric,
		UsedPercent:       floatPtr(window.UsedPercent),
		Allowed:           info.Allowed,
		LimitReached:      info.LimitReached,
		WindowUsageTokens: window.WindowUsageTokens,
		WindowUsageCost:   window.WindowUsageCost,
	}
	if window.LimitWindowSeconds != 0 {
		row.Window = &QuotaWindow{Seconds: intPtr(window.LimitWindowSeconds)}
	}
	if window.ResetAfterSeconds != 0 {
		row.ResetAfterSeconds = intPtr(window.ResetAfterSeconds)
	}
	if window.ResetAt != 0 {
		row.ResetAt = timeutil.FormatStorageTime(time.Unix(window.ResetAt, 0))
	}
	return append(rows, row)
}

func normalizeGeminiCLIQuotaRows(result GeminiCLIResult) []QuotaRow {
	// Gemini CLI 同时可能返回模型桶和 Code Assist credits，两类都平铺给前端。
	rows := make([]QuotaRow, 0)
	if result.Quota != nil {
		for _, bucket := range result.Quota.Buckets {
			rows = append(rows, QuotaRow{
				Key:               "bucket." + bucket.ModelID + "." + bucket.TokenType,
				Label:             bucket.ModelID,
				Scope:             "model",
				Metric:            bucket.TokenType,
				Remaining:         floatPtr(bucket.RemainingAmount),
				RemainingFraction: floatPtr(bucket.RemainingFraction),
				ResetAt:           bucket.ResetTime,
			})
		}
	}
	if result.CodeAssist != nil {
		rows = appendGeminiCLICredits(rows, "code_assist.current_tier", result.CodeAssist.CurrentTier)
		rows = appendGeminiCLICredits(rows, "code_assist.paid_tier", result.CodeAssist.PaidTier)
	}
	return rows
}

func appendGeminiCLICredits(rows []QuotaRow, keyPrefix string, tier *GeminiCliUserTier) []QuotaRow {
	if tier == nil {
		return rows
	}
	for _, credit := range tier.AvailableCredits {
		rows = append(rows, QuotaRow{
			Key:       keyPrefix + "." + credit.CreditType,
			Label:     "Code Assist Credit",
			Scope:     "credits",
			Metric:    credit.CreditType,
			Remaining: floatPtr(credit.CreditAmount),
		})
	}
	return rows
}

func normalizeAntigravityQuotaRows(result AntigravityResult) []QuotaRow {
	if result.Quota == nil {
		return nil
	}
	rows := make([]QuotaRow, 0)
	for groupIndex, group := range result.Quota.Groups {
		if isDeprecatedAntigravityArgonGroup(group) {
			continue
		}
		groupKey := antigravityQuotaGroupKey(group, groupIndex)
		groupLabel := firstNonEmpty(group.DisplayName, fmt.Sprintf("Quota Group %d", groupIndex+1))
		groupRows := make([]QuotaRow, 0, len(group.Buckets))
		for bucketIndex, bucket := range group.Buckets {
			if bucket.RemainingFraction == nil {
				continue
			}
			label, metric, window := normalizeAntigravityQuotaWindow(bucket)
			bucketKey := firstNonEmpty(bucket.BucketID, fmt.Sprintf("group-%d-bucket-%d", groupIndex+1, bucketIndex+1))
			groupRows = append(groupRows, QuotaRow{
				Key:               "bucket." + groupKey + "." + bucketKey,
				Label:             label,
				Scope:             "quota_group",
				Metric:            metric,
				GroupKey:          groupKey,
				GroupLabel:        groupLabel,
				GroupDescription:  group.Description,
				RemainingFraction: bucket.RemainingFraction,
				Window:            window,
				ResetAt:           bucket.ResetTime,
			})
		}
		sort.SliceStable(groupRows, func(i, j int) bool {
			return antigravityQuotaWindowOrder(groupRows[i].Metric) < antigravityQuotaWindowOrder(groupRows[j].Metric)
		})
		rows = append(rows, groupRows...)
	}
	return rows
}

func antigravityNormalizedWords(displayName string) []string {
	return strings.FieldsFunc(strings.ToLower(strings.TrimSpace(displayName)), func(value rune) bool {
		return (value < 'a' || value > 'z') && (value < '0' || value > '9')
	})
}

func isDeprecatedAntigravityArgonBucketID(bucketID string) bool {
	return strings.EqualFold(strings.TrimSpace(bucketID), "gemini-argon-wtu-weekly")
}

// isDeprecatedAntigravityArgonGroup 识别已下线的独立 Argon 组，避免其回退误命中 Gemini Models 组键产生冲突。
func isDeprecatedAntigravityArgonGroup(group AntigravityQuotaGroup) bool {
	if strings.Join(antigravityNormalizedWords(group.DisplayName), " ") == "gemini 4 argon" {
		return true
	}
	for _, bucket := range group.Buckets {
		if isDeprecatedAntigravityArgonBucketID(bucket.BucketID) {
			return true
		}
	}
	return false
}

func antigravityQuotaGroupKey(group AntigravityQuotaGroup, groupIndex int) string {
	displayName := group.DisplayName
	if knownKey, ok := knownAntigravityQuotaGroupKey(displayName); ok {
		return knownKey
	}
	var normalized strings.Builder
	pendingSeparator := false
	for _, value := range strings.ToLower(strings.TrimSpace(displayName)) {
		if (value >= 'a' && value <= 'z') || (value >= '0' && value <= '9') {
			if pendingSeparator && normalized.Len() > 0 {
				normalized.WriteByte('-')
			}
			normalized.WriteRune(value)
			pendingSeparator = false
			continue
		}
		if normalized.Len() > 0 {
			pendingSeparator = true
		}
	}
	if normalized.Len() == 0 {
		return fmt.Sprintf("antigravity-group-%d", groupIndex+1)
	}
	return "antigravity-" + normalized.String()
}

func knownAntigravityQuotaGroupKey(displayName string) (string, bool) {
	words := antigravityNormalizedWords(displayName)
	hasGemini := false
	hasClaude := false
	hasGPT := false
	for _, word := range words {
		switch word {
		case "gemini":
			hasGemini = true
		case "claude":
			hasClaude = true
		case "gpt":
			hasGPT = true
		}
	}
	switch {
	case hasGemini && !hasClaude && !hasGPT:
		return antigravityGeminiGroupKey, true
	case hasClaude && hasGPT && !hasGemini:
		return antigravityClaudeGPTGroupKey, true
	default:
		return "", false
	}
}

func normalizeAntigravityQuotaWindow(bucket AntigravityQuotaBucket) (string, string, *QuotaWindow) {
	window := strings.ToLower(strings.TrimSpace(bucket.Window))
	switch window {
	case "5h", "five-hour", "five_hour":
		return "5h", "5h", &QuotaWindow{Seconds: intPtr(quotaWindowFiveHourSeconds)}
	case "weekly", "week":
		return "Weekly", "weekly", &QuotaWindow{Seconds: intPtr(quotaWindowSevenDaySeconds)}
	default:
		return firstNonEmpty(bucket.DisplayName, bucket.BucketID, "Quota"), window, nil
	}
}

func antigravityQuotaWindowOrder(metric string) int {
	switch metric {
	case "5h":
		return 0
	case "weekly":
		return 1
	default:
		return 2
	}
}

func normalizeKimiQuotaRows(result KimiResult) []QuotaRow {
	// Kimi 的短窗口位于 limits，顶层 usage 是较长的汇总窗口；按短窗口到长窗口输出。
	if result.Usage == nil {
		return nil
	}
	rows := make([]QuotaRow, 0, 1+len(result.Usage.Limits))
	for index, limit := range result.Usage.Limits {
		keyName := limit.Name
		if keyName == "" {
			keyName = fmt.Sprintf("%d", index)
		}
		window := kimiWindow(limit)
		label := kimiLimitLabel(limit, window)
		scope := firstNonEmpty(limit.Scope, "limit")
		used, quotaLimit, remaining := limit.Used, limit.Limit, limit.Remaining
		// 新协议把额度值放在 detail；旧协议只把 reset 信息放在 detail，额度仍在外层。
		if hasKimiQuotaValues(limit.Detail) {
			used = limit.Detail.Used
			quotaLimit = limit.Detail.Limit
			remaining = limit.Detail.Remaining
		}
		row := QuotaRow{
			Key:       "limits." + keyName,
			Label:     label,
			Scope:     scope,
			Metric:    limit.Name,
			Used:      floatPtr(used),
			Limit:     floatPtr(quotaLimit),
			Remaining: floatPtr(remaining),
			ResetAt:   firstNonEmpty(limit.ResetAt, resetAtFromKimiDetail(limit.Detail)),
		}
		if quotaLimit > 0 {
			row.UsedPercent = floatPtr(used / quotaLimit * 100)
		}
		if limit.ResetIn != 0 {
			row.ResetAfterSeconds = intPtr(int64(limit.ResetIn))
		} else if limit.Detail != nil && limit.Detail.ResetIn != 0 {
			row.ResetAfterSeconds = intPtr(int64(limit.Detail.ResetIn))
		}
		row.Window = window
		rows = append(rows, row)
	}
	if isMeaningfulKimiDetail(result.Usage.Usage) {
		rows = append(rows, kimiDetailQuotaRow("usage", "summary", "Weekly", result.Usage.Usage))
	}
	if aggregate := result.Usage.Usages; aggregate != nil && aggregate.MonthTotal != nil {
		monthly := aggregate.MonthTotal
		used := monthly.UsedRatio * 100
		rows = append(rows, QuotaRow{
			Key: "usages.limit_month_total", Label: "Monthly", Scope: "summary",
			Used: floatPtr(used), Limit: floatPtr(100), Remaining: floatPtr(100 - used),
			UsedPercent: floatPtr(used), ResetAt: monthly.ResetTime,
		})
	}
	return rows
}

func normalizeXAIQuotaRows(result XAIResult) []QuotaRow {
	// xAI 两个 billing endpoint 同级返回，输出顺序固定为 Weekly、Monthly、PAYG；产品用量只附在 Weekly 内。
	weeklyConfig := xaiBillingConfig(result.Weekly)
	monthlyConfig := xaiBillingConfig(result.Monthly)
	rows := make([]QuotaRow, 0, 3)
	if row, ok := xaiWeeklyQuotaRow(weeklyConfig); ok {
		rows = append(rows, row)
	}
	rows = append(rows, xaiMonthlyQuotaRows(monthlyConfig)...)
	return rows
}

func xaiBillingConfig(payload *XAIBillingPayload) *XAIBillingConfig {
	if payload == nil {
		return nil
	}
	return payload.Config
}

func xaiWeeklyQuotaRow(config *XAIBillingConfig) (QuotaRow, bool) {
	if config == nil {
		return QuotaRow{}, false
	}
	breakdown := xaiProductUsageBreakdown(config)
	if config.CreditUsagePercent == nil && len(breakdown) == 0 {
		return QuotaRow{}, false
	}
	row := QuotaRow{
		Key: xaiWeeklyBillingQuotaKey, Label: "Weekly", Scope: "billing", Metric: "weekly",
		UsedPercent: config.CreditUsagePercent, UsageBreakdown: breakdown,
		Window: &QuotaWindow{Seconds: intPtr(quotaWindowSevenDaySeconds)}, ResetAt: xaiWeeklyResetAt(config),
	}
	// 总用量缺失时仍保留明细，但不求和或据此推断耗尽状态。
	if config.CreditUsagePercent != nil {
		reached := *config.CreditUsagePercent >= 100
		row.Allowed = boolPtr(!reached)
		row.LimitReached = boolPtr(reached)
	}
	return row, true
}

func xaiMonthlyQuotaRows(config *XAIBillingConfig) []QuotaRow {
	if config == nil {
		return nil
	}
	monthlyLimit, hasMonthlyLimit := xaiMoneyValue(config.MonthlyLimit)
	totalUsed, hasTotalUsed := xaiMoneyValue(config.Used)
	onDemandCap, hasOnDemandCap := xaiMoneyValue(config.OnDemandCap)
	onDemandUsed, hasOnDemandUsed := xaiMoneyValue(config.OnDemandUsed)
	if !hasOnDemandUsed && hasTotalUsed && hasMonthlyLimit {
		onDemandUsed = math.Max(0, totalUsed-monthlyLimit)
		hasOnDemandUsed = true
	}

	rows := make([]QuotaRow, 0, 2)
	if hasMonthlyLimit || hasTotalUsed {
		row := QuotaRow{
			Key:     "billing.monthly",
			Label:   "Monthly Spend",
			Scope:   "billing",
			Metric:  "usd_cents",
			Window:  &QuotaWindow{Seconds: intPtr(quotaWindowThirtyDaySeconds)},
			ResetAt: config.BillingPeriodEnd,
		}
		if hasMonthlyLimit {
			row.Limit = floatPtr(monthlyLimit)
		}
		if hasTotalUsed {
			includedUsed := totalUsed
			if hasMonthlyLimit {
				includedUsed = math.Min(totalUsed, math.Max(0, monthlyLimit))
			}
			row.Used = floatPtr(includedUsed)
			if hasMonthlyLimit {
				row.Remaining = floatPtr(math.Max(0, monthlyLimit-includedUsed))
				if monthlyLimit > 0 {
					row.UsedPercent = floatPtr(includedUsed / monthlyLimit * 100)
					onDemandAvailable := hasOnDemandCap && onDemandCap > 0 && hasOnDemandUsed && onDemandUsed < onDemandCap
					limitReached := includedUsed >= monthlyLimit && !onDemandAvailable
					row.LimitReached = boolPtr(limitReached)
					row.Allowed = boolPtr(!limitReached)
				}
			}
		}
		rows = append(rows, row)
	}

	if hasOnDemandCap && onDemandCap > 0 {
		row := QuotaRow{
			Key:     "billing.on_demand",
			Label:   "Pay-as-you-go",
			Scope:   "billing",
			Metric:  "usd_cents",
			Limit:   floatPtr(onDemandCap),
			Window:  &QuotaWindow{Seconds: intPtr(quotaWindowThirtyDaySeconds)},
			ResetAt: config.BillingPeriodEnd,
		}
		if hasOnDemandUsed {
			row.Used = floatPtr(onDemandUsed)
			row.Remaining = floatPtr(math.Max(0, onDemandCap-onDemandUsed))
			row.UsedPercent = floatPtr(onDemandUsed / onDemandCap * 100)
			limitReached := onDemandUsed >= onDemandCap
			row.LimitReached = boolPtr(limitReached)
			row.Allowed = boolPtr(!limitReached)
		}
		rows = append(rows, row)
	}
	return rows
}

func xaiProductUsageBreakdown(config *XAIBillingConfig) []QuotaUsageBreakdown {
	if config == nil {
		return nil
	}
	products := make(map[string]QuotaUsageBreakdown, len(config.ProductUsage))
	for _, item := range config.ProductUsage {
		name := strings.Join(strings.Fields(item.Product), " ")
		key := strings.ToLower(name)
		if key == "" {
			continue
		}
		current, exists := products[key]
		if !exists {
			products[key] = QuotaUsageBreakdown{Product: name, UsedPercent: item.UsagePercent}
		} else if item.UsagePercent != nil && (current.UsedPercent == nil || *item.UsagePercent > *current.UsedPercent) {
			current.UsedPercent = item.UsagePercent
			products[key] = current
		}
	}
	keys := make([]string, 0, len(products))
	for key := range products {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	result := make([]QuotaUsageBreakdown, 0, len(keys))
	for _, key := range keys {
		result = append(result, products[key])
	}
	return result
}

func xaiWeeklyResetAt(config *XAIBillingConfig) string {
	if config == nil {
		return ""
	}
	if config.CurrentPeriod != nil && strings.TrimSpace(config.CurrentPeriod.End) != "" {
		return config.CurrentPeriod.End
	}
	return config.BillingPeriodEnd
}

func xaiMoneyValue(value XAIMoneyValue) (float64, bool) {
	if value.Val == nil {
		return 0, false
	}
	return *value.Val, true
}

func kimiDetailQuotaRow(key string, scope string, fallbackLabel string, detail *KimiUsageDetail) QuotaRow {
	row := QuotaRow{
		Key:       key,
		Label:     firstNonEmpty(detail.Title, fallbackLabel),
		Scope:     scope,
		Metric:    detail.Name,
		Used:      floatPtr(detail.Used),
		Limit:     floatPtr(detail.Limit),
		Remaining: floatPtr(detail.Remaining),
		ResetAt:   detail.ResetAt,
	}
	if detail.Limit > 0 {
		row.UsedPercent = floatPtr(detail.Used / detail.Limit * 100)
	}
	if detail.ResetIn != 0 {
		row.ResetAfterSeconds = intPtr(int64(detail.ResetIn))
	}
	return row
}

func isMeaningfulKimiDetail(detail *KimiUsageDetail) bool {
	if detail == nil {
		return false
	}
	return detail.Used != 0 || detail.Limit != 0 || detail.Remaining != 0 || detail.Name != "" || detail.Title != "" || detail.ResetAt != "" || detail.ResetIn != 0 || detail.TTL != 0
}

func hasKimiQuotaValues(detail *KimiUsageDetail) bool {
	return detail != nil && (detail.Used != 0 || detail.Limit != 0 || detail.Remaining != 0)
}

func resetAtFromKimiDetail(detail *KimiUsageDetail) string {
	if detail == nil {
		return ""
	}
	return detail.ResetAt
}

func kimiWindow(limit KimiLimitItem) *QuotaWindow {
	if limit.Window != nil {
		return quotaWindowFromDurationUnit(limit.Window.Duration, limit.Window.TimeUnit)
	}
	if limit.Duration != 0 || limit.TimeUnit != "" {
		return quotaWindowFromDurationUnit(limit.Duration, limit.TimeUnit)
	}
	return nil
}

func kimiLimitLabel(limit KimiLimitItem, window *QuotaWindow) string {
	if label := firstNonEmpty(limit.Title, limit.Name); label != "" {
		return label
	}
	if window != nil && window.Seconds != nil {
		switch *window.Seconds {
		case quotaWindowFiveHourSeconds:
			return "5h"
		}
	}
	return "Limit"
}

func quotaWindowFromDurationUnit(duration int64, unit string) *QuotaWindow {
	window := &QuotaWindow{Duration: floatPtr(float64(duration)), Unit: unit}
	// Kimi 返回显式 duration/unit 时才换算 seconds；未知单位保留原字段但不参与窗口用量统计。
	normalizedUnit := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(unit)), "time_unit_")
	switch normalizedUnit {
	case "second", "seconds", "s":
		window.Seconds = intPtr(int64(duration))
	case "minute", "minutes", "m":
		window.Seconds = intPtr(int64(duration) * 60)
	case "hour", "hours", "h":
		window.Seconds = intPtr(int64(duration) * 3600)
	case "day", "days", "d":
		window.Seconds = intPtr(int64(duration) * 86400)
	case "week", "weeks", "w":
		window.Seconds = intPtr(int64(duration) * 604800)
	}
	return window
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func floatPtr(value float64) *float64 {
	return &value
}

func intPtr(value int64) *int64 {
	return &value
}

func boolPtr(value bool) *bool {
	return &value
}
