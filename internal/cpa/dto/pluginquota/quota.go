package pluginquota

// Quota contains normalized quota data returned by a CPA plugin.
type Quota struct {
	ServerTimeOffsetMs int64         `json:"serverTimeOffsetMs"`
	Subscription       *Subscription `json:"subscription"`
	Groups             []Group       `json:"groups"`
}
type Subscription struct {
	Plan     string `json:"plan"`
	TierName string `json:"tierName"`
	TierID   string `json:"tierId"`
}
type Group struct {
	Buckets []Bucket `json:"buckets"`
}
type Bucket struct {
	Window            string   `json:"window"`
	RemainingFraction *float64 `json:"remainingFraction"`
	ResetTime         string   `json:"resetTime"`
}
