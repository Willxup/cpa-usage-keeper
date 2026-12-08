package cpa

import (
	"context"
	"cpa-usage-keeper/internal/cpa/dto/pluginquota"
)

// FetchZCodeQuota delegates credentials and token refresh to the CPA plugin.
func (c *Client) FetchZCodeQuota(ctx context.Context, authIndex string) (*pluginquota.Quota, error) {
	result := &pluginquota.Quota{}
	_, _, err := c.doManagementJSONPostRequest(ctx, "/v8/management/plugins/omc-zcode-oauth/quota", struct {
		AuthIndex string `json:"auth_index"`
	}{AuthIndex: authIndex}, result, "ZCode quota")
	if err != nil {
		return nil, err
	}
	return result, nil
}
