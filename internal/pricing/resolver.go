package pricing

import (
	"time"

	"cpa-usage-keeper/internal/helper"
)

// CostSubject 是所有 usage 来源进入计价领域的唯一固定输入。
type CostSubject struct {
	Dimensions UsageDimensions
	Tokens     helper.UsageTokenCostInput
	// Timestamp 是已存 CPA 事件时间，供每日时段分支匹配。
	Timestamp time.Time
}

// NewCostSubject 规范化事件身份字段；时间由调用方从 CPA 已存 timestamp 填入。
func NewCostSubject(dimensions UsageDimensions, tokens helper.UsageTokenCostInput) CostSubject {
	return CostSubject{
		Dimensions: canonicalizeUsageDimensions(dimensions),
		Tokens:     tokens,
	}
}

// NewCanonicalCostSubject 直接构造已由调用方完成 trim 和缺省补齐的计价输入，省去热路径九次重复 TrimSpace。
func NewCanonicalCostSubject(dimensions UsageDimensions, tokens helper.UsageTokenCostInput, timestamp time.Time) CostSubject {
	if dimensions.APIGroupKey == "" {
		dimensions.APIGroupKey = "unknown"
	}
	if dimensions.Model == "" {
		dimensions.Model = "unknown"
	}
	return CostSubject{
		Dimensions: dimensions,
		Tokens:     tokens,
		Timestamp:  timestamp,
	}
}

// Resolver 在创建时固定绑定一个 Snapshot，确保同一事件批次不会混用新旧价格。
type Resolver struct {
	snapshot *Snapshot
}

// CalculateFee 用本批固定配置选择整条请求的单价及倍率，仅返回 USD 总额和可用性。
// 仅事件入库、首次回填及显式重算写回调用；不写数据库，也不暴露分项或匹配追溯。
func (r Resolver) CalculateFee(subject CostSubject) FeeResult {
	model, found := r.matchModel(subject.Dimensions)
	if !found {
		return FeeResult{Available: !helper.UsageTokenInputRequiresPricing(subject.Tokens)}
	}

	// 分支在编译时已校验互斥；命中后成组替换五项单价，并沿用模型级 CacheWriteDefaultTier 决定是否分档。
	selected := model.pricing
	if len(model.branches) > 0 {
		inputTokens := max(subject.Tokens.InputTokens, 0)
		// 仅在真正遇到带日期或时段条件的分支时，按部署时区一次性换算星期与分钟，避免多分支循环重复调用 In(location)。
		var clockReady bool
		var dayBit uint8
		var minute int
		for _, branch := range model.branches {
			if inputTokens < branch.context.min || inputTokens > branch.context.max {
				continue
			}
			if branch.days != 0x7f || !branch.allDay {
				if !clockReady {
					local := subject.Timestamp.In(r.snapshot.location)
					dayBit = 1 << local.Weekday()
					minute = local.Hour()*60 + local.Minute()
					clockReady = true
				}
				if !branch.matchesClock(dayBit, minute) {
					continue
				}
			}
			selected.PromptPricePer1M = branch.prices.Input
			selected.CompletionPricePer1M = branch.prices.Output
			selected.CacheReadPricePer1M = branch.prices.CacheRead
			selected.CacheWritePricePer1M = branch.prices.CacheWrite
			selected.CacheWriteLongPricePer1M = branch.prices.CacheWriteLong
			break
		}
	}
	ruleMultiplier := 1.0
	if len(model.rules) > 0 && (model.pricing.PriceMultiplier == nil || *model.pricing.PriceMultiplier != 0) {
		ruleMultiplier = matchingRuleMultiplier(model.rules, subject.Dimensions)
		if ruleMultiplier == 0 {
			return FeeResult{Available: true}
		}
	}
	total, available := helper.CalculateUsageTokenCostWithAvailability(subject.Tokens, selected)
	if !available {
		return FeeResult{Available: false}
	}
	return FeeResult{TotalCostUSD: total * ruleMultiplier, Available: true}
}

// matchModel 先匹配实际 model，未命中才使用 alias，保持既有模型选择顺序。
func (r Resolver) matchModel(dimensions UsageDimensions) (compiledModel, bool) {
	if r.snapshot == nil {
		return compiledModel{}, false
	}
	if model, ok := r.snapshot.modelsByName[dimensions.Model]; ok {
		return model, true
	}
	if model, ok := r.snapshot.modelsByName[dimensions.ModelAlias]; ok {
		return model, true
	}
	return compiledModel{}, false
}

// matchingRuleMultiplier 连乘所有精确匹配的条件；任一零倍率使整条请求免费。
func matchingRuleMultiplier(rules []compiledRule, dimensions UsageDimensions) float64 {
	multiplier := 1.0
	for _, rule := range rules {
		if dimensions.Value(rule.field) != rule.value {
			continue
		}
		if rule.multiplier == 0 {
			return 0
		}
		multiplier *= rule.multiplier
	}
	return multiplier
}
