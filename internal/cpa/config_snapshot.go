package cpa

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"cpa-usage-keeper/internal/cpa/dto/cpaapikeys"
	"cpa-usage-keeper/internal/cpa/dto/providerconfig"
	"cpa-usage-keeper/internal/cpa/dto/response"
)

type configSnapshotProviderSpec struct {
	providerType   string
	jsonKey        string
	kind           string
	defaultBaseURL string
}

var configSnapshotProviderSpecs = []configSnapshotProviderSpec{
	{providerType: "gemini", jsonKey: "gemini", kind: "gemini api keys"},
	{providerType: "gemini-interactions", jsonKey: "interactions", kind: "interactions api keys"},
	{providerType: "claude", jsonKey: "claude", kind: "claude api keys"},
	{providerType: "codex", jsonKey: "codex", kind: "codex api keys"},
	{providerType: "meta", jsonKey: "meta", kind: "meta api keys", defaultBaseURL: "https://api.meta.ai/v1"},
	{providerType: "xai", jsonKey: "xai", kind: "xai api keys"},
	{providerType: "vertex", jsonKey: "vertex", kind: "vertex api keys"},
}

// FetchConfigSnapshot 通过一次 GET /v8/management/config 批量获取访问 Key 与各供应商分组配置，
// 同时透传强 ETag 供同步层在配置未变更时跳过重复解析与数据库 diff。
func (c *Client) FetchConfigSnapshot(ctx context.Context) (*response.ConfigSnapshotResult, error) {
	result := &response.ConfigSnapshotResult{
		Providers:    make(map[string]*response.ProviderKeyConfigResult, len(configSnapshotProviderSpecs)),
		ProviderErrs: make(map[string]error),
	}
	statusCode, body, headers, err := c.doManagementJSONRequestWithHeaders(ctx, http.MethodGet, cpaManagementConfigEndpoint, nil, nil, "config snapshot", nil)
	result.StatusCode = statusCode
	result.ETag = headers.Get("ETag")
	if err != nil {
		return result, err
	}

	var root struct {
		Access  map[string]json.RawMessage `json:"access"`
		APIKeys map[string]json.RawMessage `json:"api-keys"`
	}
	if err := json.Unmarshal(body, &root); err != nil {
		return result, fmt.Errorf("decode management config snapshot json: %w", err)
	}

	// 解析客户端访问 api-keys：与单独 GET /v8/management/config/access/api-keys 保持一致，缺失视为错误而非清空。
	apiKeysResult := &response.ManagementAPIKeysResult{StatusCode: statusCode}
	if rawAPIKeys, ok := root.Access["api-keys"]; ok {
		apiKeysResult.Body = rawAPIKeys
		if err := json.Unmarshal(rawAPIKeys, &apiKeysResult.Payload); err != nil {
			result.APIKeysErr = fmt.Errorf("decode management api keys json: %w", err)
		}
	} else {
		result.APIKeysErr = &httpStatusError{kind: "management api keys", statusCode: http.StatusNotFound, cpaVersion: headers.Get("X-CPA-VERSION")}
	}
	result.APIKeys = apiKeysResult

	// 解析各标准供应商分组配置；某个供应商缺省表示该供应商未配置（合法空集合）。
	for _, spec := range configSnapshotProviderSpecs {
		providerResult := &response.ProviderKeyConfigResult{StatusCode: statusCode, ETag: result.ETag}
		rawGroup, exists := root.APIKeys[spec.jsonKey]
		if !exists || isRawJSONEmptyOrNull(rawGroup) {
			providerResult.Document = &providerconfig.Document{}
			providerResult.Payload = []providerconfig.ProviderKeyConfig{}
			result.Providers[spec.providerType] = providerResult
			continue
		}
		providerResult.Body = rawGroup
		var document providerconfig.Document
		if err := json.Unmarshal(rawGroup, &document); err != nil {
			result.Providers[spec.providerType] = providerResult
			result.ProviderErrs[spec.providerType] = fmt.Errorf("decode management %s json: %w", spec.kind, err)
			continue
		}
		payload, err := document.ProviderKeys(spec.defaultBaseURL)
		if err != nil {
			result.Providers[spec.providerType] = providerResult
			result.ProviderErrs[spec.providerType] = fmt.Errorf("decode management %s json: %w", spec.kind, err)
			continue
		}
		providerResult.Document = &document
		providerResult.Payload = payload
		result.Providers[spec.providerType] = providerResult
	}

	// 解析 openai-compatibility 分组；缺失同样视为合法空集合。
	openAIResult := &response.OpenAICompatibilityResult{StatusCode: statusCode, ETag: result.ETag}
	if rawOpenAI, exists := root.APIKeys["openai-compatibility"]; !exists || isRawJSONEmptyOrNull(rawOpenAI) {
		openAIResult.Document = &providerconfig.Document{}
		openAIResult.Payload = []providerconfig.OpenAICompatibilityConfig{}
	} else {
		openAIResult.Body = rawOpenAI
		var document providerconfig.Document
		if err := json.Unmarshal(rawOpenAI, &document); err != nil {
			result.OpenAICompatErr = fmt.Errorf("decode management openai compatibility json: %w", err)
		} else if payload, err := document.OpenAIProviders(); err != nil {
			result.OpenAICompatErr = fmt.Errorf("decode management openai compatibility json: %w", err)
		} else {
			openAIResult.Document = &document
			openAIResult.Payload = payload
		}
	}
	result.OpenAICompatibility = openAIResult

	return result, nil
}

func isRawJSONEmptyOrNull(raw json.RawMessage) bool {
	trimmed := strings.TrimSpace(string(raw))
	return trimmed == "" || trimmed == "null"
}

// compile-time check ensuring cpaapikeys package stays wired through ManagementAPIKeysResult.
var _ cpaapikeys.ManagementAPIKeysResponse
