package cpa

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

var serverIDPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func (c *Client) FetchServerID(ctx context.Context) (string, error) {
	var body struct {
		ServerID string `json:"server-id"`
	}
	if _, _, err := c.doManagementJSONRequest(ctx, cpaManagementServerIDEndpoint, &body, "server identity"); err != nil {
		return "", err
	}
	if !serverIDPattern.MatchString(body.ServerID) || body.ServerID == "00000000-0000-0000-0000-000000000000" {
		return "", errors.New("invalid CPA server ID")
	}
	return strings.ToLower(body.ServerID), nil
}
