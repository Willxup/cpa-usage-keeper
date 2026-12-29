package service

import (
	"context"

	"cpa-usage-keeper/internal/cpa/dto/response"
	"cpa-usage-keeper/internal/service/providermetadata"
)

// MetadataFetcher 汇总 Credentials、管理 API Keys 与八个 provider endpoint 的只读依赖。
type MetadataFetcher interface {
	// FetchCredentials 读取 CPA OAuth/Credential metadata。
	FetchCredentials(context.Context) (*response.CredentialsResult, error)
	// FetchManagementAPIKeys 读取 CPA 管理接口访问 key 清单。
	FetchManagementAPIKeys(context.Context) (*response.ManagementAPIKeysResult, error)
	// Fetcher 嵌入 provider 纯包定义的固定八来源接口，避免 service 再维护第二份列表。
	providermetadata.Fetcher
}

// ConfigSnapshotMetadataFetcher 是可选的一体化配置快照能力（GET /v8/management/config），
// 单次请求拉取 access.api-keys 与全部 8 组供应商配置并透传 ETag，缺失或失败时回退 9 路旧接口。
type ConfigSnapshotMetadataFetcher interface {
	FetchConfigSnapshot(context.Context) (*response.ConfigSnapshotResult, error)
}

// CPAClientFetcher 保留 CPA client 的聚合接口边界，构造器和 validate 继续使用原有类型。
type CPAClientFetcher interface {
	// MetadataFetcher 表示真实 CPA client 必须满足完整 metadata 合同。
	MetadataFetcher
}

// configSnapshotProviderAdapter 将单次 FetchConfigSnapshot 的分组结果适配到既有 providermetadata.Fetcher 契约，
// 保持 8 组供应商的校验、去重与稳定错误拼接语义完全一致。
type configSnapshotProviderAdapter struct {
	snapshot *response.ConfigSnapshotResult
}

func (a configSnapshotProviderAdapter) providerResult(providerType string) (*response.ProviderKeyConfigResult, error) {
	if a.snapshot == nil {
		return nil, nil
	}
	return a.snapshot.Providers[providerType], a.snapshot.ProviderErrs[providerType]
}

func (a configSnapshotProviderAdapter) FetchCodexAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("codex")
}

func (a configSnapshotProviderAdapter) FetchXAIAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("xai")
}

func (a configSnapshotProviderAdapter) FetchGeminiAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("gemini")
}

func (a configSnapshotProviderAdapter) FetchInteractionsAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("gemini-interactions")
}

func (a configSnapshotProviderAdapter) FetchClaudeAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("claude")
}

func (a configSnapshotProviderAdapter) FetchVertexAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("vertex")
}

func (a configSnapshotProviderAdapter) FetchMetaAPIKeys(context.Context) (*response.ProviderKeyConfigResult, error) {
	return a.providerResult("meta")
}

func (a configSnapshotProviderAdapter) FetchOpenAICompatibility(context.Context) (*response.OpenAICompatibilityResult, error) {
	if a.snapshot == nil {
		return nil, nil
	}
	return a.snapshot.OpenAICompatibility, a.snapshot.OpenAICompatErr
}
