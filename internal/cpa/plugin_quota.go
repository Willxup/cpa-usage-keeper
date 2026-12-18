package cpa

import (
	"context"
	"fmt"
	"strings"

	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
)

// FetchPluginQuota 使用 CPA 已保存的凭证，Keeper 不接收或转发厂商令牌。
func (c *Client) FetchPluginQuota(ctx context.Context, provider, authIndex string) (*pluginquota.Response, error) {
	id := pluginquota.ID(provider)
	authIndex = strings.TrimSpace(authIndex)
	if id == "" || authIndex == "" {
		return nil, fmt.Errorf("invalid plugin quota provider or auth index")
	}
	result := &pluginquota.Response{Path: "/v8/management/plugins/" + id + "/quota"}
	status, body, err := c.doManagementJSONPostRequest(ctx, result.Path, map[string]string{"auth_index": authIndex}, result, "plugin quota")
	result.StatusCode, result.Body = status, body
	if err == nil && result.Subscription == nil && len(result.Groups) == 0 && len(result.Summary) == 0 {
		err = fmt.Errorf("empty CPA plugin quota response")
	}
	return result, err
}
