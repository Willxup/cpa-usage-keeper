package quota

import (
	"context"
	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
	"fmt"
	"math"
	"strings"
	"time"
)

type zcodeQuotaReader interface {
	FetchZCodeQuota(context.Context, string) (*pluginquota.Quota, error)
}
type zcodeProvider struct{ caller ManagementClient }
type zcodeResult struct {
	Rows         []QuotaRow
	Subscription *SubscriptionInfo
}

func NewZCodeProvider(caller ManagementClient) ProviderHandler { return zcodeProvider{caller: caller} }
func (p zcodeProvider) Check(ctx context.Context, input ProviderInput) (ProviderOutput, error) {
	reader, ok := p.caller.(zcodeQuotaReader)
	if !ok {
		return ProviderOutput{}, fmt.Errorf("ZCode plugin quota reader is unavailable")
	}
	payload, err := reader.FetchZCodeQuota(ctx, input.Identity.Identity)
	if err != nil {
		return ProviderOutput{}, err
	}
	if payload == nil {
		return ProviderOutput{}, fmt.Errorf("empty ZCode plugin quota response")
	}
	result := zcodeResult{}
	for _, group := range payload.Groups {
		for _, bucket := range group.Buckets {
			var label, key string
			var seconds int64
			switch strings.ToLower(bucket.Window) {
			case "5h":
				label, key, seconds = "5h", "zcode.5h", 5*60*60
			case "weekly":
				label, key, seconds = "Weekly", "zcode.weekly", 7*24*60*60
			default:
				continue
			}
			if bucket.RemainingFraction == nil || math.IsNaN(*bucket.RemainingFraction) || math.IsInf(*bucket.RemainingFraction, 0) {
				continue
			}
			fraction := math.Max(0, math.Min(1, *bucket.RemainingFraction))
			used := (1 - fraction) * 100
			resetTime := bucket.ResetTime
			offset := payload.ServerTimeOffsetMs
			if offset != 0 && offset >= -7*24*3600*1000 && offset <= 7*24*3600*1000 {
				if reset, err := time.Parse(time.RFC3339Nano, resetTime); err == nil {
					resetTime = reset.Add(-time.Duration(offset) * time.Millisecond).UTC().Format(time.RFC3339Nano)
				}
			}
			result.Rows = append(result.Rows, QuotaRow{Key: key, Label: label, Scope: "zcode_window", RemainingFraction: &fraction, UsedPercent: &used, ResetAt: resetTime, Window: &QuotaWindow{Seconds: &seconds}})
		}
	}
	if len(result.Rows) == 0 {
		return ProviderOutput{}, fmt.Errorf("ZCode plugin returned no supported quota windows")
	}
	if sub := payload.Subscription; sub != nil && strings.TrimSpace(sub.Plan) != "" {
		result.Subscription = &SubscriptionInfo{Provider: "zcode", Plan: sub.Plan, TierName: sub.TierName, TierID: sub.TierID}
	}
	return ProviderOutput{Provider: "zcode", Result: result, ObservedAt: time.Now()}, nil
}
func resolveZCodeSubscription(result any) *SubscriptionInfo {
	value, ok := result.(zcodeResult)
	if !ok {
		return nil
	}
	return value.Subscription
}
