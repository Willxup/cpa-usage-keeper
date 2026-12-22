package quota

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/repository"
)

// Admin quota pool: per-key proxy-use estimates for weekly windows. Provider
// readings stay the measurement; the estimate converts stored request cost into
// weekly quota points under one explicit convention and is never scaled to
// match the meter. Keys leave the server only as opaque IDs and masked labels.

// poolEstimateConvention is the only cost-to-points conversion. Stored costs
// from EffectiveFrom are subscription-equivalent for these plans; nothing else
// (API dollars, earlier costs, other plans, five-hour windows) is converted.
var poolEstimateConvention = struct {
	USDPerPoint   float64
	WindowSeconds int64
	EffectiveFrom time.Time
	Plans         []string
}{
	USDPerPoint:   0.50,
	WindowSeconds: 604_800,
	// 2026-12-01 00:00 America/Santiago (UTC-3 in December).
	EffectiveFrom: time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC),
	// The adjusted $200 plans: Codex Pro and Claude Max 20x.
	Plans: []string{"codex:pro-20x", "claude:max-20x"},
}

const (
	poolEstimateMaxDays        = 30
	poolEstimateMaxCredentials = 100

	PoolStepEstimated  = "estimated"
	PoolStepPending    = "pending"
	PoolStepPlan       = "plan"
	PoolStepPreCutover = "pre_cutover"
	PoolStepUnpriced   = "unpriced"
)

type PoolEstimateRequest struct {
	AuthIndexes []string
	Days        int
	Now         time.Time
}

type PoolEstimateKeyUse struct {
	KeyID    string `json:"key_id"`
	Requests int64  `json:"requests"`
	// CostUSD is omitted when any of the key's requests in the step is unpriced.
	CostUSD *float64 `json:"cost_usd,omitempty"`
	// Points is set only when the step's status is estimated.
	Points *float64 `json:"points,omitempty"`
}

// PoolEstimateStep is one accounting interval (start, end]: from the previous
// reading's first observation (or the window start, at 100%) to this reading's
// first observation. Intervals tile the window, so every request counts once.
type PoolEstimateStep struct {
	FromPercent int                  `json:"from_percent"`
	ToPercent   int                  `json:"to_percent"`
	Start       time.Time            `json:"start"`
	End         time.Time            `json:"end"`
	Status      string               `json:"status"`
	Keys        []PoolEstimateKeyUse `json:"keys"`
}

// PoolEstimateCycle is one weekly window, clipped to upstream's effective period.
type PoolEstimateCycle struct {
	WindowStartedAt time.Time          `json:"window_started_at"`
	EffectiveEnd    time.Time          `json:"effective_end"`
	Steps           []PoolEstimateStep `json:"steps"`
}

type PoolEstimateCredential struct {
	AuthIndex string              `json:"auth_index"`
	Plan      *string             `json:"plan,omitempty"`
	Cycles    []PoolEstimateCycle `json:"cycles"`
}

type PoolEstimateResponse struct {
	Keys        []PoolKeyLabel           `json:"keys"`
	Credentials []PoolEstimateCredential `json:"credentials"`
}

type PoolKeyLabel struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// PoolEstimate reads stored readings and usage events only. It never collects
// quota, prunes the quota cache or writes data.
func (s *Service) PoolEstimate(ctx context.Context, request PoolEstimateRequest) (PoolEstimateResponse, error) {
	convention := poolEstimateConvention
	response := PoolEstimateResponse{Keys: []PoolKeyLabel{}, Credentials: []PoolEstimateCredential{}}
	if s == nil || s.db == nil {
		return response, fmt.Errorf("pool estimate: service database is nil")
	}
	authIndexes := uniqueTrimmed(request.AuthIndexes)
	if len(authIndexes) == 0 || len(authIndexes) > poolEstimateMaxCredentials {
		return response, fmt.Errorf("%w: between 1 and %d auth_index values are required", ErrValidation, poolEstimateMaxCredentials)
	}
	days := request.Days
	if days <= 0 || days > poolEstimateMaxDays {
		days = poolEstimateMaxDays
	}
	now := request.Now
	if now.IsZero() {
		now = time.Now()
	}
	rangeStart := now.Add(-time.Duration(days) * 24 * time.Hour)

	credentials, err := repository.LoadQuotaPoolCredentials(ctx, s.db, authIndexes, []string{"claude", "codex"})
	if err != nil {
		return response, err
	}
	// Only weekly cycles are read: five-hour windows are never converted.
	cycles, err := repository.LoadQuotaPoolCycles(ctx, s.db, credentials, convention.WindowSeconds, rangeStart, now)
	if err != nil {
		return response, err
	}
	through, err := repository.LoadLatestUsageEventTime(ctx, s.db)
	if err != nil {
		return response, err
	}
	plans := s.poolEstimatePlans(ctx, credentials)

	byCredential := make(map[string][]repository.QuotaPoolCycle)
	for _, cycle := range cycles {
		byCredential[cycle.AuthIndex] = append(byCredential[cycle.AuthIndex], cycle)
	}
	rawKeys := make(map[string]struct{})
	type pendingStep struct {
		credential, cycle, step int
		keys                    map[string]*poolKeyAccumulator
	}
	pending := make([]pendingStep, 0)
	for _, credential := range credentials {
		out := PoolEstimateCredential{AuthIndex: credential.AuthIndex, Plan: plans[credential.AuthIndex], Cycles: []PoolEstimateCycle{}}
		owned := byCredential[credential.AuthIndex]
		if len(owned) > 0 {
			events, err := repository.LoadQuotaPoolEvents(ctx, s.db, credential.Provider, credential.AuthIndex, owned[0].WindowStartedAt, now)
			if err != nil {
				return response, err
			}
			credentialPlanAllowed := poolPlanAllowed(credential.Provider, out.Plan)
			for _, cycle := range owned {
				// A corrected label cannot establish which plan applied to costs within a mixed cycle.
				planAllowed := credentialPlanAllowed && !cycle.MixedPlan &&
					(!cycle.HasPlanMetadata || poolPlanAllowed(credential.Provider, cycle.SubscriptionPlan))
				outCycle := PoolEstimateCycle{WindowStartedAt: cycle.WindowStartedAt, EffectiveEnd: cycle.EffectiveEnd, Steps: []PoolEstimateStep{}}
				from, start := 100, cycle.WindowStartedAt
				for _, reading := range cycle.Readings {
					step := PoolEstimateStep{FromPercent: from, ToPercent: reading.RemainingPercent, Start: start, End: reading.FirstObservedAt, Keys: []PoolEstimateKeyUse{}}
					keys, unpriced := aggregatePoolStep(events, step.Start, step.End)
					step.Status = poolStepStatus(planAllowed, step, unpriced, through)
					for raw := range keys {
						rawKeys[raw] = struct{}{}
					}
					pending = append(pending, pendingStep{credential: len(response.Credentials), cycle: len(out.Cycles), step: len(outCycle.Steps), keys: keys})
					outCycle.Steps = append(outCycle.Steps, step)
					from, start = reading.RemainingPercent, reading.FirstObservedAt
				}
				out.Cycles = append(out.Cycles, outCycle)
			}
		}
		response.Credentials = append(response.Credentials, out)
	}

	ids, labels, err := s.poolKeyIDs(ctx, rawKeys)
	if err != nil {
		return response, err
	}
	response.Keys = labels
	for _, item := range pending {
		step := &response.Credentials[item.credential].Cycles[item.cycle].Steps[item.step]
		for raw, use := range item.keys {
			entry := PoolEstimateKeyUse{KeyID: ids[raw], Requests: use.requests}
			if !use.unpriced {
				cost := use.cost
				entry.CostUSD = &cost
				if step.Status == PoolStepEstimated {
					// The single conversion: stored subscription-equivalent cost / USD per point.
					points := cost / convention.USDPerPoint
					entry.Points = &points
				}
			}
			step.Keys = append(step.Keys, entry)
		}
		sort.SliceStable(step.Keys, func(left, right int) bool { return step.Keys[left].KeyID < step.Keys[right].KeyID })
	}
	return response, nil
}

// PoolHistoryPoint is one recorded remaining-quota reading.
type PoolHistoryPoint struct {
	At               time.Time
	RemainingPercent int
}

// PoolHistoryCycle is one weekly window, clipped to upstream's effective period.
type PoolHistoryCycle struct {
	Start, End, ResetAt time.Time
	Points              []PoolHistoryPoint
}

// PoolHistory returns recorded weekly readings by credential: the current
// window plus three days of burn before it. It reads stored quota only: no
// usage, costs or keys, and it never collects quota or writes data.
func (s *Service) PoolHistory(ctx context.Context, authIndexes []string) (map[string][]PoolHistoryCycle, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("pool history: service database is nil")
	}
	credentials, err := repository.LoadQuotaPoolCredentials(ctx, s.db, authIndexes, []string{"claude", "codex"})
	if err != nil {
		return nil, err
	}
	now := time.Now()
	cycles, err := repository.LoadQuotaPoolCycles(ctx, s.db, credentials, quotaWindowSevenDaySeconds, now.Add(-10*24*time.Hour), now)
	if err != nil {
		return nil, err
	}
	history := make(map[string][]PoolHistoryCycle, len(credentials))
	for _, cycle := range cycles {
		points := make([]PoolHistoryPoint, 0, len(cycle.Readings)+1)
		if cycle.StartPercent != nil {
			points = append(points, PoolHistoryPoint{At: cycle.WindowStartedAt, RemainingPercent: *cycle.StartPercent})
		}
		for _, reading := range cycle.Readings {
			points = append(points, PoolHistoryPoint{At: reading.FirstObservedAt, RemainingPercent: reading.RemainingPercent})
		}
		history[cycle.AuthIndex] = append(history[cycle.AuthIndex], PoolHistoryCycle{Start: cycle.WindowStartedAt, End: cycle.EffectiveEnd, ResetAt: cycle.ResetAt, Points: points})
	}
	return history, nil
}

type poolKeyAccumulator struct {
	requests int64
	cost     float64
	unpriced bool
}

// aggregatePoolStep sums events in (start, end] per raw key.
func aggregatePoolStep(events []repository.QuotaPoolEvent, start, end time.Time) (map[string]*poolKeyAccumulator, bool) {
	keys := make(map[string]*poolKeyAccumulator)
	unpriced := false
	first := sort.Search(len(events), func(index int) bool { return events[index].At.After(start) })
	for index := first; index < len(events) && !events[index].At.After(end); index++ {
		event := events[index]
		use := keys[event.APIGroupKey]
		if use == nil {
			use = &poolKeyAccumulator{}
			keys[event.APIGroupKey] = use
		}
		use.requests++
		if event.CostUSD == nil || math.IsNaN(*event.CostUSD) || math.IsInf(*event.CostUSD, 0) {
			use.unpriced = true
			unpriced = true
		} else {
			use.cost += *event.CostUSD
		}
	}
	return keys, unpriced
}

func poolStepStatus(planAllowed bool, step PoolEstimateStep, unpriced bool, through *time.Time) string {
	switch {
	case through == nil || step.End.After(*through):
		return PoolStepPending
	case !planAllowed:
		return PoolStepPlan
	case step.Start.Before(poolEstimateConvention.EffectiveFrom):
		return PoolStepPreCutover
	case unpriced:
		return PoolStepUnpriced
	default:
		return PoolStepEstimated
	}
}

func poolPlanAllowed(provider string, plan *string) bool {
	if plan == nil {
		return false
	}
	want := provider + ":" + strings.ToLower(strings.TrimSpace(*plan))
	for _, allowed := range poolEstimateConvention.Plans {
		if allowed == want {
			return true
		}
	}
	return false
}

// poolEstimatePlans uses upstream's persisted plan and legacy Codex metadata
// rules. Older Claude identities can still use an unexpired cached plan.
func (s *Service) poolEstimatePlans(ctx context.Context, credentials []repository.QuotaPoolCredential) map[string]*string {
	plans := make(map[string]*string, len(credentials))
	claude := make([]string, 0)
	for _, credential := range credentials {
		subscription := ResolveIdentitySubscription(entities.UsageIdentity{
			AuthType:         entities.UsageIdentityAuthTypeCredential,
			Type:             credential.Provider,
			PlanType:         credential.PlanType,
			SubscriptionPlan: credential.SubscriptionPlan,
		})
		if subscription != nil {
			plan := subscription.Plan
			plans[credential.AuthIndex] = &plan
		} else if credential.Provider == "claude" {
			claude = append(claude, credential.AuthIndex)
		}
	}
	if len(claude) > 0 {
		if cache, err := s.PeekCachedQuota(ctx, CacheRequest{AuthIndexes: claude}); err == nil {
			for _, item := range cache.Items {
				if item.Quota != nil && item.Quota.Subscription != nil && item.Quota.Subscription.Provider == "claude" {
					plan := item.Quota.Subscription.Plan
					plans[item.AuthIndex] = &plan
				}
			}
		}
	}
	return plans
}

// poolKeyIDs maps raw group keys to opaque IDs and masked labels.
func (s *Service) poolKeyIDs(ctx context.Context, raw map[string]struct{}) (map[string]string, []PoolKeyLabel, error) {
	ids := make(map[string]string, len(raw))
	labels := make([]PoolKeyLabel, 0, len(raw))
	lookup := make([]string, 0, len(raw))
	for key := range raw {
		if strings.TrimSpace(key) != "" {
			lookup = append(lookup, key)
		}
	}
	rows, err := repository.LoadQuotaPoolAPIKeys(ctx, s.db, lookup)
	if err != nil {
		return nil, nil, err
	}
	known := make(map[string]entities.CPAAPIKey, len(rows))
	for _, row := range rows {
		known[row.APIKey] = row
	}
	unregistered := make([]string, 0)
	for key := range raw {
		if strings.TrimSpace(key) == "" {
			ids[key] = "none"
			labels = append(labels, PoolKeyLabel{ID: "none", Label: "No API key"})
		} else if row, ok := known[key]; ok {
			id := "key-" + strconv.FormatInt(row.ID, 10)
			ids[key] = id
			labels = append(labels, PoolKeyLabel{ID: id, Label: helper.CPAAPIKeyDisplayName(row)})
		} else {
			unregistered = append(unregistered, key)
		}
	}
	sort.Strings(unregistered)
	for index, key := range unregistered {
		id := "unregistered-" + strconv.Itoa(index+1)
		ids[key] = id
		labels = append(labels, PoolKeyLabel{ID: id, Label: helper.RedactSensitiveValue(key)})
	}
	sort.SliceStable(labels, func(left, right int) bool { return labels[left].ID < labels[right].ID })
	return ids, labels, nil
}

func uniqueTrimmed(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}
