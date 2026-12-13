package quota

import (
	"regexp"
	"strings"

	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
)

var creditAmounts = regexp.MustCompile(`^[0-9,]+(?:\.[0-9]+)? / ([0-9,]+(?:\.[0-9]+)?) credits left$`)

// 当前插件的 summary 与桶有相同的名称和顺序；不匹配时只用结构化余额。
func balanceBucket(data *pluginquota.Response, i int) pluginquota.Bucket {
	if len(data.Groups) == 1 && i < len(data.Groups[0].Buckets) {
		bucket := data.Groups[0].Buckets[i]
		if bucket.Window == data.Summary[i].Label {
			return bucket
		}
	}
	return pluginquota.Bucket{}
}

func creditLimitText(bucket pluginquota.Bucket) string {
	amounts := creditAmounts.FindStringSubmatch(bucket.Description)
	if amounts == nil {
		return ""
	}
	text := amounts[1]
	if strings.Contains(text, ".") {
		text = strings.TrimRight(strings.TrimRight(text, "0"), ".")
	}
	return text
}

func workBuddyRows(data *pluginquota.Response) []QuotaRow {
	enterprise := data.Subscription != nil && data.Subscription.Plan == "Enterprise"
	split := false
	for _, metric := range data.Summary {
		if metric.Key == "total_credits" {
			split = true
		}
	}
	var rows []QuotaRow
	for i, metric := range data.Summary {
		if metric.Value == nil || metric.Unit != "credits" {
			continue
		}
		bucket := balanceBucket(data, i)
		key := metric.Key
		switch key {
		case "prepaid_credits":
			// v0.1.14 用 1/1 表示存在预付余额，并非剩余 1 积分。
			if *metric.Value > 0 {
				rows = append(rows, pluginFact("workbuddy.prepaid", "present", nil))
			}
			continue
		case "credits":
			if !split {
				key = "total_credits"
				if enterprise {
					key = "enterprise"
					if *metric.Value == 0 && bucket.Description == "0 credits left" {
						rows = append(rows, pluginFact("workbuddy.enterprise", "unknown", nil))
						continue
					}
				}
			}
		case "total_credits", "extra_credits":
		default:
			continue
		}
		row := pluginFact("workbuddy."+key, "credits", metric.Value)
		row.ResetAt = bucket.ResetTime
		if key == "total_credits" || key == "enterprise" {
			row.DisplayLimit = creditLimitText(bucket)
		}
		rows = append(rows, row)
	}
	return rows
}

func traeRows(data *pluginquota.Response) []QuotaRow {
	// 国内/国际站共用 type；结构化余额本身决定单位，美元不是 cents。
	for i, metric := range data.Summary {
		if metric.Value == nil {
			continue
		}
		switch {
		case metric.Key == "credits" && metric.Unit == "credits", metric.Key == "usd" && metric.Unit == "usd" && metric.Currency == "USD":
			bucket := balanceBucket(data, i)
			row := pluginFact("trae."+metric.Key, metric.Unit, metric.Value)
			// 没有有效积分包时插件也返回零。只有明确给出积分上限的零才表示耗尽，美元余额不受影响。
			if metric.Key == "credits" && *metric.Value == 0 {
				if limit := creditLimitText(bucket); limit == "" || limit == "0" {
					row.Metric, row.Remaining = "unknown", nil
				}
			}
			row.ExpiresAt = bucket.ResetTime
			return []QuotaRow{row}
		}
	}
	// 无限包不返回 summary；不能只凭 100% 判断（未使用的有限包也是 1）。
	for _, group := range data.Groups {
		for _, bucket := range group.Buckets {
			if bucket.Window == "Credits" && bucket.Description == "unlimited credits" {
				row := pluginFact("trae.credits", "unlimited", nil)
				row.ExpiresAt = bucket.ResetTime
				return []QuotaRow{row}
			}
		}
	}
	return nil
}

func qoderRows(data *pluginquota.Response) []QuotaRow {
	rows := make([]QuotaRow, 0, len(data.Summary))
	for i, metric := range data.Summary {
		if metric.Value == nil {
			continue
		}
		row := pluginFact("qoder."+metric.Key, "credits", metric.Value)
		switch metric.Key {
		case "credits", "addon_credits", "shared_credits":
		case "dedicated_credits":
			if metric.Label != "Dedicated credits" {
				row.Label = metric.Label
			}
		default:
			// 多个专属包保留各自名称和编号，不合并余额。
			if !strings.HasPrefix(metric.Key, "dedicated_credits_") {
				continue
			}
			row.Label = firstNonEmpty(metric.Label, metric.Key)
		}
		if metric.Unit != "" && !strings.EqualFold(metric.Unit, "credits") {
			row.Metric = metric.Unit
		}
		row.ResetAt = balanceBucket(data, i).ResetTime
		rows = append(rows, row)
	}
	return rows
}

func inspectWorkBuddy(rows []QuotaRow) InspectionResultStatus {
	var exhausted, prepaid bool
	for _, row := range rows {
		switch row.Key {
		case "workbuddy.prepaid":
			prepaid = true
		case "workbuddy.total_credits", "workbuddy.enterprise":
			if row.Remaining == nil {
				continue
			}
			if *row.Remaining > 0 {
				return InspectionResultStatusNormal
			}
			exhausted = *row.Remaining == 0
		}
	}
	if exhausted && !prepaid {
		return InspectionResultStatusLimitReached
	}
	return ""
}
