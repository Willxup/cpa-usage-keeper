package quota

import (
	"math"
	"strings"
	"time"

	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
	repositorydto "cpa-usage-keeper/internal/repository/dto"
)

func zcodeRows(data *pluginquota.Response) []QuotaRow {
	var rows, facts []QuotaRow
	pending := false
	for _, group := range data.Groups {
		for _, bucket := range group.Buckets {
			key, seconds := "", int64(0)
			switch bucket.Window {
			case "5h":
				key, seconds = "five_hour", quotaWindowFiveHourSeconds
			case "Weekly":
				key, seconds = "seven_day", quotaWindowSevenDaySeconds
			case "MCP":
				if fraction := bucket.RemainingFraction; fraction != nil {
					facts = append(facts, pluginFact("zcode.mcp", "percent", floatPtr(*fraction*100)))
				}
				continue
			default:
				// 礼赠按模型展开，不能相加；未开始的零比例不是耗尽。
				pending = pending || strings.HasSuffix(bucket.Description, "; 未开始")
				continue
			}
			fraction := bucket.RemainingFraction
			if fraction == nil || *fraction < 0 || *fraction > 1 {
				continue
			}
			// 付费窗口的绝对时间不受礼赠服务时钟偏移影响。
			rows = append(rows, QuotaRow{Key: key, Scope: "window", Label: bucket.Window, RemainingFraction: fraction,
				UsedPercent: floatPtr((1 - *fraction) * 100), Window: &QuotaWindow{Seconds: intPtr(seconds)}, ResetAt: bucket.ResetTime})
		}
	}
	if len(rows) < 2 && data.Subscription != nil && data.Subscription.TierName == "Coding Plan" {
		facts = append(facts, pluginFact("zcode.incomplete", "unavailable", nil))
	}
	for _, metric := range data.Summary {
		if metric.Value == nil {
			continue
		}
		switch metric.Key {
		case "gift_tokens_remaining":
			facts = append(facts, pluginFact("zcode.gift", "tokens", metric.Value))
		case "five_hour_resets", "weekly_resets":
			facts = append(facts, pluginFact("zcode."+metric.Key, "times", metric.Value))
		case "pending_claims":
			facts = append(facts, pluginFact("zcode.pending_claims", "plans", metric.Value))
		}
	}
	if pending {
		facts = append(facts, pluginFact("zcode.next_gift", "pending", nil))
	}
	return append(rows, facts...)
}

func extractZCodeQuotaHistoryObservations(authIndex string, output ProviderOutput, observedAt time.Time) []repositorydto.CodexMainQuotaObservation {
	if output.Provider != "zcode" {
		return nil
	}
	var observations []repositorydto.CodexMainQuotaObservation
	for _, row := range NormalizeQuotaRows(output) {
		spec, ok := repositorydto.QuotaWindowSpecByKey("zcode", row.Key)
		if !ok || row.Window == nil || row.Window.Seconds == nil || row.RemainingFraction == nil {
			continue
		}
		reset, err := time.Parse(time.RFC3339Nano, row.ResetAt)
		if err != nil || reset.Unix() <= 0 {
			continue
		}
		observations = append(observations, repositorydto.CodexMainQuotaObservation{
			Provider: "zcode", AuthIndex: authIndex, QuotaKey: row.Key, WindowRole: spec.WindowRole, WindowSeconds: *row.Window.Seconds,
			ResetAtSource: "absolute", ResetAt: time.Unix(reset.Unix(), 0), RemainingPercent: int(math.Round(*row.RemainingFraction * 100)),
			FirstObservedAt: observedAt, LastObservedAt: observedAt, ObservationCount: 1, ZeroUsage: *row.RemainingFraction == 1,
		})
	}
	return observations
}
