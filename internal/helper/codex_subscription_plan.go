package helper

import "strings"

// NormalizeCodexSubscriptionPlan 将已知 Codex 套餐别名转换为稳定机器值。
func NormalizeCodexSubscriptionPlan(rawPlan string) string {
	displayPlan := strings.TrimSpace(rawPlan)
	if displayPlan == "" {
		return ""
	}
	canonicalPlan := strings.ToLower(displayPlan)
	switch canonicalPlan {
	case "pro":
		canonicalPlan = "pro-20x"
	case "prolite", "pro-lite", "pro_lite", "pro-5x":
		canonicalPlan = "pro-10x"
	case "promax", "pro-max", "pro_max":
		canonicalPlan = "pro-50x"
	case "free", "go", "plus", "team", "business", "edu", "pro-10x", "pro-20x", "pro-50x", "enterprise":
		// 已知套餐返回稳定机器值；未知套餐保留上游原始显示值。
	default:
		canonicalPlan = displayPlan
	}
	return canonicalPlan
}
