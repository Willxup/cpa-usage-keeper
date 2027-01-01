package service

import (
	"context"
	"fmt"
	"strings"
	"time"

	"cpa-usage-keeper/internal/cpa/dto/credentials"
	"cpa-usage-keeper/internal/cpa/dto/response"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"gorm.io/gorm"
)

// syncCredentials 将 CPA credentials 映射为 OAuth 类 usage identities，按 auth_type 整体替换并返回是否实际变更。
func syncCredentials(ctx context.Context, db *gorm.DB, result *response.CredentialsResult, fetchErr error, now time.Time, onSynced func([]entities.UsageIdentity)) (bool, error) {
	if fetchErr != nil {
		return false, fmt.Errorf("fetch credentials: %w", fetchErr)
	}
	if db == nil {
		return false, fmt.Errorf("database is nil")
	}
	if result == nil {
		return false, fmt.Errorf("fetch credentials: empty response")
	}
	identities := make([]entities.UsageIdentity, 0, len(result.Payload.Files))
	for _, file := range result.Payload.Files {
		identities = append(identities, credentialUsageIdentity(file))
	}
	changed, err := repository.ReplaceUsageIdentitiesForAuthTypeWithChanged(ctx, db, identities, entities.UsageIdentityAuthTypeCredential, now)
	if err != nil {
		return false, fmt.Errorf("sync credential usage identities: %w", err)
	}
	if onSynced != nil {
		onSynced(identities)
	}
	return changed, nil
}

// credentialUsageIdentityExtension 为已有 Codex 与 xAI Credential 追加专属字段，不改变通用映射。
type credentialUsageIdentityExtension func(credentials.Credential, *entities.UsageIdentity)

// credentialUsageIdentityExtensions 按规范化 Credential type 选择既有专属解析逻辑。
var credentialUsageIdentityExtensions = map[string]credentialUsageIdentityExtension{
	// Codex 解析 ChatGPT id_token 的账户、窗口和套餐字段。
	"codex": extendCodexCredentialUsageIdentity,
	// xAI 解析 CPA claims 中的稳定 user id 候选。
	"xai": extendXAICredentialUsageIdentity,
}

// credentialUsageIdentity 先走通用身份映射，再按 type 追加既有专属字段。
func credentialUsageIdentity(file credentials.Credential) entities.UsageIdentity {
	// identity 从所有 Credentials 共用字段开始构造。
	identity := baseCredentialUsageIdentity(file)
	// 仅保留 CPA 本次声明可用的限额插件；明确禁用优先于同时出现的 ID。
	if file.SupportsQuota == nil || *file.SupportsQuota {
		identity.QuotaPluginID = stringValue(strings.TrimSpace(file.QuotaPluginID))
	}
	// type 只用于选择专属字段解析，原始 Type 字段仍保存在 identity。
	if extend, ok := credentialUsageIdentityExtensions[strings.ToLower(strings.TrimSpace(file.Type))]; ok {
		// 专属扩展只修改自己负责的 nullable 字段。
		extend(file, &identity)
	}
	// ProjectID 继续按既有 Gemini 家族规则解析，unsupported type 返回 nil。
	identity.ProjectID = resolveCredentialProjectID(file)
	// 返回完整 OAuth identity 供 repository replace。
	return identity
}

// baseCredentialUsageIdentity 写入所有 credentials 共享字段，专属字段由扩展函数补充。
func baseCredentialUsageIdentity(file credentials.Credential) entities.UsageIdentity {
	// 返回不含 Keeper-only alias 和统计字段的上游 metadata 输入。
	return entities.UsageIdentity{
		// Name 按 email、label、name、auth-index 保持原 fallback 顺序。
		Name: firstNonEmpty(file.Email, file.Label, file.Name, file.AuthIndex),
		// AuthType 固定为 Credential，与 API Key identity 隔离。
		AuthType: entities.UsageIdentityAuthTypeCredential,
		// AuthTypeName 与 usage_events 的 oauth 关联规则一致。
		AuthTypeName: "oauth",
		// Identity 只接收 CPA auth-index。
		Identity: file.AuthIndex,
		// Type 保留 CPA Credential 原始类型。
		Type: file.Type,
		// Provider 保留 CPA 独立 provider 字段。
		Provider: file.Provider,
		// Prefix 保留 CPA 独立 prefix 字段。
		Prefix: file.Prefix,
		// FileName 保存 CPA name 的非空值，不参与展示名 fallback 反写。
		FileName: stringValue(file.Name),
		// FilePath 保存 CPA path 的非空值。
		FilePath: stringValue(file.Path),
		// Priority 原样保留 CPA nullable 语义。
		Priority: file.Priority,
		// Disabled 原样保留 CPA nullable 语义。
		Disabled: file.Disabled,
		// Note 原样保留 CPA nullable 语义。
		Note: file.Note,
	}
}

// extendCodexCredentialUsageIdentity 只为 type=codex 写入订阅与 SIWC 快照。
func extendCodexCredentialUsageIdentity(file credentials.Credential, identity *entities.UsageIdentity) {
	// SIWC 是列表响应的本地快照，缺失字段保持 nil 以清除旧值。
	identity.SIWCBindSupported = file.SIWCBindSupported
	identity.SIWCBound = file.SIWCBound
	identity.UseSIWC = file.UseSIWC
	identity.SIWCStatus = file.SIWCStatus
	identity.SIWCExpiresAt = file.SIWCExpiresAt
	// AccountID 继续使用既有 exact-key 解析 helper。
	identity.AccountID = resolveCodexAccountID(file)
	// ActiveStart 继续规范化 id_token 的开始时间。
	identity.ActiveStart = resolveCodexActiveStart(file)
	// ActiveUntil 继续规范化 id_token 的结束时间。
	identity.ActiveUntil = resolveCodexActiveUntil(file)
	// PlanType 继续保留 id_token 的套餐类型。
	identity.PlanType = resolveCodexPlanType(file)
}

// extendXAICredentialUsageIdentity 只为 OAuth/Credential xAI 身份写入 claims user id。
func extendXAICredentialUsageIdentity(file credentials.Credential, identity *entities.UsageIdentity) {
	// 未命中候选时保持 nil，使成功重同步可以清掉旧值。
	identity.XAIUserID = resolveXAIUserID(file)
}
