package quota

import (
	"fmt"
	"strings"

	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
)

func doubaoWorkRows(data *pluginquota.Response) []QuotaRow {
	var rows []QuotaRow
	counts := make(map[string]int)
	// 同类有多项时保留上游名称；卡券和积分不是同一个池。
	add := func(kind, label string, row QuotaRow) {
		counts[kind]++
		row.Key = "doubaowork." + kind
		if kind == "card" {
			row.Label = label
		}
		if counts[kind] > 1 {
			row.Key += fmt.Sprintf("_%d", counts[kind])
			row.Label = firstNonEmpty(label, row.Key)
		}
		rows = append(rows, row)
	}
	for i, metric := range data.Summary {
		if metric.Value == nil {
			continue
		}
		kind, _, _ := strings.Cut(metric.Key, "_")
		switch kind {
		case "card":
			// 卡券桶的 resetTime 是失效时间，本次不接入；也不用 fraction 推算次数。
			add(kind, metric.Label, pluginFact("", "times", metric.Value))
		case "subscription", "bonus", "enterprise", "credits":
			bucket := balanceBucket(data, i)
			row := pluginFact("", "credits", metric.Value)
			row.ResetAt = bucket.ResetTime
			switch {
			case metric.Unit == "%":
				row.Metric = "percent"
				if bucket.Description == "<1% used" {
					row.Metric = "under_one"
				}
			case metric.Unit != "credits":
				continue
			case *metric.Value == 0 && bucket.Description == "0 credits left":
				// 缺字段时插件也会生成裸零，不能把它显示为已用尽。
				row.Metric, row.Remaining = "unknown", nil
			default:
				row.DisplayLimit = creditLimitText(bucket)
			}
			add(kind, metric.Label, row)
		}
	}
	// 未知次数的活动卡没有 summary 项，只保留「未知」。
	for _, group := range data.Groups {
		for _, bucket := range group.Buckets {
			if bucket.Description == "Active card" {
				add("card", bucket.Window, pluginFact("", "unknown", nil))
			}
		}
	}
	return rows
}
