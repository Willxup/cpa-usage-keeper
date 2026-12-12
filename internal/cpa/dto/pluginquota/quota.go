package pluginquota

// ID 只接受已接入渠道，不能直接将凭证里的任意插件名拼入管理 API 路径。
func ID(provider string) string {
	switch provider {
	case "doubaowork":
		return "omc-doubaowork-oauth"
	case "qoder":
		return "omc-qoder-oauth"
	case "trae":
		return "omc-trae-oauth"
	case "workbuddy":
		return "omc-workbuddy-oauth"
	case "zcode":
		return "omc-zcode-oauth"
	default:
		return ""
	}
}

// Response 保留 CPA 管理响应供按需排障；不携带请求头或凭证内容。
type Response struct {
	Path         string        `json:"-"`
	StatusCode   int           `json:"-"`
	Body         []byte        `json:"-"`
	Subscription *Subscription `json:"subscription"`
	Groups       []Group       `json:"groups"`
	Summary      []Metric      `json:"summary"`
}

type Subscription struct {
	Plan     string `json:"plan"`
	TierName string `json:"tierName"`
	TierID   string `json:"tierId"`
}

type Group struct {
	DisplayName string   `json:"displayName"`
	Buckets     []Bucket `json:"buckets"`
}

type Bucket struct {
	Window            string   `json:"window"`
	RemainingFraction *float64 `json:"remainingFraction"`
	ResetTime         string   `json:"resetTime"`
	Description       string   `json:"description"`
}

type Metric struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Value    *float64 `json:"value"`
	Unit     string   `json:"unit"`
	Format   string   `json:"format"`
	Currency string   `json:"currency"`
}
