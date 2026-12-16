package api

import (
	"context"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/service"
	"github.com/gin-gonic/gin"
)

// loadUsageResolutionData 为 Request Events Source 下拉和 Credentials 加载所需的活跃 usage identities。
func loadUsageResolutionData(
	c *gin.Context,
	usageIdentityProvider service.UsageIdentityProvider,
) ([]entities.UsageIdentity, error) {
	if usageIdentityProvider == nil {
		return []entities.UsageIdentity{}, nil
	}

	// Request Events 的 Source 下拉和 Credentials 的展示解析只需要活跃身份，直接调用 SQL 层 active-only 查询。
	return usageIdentityProvider.ListActiveUsageIdentities(c.Request.Context())
}

// loadUsageIdentityResolver 加载包含历史已删除记录的身份解析器，使已删除来源保留品牌图标与别名。
func loadUsageIdentityResolver(ctx context.Context, usageIdentityProvider service.UsageIdentityProvider) (usageIdentityResolver, error) {
	if usageIdentityProvider == nil {
		return usageIdentityResolver{}, nil
	}
	identities, err := usageIdentityProvider.ListUsageIdentities(ctx)
	if err != nil {
		return usageIdentityResolver{}, err
	}
	return newUsageIdentityResolverIncludingDeleted(identities), nil
}
