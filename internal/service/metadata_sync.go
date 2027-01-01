package service

import (
	"context"
	"fmt"
	"strings"

	"cpa-usage-keeper/internal/cpa/dto/response"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service/providermetadata"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/sirupsen/logrus"
)

func (s *SyncService) configETagMatches(etag string, credentialVersion uint64) bool {
	if etag == "" {
		return false
	}
	s.configETagMu.Lock()
	matched := s.configETag == etag && s.configETagCredVer == credentialVersion
	s.configETagMu.Unlock()
	return matched
}

func (s *SyncService) updateConfigETag(etag string, credentialVersion uint64) {
	s.configETagMu.Lock()
	s.configETag = etag
	s.configETagCredVer = credentialVersion
	s.configETagMu.Unlock()
}

// SyncMetadata 分别提交三类 CPA metadata，按已提交的身份变化通知后台补算。
func (s *SyncService) SyncMetadata(ctx context.Context) error {
	// metadata 入口仍复用原 validate，并保留老构造器的 client 回填行为。
	if err := s.validate(syncMetadataRequired); err != nil {
		// 配置不完整时不发起任何远端读取。
		return err
	}
	// 开始日志保持原有 debug 级别和 message。
	logrus.Debug("metadata sync started")
	// 远端读取前固定版本，覆盖远端快照已返回但本地 diff 尚未读取的竞争窗口。
	credentialVersion := s.credentialMetadata.snapshotVersion()
	// 同一轮 metadata 写入与兼容同步补算共用该时间；后台 Runner 使用自己的事务时间。
	fetchedAt := timeutil.NormalizeStorageTime(s.now())
	// Credentials 先读取，但失败不跳过后续两类 metadata。
	credentialsResult, credentialsErr := s.metadataFetcher.FetchCredentials(ctx)

	// 优先通过单次 GET /v8/management/config 合并获取 access.api-keys 与 8 组供应商配置（9→1 GET）；
	// 仅在目标 CPA 不支持或接口失败时自动回退 9 路独立端点。
	var (
		apiKeysResult    *response.ManagementAPIKeysResult
		apiKeysErr       error
		providerSnapshot providermetadata.Snapshot
		providerFetchErr error
		configETag       string
		configUnchanged  bool
	)
	usedSnapshot := false
	if snapshotFetcher, ok := s.metadataFetcher.(ConfigSnapshotMetadataFetcher); ok {
		if snap, snapErr := snapshotFetcher.FetchConfigSnapshot(ctx); snapErr == nil && snap != nil {
			usedSnapshot = true
			configETag = strings.TrimSpace(snap.ETag)
			if snap.APIKeysErr == nil && len(snap.ProviderErrs) == 0 && snap.OpenAICompatErr == nil &&
				s.configETagMatches(configETag, credentialVersion) {
				// 配置 ETag 与本地凭据版本均未变化，跳过管理 Key 与供应商身份的重复 diff 与写入。
				configUnchanged = true
			} else {
				apiKeysResult = snap.APIKeys
				apiKeysErr = snap.APIKeysErr
				providerSnapshot, providerFetchErr = providermetadata.Fetch(ctx, configSnapshotProviderAdapter{snapshot: snap})
			}
		}
	}
	if !usedSnapshot {
		// 管理 API Keys 保持第二个读取位置，失败同样不阻止 provider。
		apiKeysResult, apiKeysErr = s.metadataFetcher.FetchManagementAPIKeys(ctx)
		// 八个 provider endpoint 只在纯包内并发，返回按 registry 确定性归并的 snapshot。
		providerSnapshot, providerFetchErr = providermetadata.Fetch(ctx, s.metadataFetcher)
	}

	// Credentials 先进入自己的 repository 事务，保持原有写入顺序。
	var authChanged bool
	authApplied, authSyncErr := s.credentialMetadata.persistSnapshot(credentialVersion, func() error {
		var err error
		authChanged, err = syncCredentials(ctx, s.db, credentialsResult, credentialsErr, fetchedAt, s.onCredentialsSynced)
		return err
	})
	if !authApplied && credentialsErr != nil {
		authSyncErr = fmt.Errorf("fetch credentials: %w", credentialsErr)
	}

	var (
		apiKeySyncErr      error
		providerApplied    bool
		providerChanged    bool
		providerSyncErr    error
		providerWarningErr error
	)
	if !configUnchanged {
		// 管理 API Keys 第二个串行写入，不与 SQLite provider 写入并发。
		apiKeySyncErr = syncManagementAPIKeys(s.db, apiKeysResult, apiKeysErr, fetchedAt)
		// provider snapshot 最后一次进入 scoped replace 单事务，并分开返回 persistence error 与 fetch warning。
		providerApplied, providerSyncErr = s.credentialMetadata.persistSnapshot(credentialVersion, func() error {
			var persistErr error
			providerChanged, persistErr, providerWarningErr = persistProviderMetadata(ctx, s.db, providerSnapshot, providerFetchErr, fetchedAt)
			return persistErr
		})
		if !providerApplied && providerFetchErr != nil {
			providerWarningErr = fmt.Errorf("fetch provider metadata: %w", providerFetchErr)
		}
		// 独立接口可能已写入另一份配置，只有完整落库的快照才能复用 ETag。
		if usedSnapshot && apiKeySyncErr == nil && providerApplied && providerSyncErr == nil && providerWarningErr == nil {
			s.updateConfigETag(configETag, credentialVersion)
		} else {
			s.updateConfigETag("", 0)
		}
	}

	// 各类身份独立提交。其他接口失败不会回滚已有变化，下一轮也未必再有变更。
	if authChanged || providerChanged {
		s.InvalidateIdentityTypeCache()
		if s.usageAggregation != nil {
			s.usageAggregation.NotifyUsageIdentitiesChanged()
		}
	}

	// 任一身份或管理 Key 持久化落地后立即失效 SSE 实时元数据缓存，避免继续返回旧名称/旧 Key 展示。
	if (authChanged || providerChanged || (!configUnchanged && apiKeySyncErr == nil)) && s.usageEventsLive != nil {
		s.usageEventsLive.InvalidateMetadata()
	}

	// 三类持久化错误按 Credentials、管理 key、provider 的既有顺序合并。
	upsertErr := joinErrors(authSyncErr, apiKeySyncErr, providerSyncErr)
	// 没有后台 runner 的兼容调用方仍在本轮写入成功后同步补算。
	var aggregateErr error
	if upsertErr == nil && s.usageAggregation == nil {
		if err := repository.AggregateUsageIdentityStats(ctx, s.db, fetchedAt); err != nil {
			aggregateErr = fmt.Errorf("aggregate usage identity stats: %w", err)
		}
	}
	// 最终顺序保持 persistence、兼容 aggregate、provider warning；生产后台聚合仍有独立生命周期。
	err := joinErrors(upsertErr, aggregateErr, providerWarningErr)
	// 完成日志默认沿用 completed 状态。
	fields := logrus.Fields{
		// status 字段保持现有 dashboard/runtime 观察语义。
		"status": "completed",
	}
	// 任一 warning 或错误都只改变完成状态，不回滚已提交的独立事务。
	if err != nil {
		// completed_with_warnings 保持原有非 fail-fast 表达。
		fields["status"] = "completed_with_warnings"
		// error 只写稳定合并后的错误；provider client 已保证不泄漏 response body。
		fields["error"] = err.Error()
	}
	// 完成日志保持原有 debug 级别和 message。
	logrus.WithFields(fields).Debug("metadata sync finished")
	// 返回全部可观察错误，同时保留本轮已提交数据。
	return err
}
