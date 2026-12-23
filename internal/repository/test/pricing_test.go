package test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
	"gorm.io/plugin/dbresolver"
)

type sqlCaptureLogger struct {
	gormlogger.Interface
	queries []string
}

func (l *sqlCaptureLogger) Trace(ctx context.Context, begin time.Time, fc func() (string, int64), err error) {
	sql, _ := fc()
	l.queries = append(l.queries, sql)
	if l.Interface != nil {
		l.Interface.Trace(ctx, begin, fc, err)
	}
}

func TestListUsedModelsNormalizesDirtyModelValuesInMemory(t *testing.T) {
	db := openTestDatabase(t)
	if _, _, err := repository.InsertUsageEvents(db, []entities.UsageEvent{
		{EventKey: "model-alpha", Model: "alpha", Timestamp: time.Unix(1, 0)},
		{EventKey: "model-beta-spaced", Model: " beta ", Timestamp: time.Unix(2, 0)},
		{EventKey: "model-beta", Model: "beta", Timestamp: time.Unix(3, 0)},
		{EventKey: "model-empty", Model: "", Timestamp: time.Unix(4, 0)},
		{EventKey: "model-blank", Model: " ", Timestamp: time.Unix(5, 0)},
	}); err != nil {
		t.Fatalf("insert usage events: %v", err)
	}
	if err := db.Exec("INSERT INTO usage_events (event_key, model) VALUES (?, NULL)", "model-null").Error; err != nil {
		t.Fatalf("insert null model usage event: %v", err)
	}

	models, err := repository.ListUsedModels(db)
	if err != nil {
		t.Fatalf("ListUsedModels returned error: %v", err)
	}

	expected := []string{"alpha", "beta"}
	if !slices.Equal(models, expected) {
		t.Fatalf("expected normalized models %#v, got %#v", expected, models)
	}
}

func TestListUsedModelsReturnsDistinctSortedModels(t *testing.T) {
	db := openTestDatabase(t)

	events := []entities.UsageEvent{
		{EventKey: "1", Model: "claude-sonnet", Timestamp: time.Unix(1, 0)},
		{EventKey: "2", Model: "claude-haiku", Timestamp: time.Unix(2, 0)},
		{EventKey: "3", Model: "claude-sonnet", Timestamp: time.Unix(3, 0)},
	}
	if _, _, err := repository.InsertUsageEvents(db, events); err != nil {
		t.Fatalf("insert usage events: %v", err)
	}

	modelsList, err := repository.ListUsedModels(db)
	if err != nil {
		t.Fatalf("list used models: %v", err)
	}
	if len(modelsList) != 2 || modelsList[0] != "claude-haiku" || modelsList[1] != "claude-sonnet" {
		t.Fatalf("unexpected models: %#v", modelsList)
	}
}

func TestListUsedModelsExcludesFailedOnlyModelsAndUsesModelIndex(t *testing.T) {
	db := openTestDatabase(t)

	events := []entities.UsageEvent{
		{EventKey: "failed-1", Model: "nonexistent-model", Failed: true, Timestamp: time.Unix(1, 0)},
		{EventKey: "failed-2", Model: "nonexistent-model", Failed: true, Timestamp: time.Unix(2, 0)},
		{EventKey: "failed-spaced", Model: " spaced-nonexistent ", Failed: true, Timestamp: time.Unix(3, 0)},
		{EventKey: "mixed-fail", Model: "mixed-model", Failed: true, Timestamp: time.Unix(4, 0)},
		{EventKey: "mixed-ok", Model: "mixed-model", Failed: false, Timestamp: time.Unix(5, 0)},
		{EventKey: "spaced-mixed-fail", Model: "spaced-mixed", Failed: true, Timestamp: time.Unix(6, 0)},
		{EventKey: "spaced-mixed-ok", Model: " spaced-mixed ", Failed: false, Timestamp: time.Unix(7, 0)},
		{EventKey: "ok-only", Model: "succeeded-model", Failed: false, Timestamp: time.Unix(8, 0)},
	}
	if _, _, err := repository.InsertUsageEvents(db, events); err != nil {
		t.Fatalf("insert usage events: %v", err)
	}

	capture := &sqlCaptureLogger{Interface: db.Logger}
	got, err := repository.ListUsedModels(db.Session(&gorm.Session{Logger: capture}))
	if err != nil {
		t.Fatalf("ListUsedModels returned error: %v", err)
	}
	want := []string{"mixed-model", "spaced-mixed", "succeeded-model"}
	if !slices.Equal(got, want) {
		t.Fatalf("expected models %#v, got %#v", want, got)
	}

	if len(capture.queries) == 0 {
		t.Fatal("expected ListUsedModels SQL to be captured")
	}
	capturedSQL := capture.queries[len(capture.queries)-1]
	type queryPlanRow struct {
		Detail string `gorm:"column:detail"`
	}
	var planRows []queryPlanRow
	if err := db.Raw("EXPLAIN QUERY PLAN " + capturedSQL).Scan(&planRows).Error; err != nil {
		t.Fatalf("explain ListUsedModels query plan (%s): %v", capturedSQL, err)
	}
	var planDetails []string
	for _, row := range planRows {
		planDetails = append(planDetails, row.Detail)
	}
	joinedPlan := strings.Join(planDetails, "\n")
	if !strings.Contains(joinedPlan, "USING COVERING INDEX idx_usage_events_model") {
		t.Fatalf("expected candidate scan to use covering index idx_usage_events_model, got plan:\n%s", joinedPlan)
	}
	if !strings.Contains(joinedPlan, "SEARCH") || !strings.Contains(joinedPlan, "idx_usage_events_model (model=?)") {
		t.Fatalf("expected succeeded check to probe idx_usage_events_model by model, got plan:\n%s", joinedPlan)
	}

	for _, chained := range []*gorm.DB{
		db.Clauses(dbresolver.Read),
		db.Clauses(dbresolver.Write),
	} {
		chainedGot, err := repository.ListUsedModels(chained)
		if err != nil {
			t.Fatalf("ListUsedModels on chained handle returned error: %v", err)
		}
		if !slices.Equal(chainedGot, want) {
			t.Fatalf("expected chained handle models %#v, got %#v", want, chainedGot)
		}
	}

	if err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&entities.UsageEvent{EventKey: "tx-ok", Model: "tx-model", Failed: false, Timestamp: time.Unix(9, 0)}).Error; err != nil {
			return err
		}
		txGot, err := repository.ListUsedModels(tx)
		if err != nil {
			return err
		}
		wantWithTx := []string{"mixed-model", "spaced-mixed", "succeeded-model", "tx-model"}
		if !slices.Equal(txGot, wantWithTx) {
			t.Fatalf("expected transaction models %#v, got %#v", wantWithTx, txGot)
		}
		return gorm.ErrInvalidTransaction
	}); err != gorm.ErrInvalidTransaction {
		t.Fatalf("expected rollback sentinel error, got %v", err)
	}
}

func TestUpsertModelPriceSettingCreatesAndUpdatesRow(t *testing.T) {
	db := openTestDatabase(t)

	created, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model:                "claude-sonnet",
		PricingStyle:         "claude",
		PromptPricePer1M:     3,
		CompletionPricePer1M: 15,
		CacheReadPricePer1M:  0.3,
		CacheWritePricePer1M: 3.75,
	})
	if err != nil {
		t.Fatalf("create pricing setting: %v", err)
	}
	if created.Model != "claude-sonnet" || created.PricingStyle != "claude" || created.PromptPricePer1M != 3 || created.CacheWritePricePer1M != 3.75 {
		t.Fatalf("unexpected created setting: %#v", created)
	}

	updated, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model:                "claude-sonnet",
		PricingStyle:         "",
		PromptPricePer1M:     4,
		CompletionPricePer1M: 16,
		CacheReadPricePer1M:  0.4,
	})
	if err != nil {
		t.Fatalf("update pricing setting: %v", err)
	}
	if updated.ID != created.ID || updated.PricingStyle != "openai" || updated.PromptPricePer1M != 4 || updated.CacheReadPricePer1M != 0.4 || updated.CacheWritePricePer1M != 0 {
		t.Fatalf("unexpected updated setting: %#v", updated)
	}

	settings, err := repository.ListModelPriceSettings(db)
	if err != nil {
		t.Fatalf("list pricing settings: %v", err)
	}
	if len(settings) != 1 || settings[0].CompletionPricePer1M != 16 || settings[0].PricingStyle != "openai" {
		t.Fatalf("unexpected settings: %#v", settings)
	}
}

func TestUpsertModelPriceSettingRejectsUnknownPricingStyle(t *testing.T) {
	db := openTestDatabase(t)

	_, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model:        "claude-sonnet",
		PricingStyle: "legacy",
	})
	if err == nil || !strings.Contains(err.Error(), "pricing_style") {
		t.Fatalf("expected pricing_style validation error, got %v", err)
	}
}

func TestDeleteModelPriceSettingRequiredDeletesOnlyTheTargetModel(t *testing.T) {
	db := openTestDatabase(t)

	if _, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model:                "claude-sonnet",
		PromptPricePer1M:     3,
		CompletionPricePer1M: 15,
		CacheReadPricePer1M:  0.3,
	}); err != nil {
		t.Fatalf("seed target pricing setting: %v", err)
	}
	if _, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model:                "openai/gpt-4.1",
		PromptPricePer1M:     2,
		CompletionPricePer1M: 8,
		CacheReadPricePer1M:  0.2,
	}); err != nil {
		t.Fatalf("seed preserved pricing setting: %v", err)
	}

	if err := repository.DeleteModelPriceSettingRequired(db, " claude-sonnet "); err != nil {
		t.Fatalf("DeleteModelPriceSettingRequired returned error: %v", err)
	}
	settings, err := repository.ListModelPriceSettings(db)
	if err != nil {
		t.Fatalf("ListModelPriceSettings returned error: %v", err)
	}
	if len(settings) != 1 || settings[0].Model != "openai/gpt-4.1" {
		t.Fatalf("expected only openai/gpt-4.1 pricing to remain, got %#v", settings)
	}
	if err := repository.DeleteModelPriceSettingRequired(db, "openai/gpt-4.1"); err != nil {
		t.Fatalf("DeleteModelPriceSettingRequired returned error for slash model: %v", err)
	}
	settings, err = repository.ListModelPriceSettings(db)
	if err != nil {
		t.Fatalf("ListModelPriceSettings returned error after slash delete: %v", err)
	}
	if len(settings) != 0 {
		t.Fatalf("expected slash model pricing to be deleted, got %#v", settings)
	}

	if err := repository.DeleteModelPriceSettingRequired(db, " "); err == nil || !strings.Contains(err.Error(), "model is required") {
		t.Fatalf("expected empty model validation error, got %v", err)
	}
}

func TestUpsertModelPriceSettingTieredCacheWriteStorage(t *testing.T) {
	db := openTestDatabase(t)
	shortTier := entities.CacheWriteTierShort
	longTier := entities.CacheWriteTierLong
	longPrice := 12.5

	// 新建未显式设置 default_tier：Claude 兜底 short，OpenAI 保持 nil。
	claudeDefault, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "claude-default", PricingStyle: entities.ModelPricingStyleClaude, CacheWritePricePer1M: 3.75,
	})
	if err != nil {
		t.Fatalf("create default claude: %v", err)
	}
	if claudeDefault.CacheWriteDefaultTier == nil || *claudeDefault.CacheWriteDefaultTier != shortTier || claudeDefault.CacheWriteLongPricePer1M != nil {
		t.Fatalf("unexpected default claude tier: %+v", claudeDefault)
	}
	openaiDefault, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "openai-default", PricingStyle: entities.ModelPricingStyleOpenAI, CacheWritePricePer1M: 2.5,
	})
	if err != nil {
		t.Fatalf("create default openai: %v", err)
	}
	if openaiDefault.CacheWriteDefaultTier != nil || openaiDefault.CacheWriteLongPricePer1M != nil {
		t.Fatalf("unexpected default openai tier: %+v", openaiDefault)
	}

	// SetCacheWriteDefaultTier=true 时，Claude 允许显式存为 nil（关闭分层），OpenAI 允许存 short/long。
	claudeDisabled, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "claude-default", PricingStyle: entities.ModelPricingStyleClaude, CacheWritePricePer1M: 3.75,
		SetCacheWriteDefaultTier: true, CacheWriteDefaultTier: nil,
	})
	if err != nil {
		t.Fatalf("disable claude tiered cache: %v", err)
	}
	if claudeDisabled.CacheWriteDefaultTier != nil {
		t.Fatalf("expected claude default tier cleared to nil, got %+v", claudeDisabled.CacheWriteDefaultTier)
	}

	openaiTiered, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "openai-default", PricingStyle: entities.ModelPricingStyleOpenAI, CacheWritePricePer1M: 2.5,
		SetCacheWriteLongPrice: true, CacheWriteLongPricePer1M: &longPrice,
		SetCacheWriteDefaultTier: true, CacheWriteDefaultTier: &longTier,
	})
	if err != nil {
		t.Fatalf("enable openai tiered cache: %v", err)
	}
	if openaiTiered.CacheWriteDefaultTier == nil || *openaiTiered.CacheWriteDefaultTier != longTier || openaiTiered.CacheWriteLongPricePer1M == nil || *openaiTiered.CacheWriteLongPricePer1M != longPrice {
		t.Fatalf("unexpected openai tiered cache: %+v", openaiTiered)
	}

	// 更新存量模型且未设置 SetCacheWriteDefaultTier / SetCacheWriteLongPrice 时保留原值。
	preserved, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "openai-default", PricingStyle: entities.ModelPricingStyleOpenAI, CacheWritePricePer1M: 3,
	})
	if err != nil {
		t.Fatalf("preserve existing tiered cache fields: %v", err)
	}
	if preserved.CacheWriteDefaultTier == nil || *preserved.CacheWriteDefaultTier != longTier || preserved.CacheWriteLongPricePer1M == nil || *preserved.CacheWriteLongPricePer1M != longPrice {
		t.Fatalf("existing tiered cache fields were overwritten: %+v", preserved)
	}

	// 显式清空长档价并关闭 OpenAI 分层。
	cleared, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "openai-default", PricingStyle: entities.ModelPricingStyleOpenAI, CacheWritePricePer1M: 3,
		SetCacheWriteLongPrice: true, CacheWriteLongPricePer1M: nil,
		SetCacheWriteDefaultTier: true, CacheWriteDefaultTier: nil,
	})
	if err != nil {
		t.Fatalf("clear openai tiered cache: %v", err)
	}
	if cleared.CacheWriteDefaultTier != nil || cleared.CacheWriteLongPricePer1M != nil {
		t.Fatalf("expected cleared tiered cache fields, got %+v", cleared)
	}

	// 非法档位值被拒绝。
	invalidTier := "1h"
	if _, err := repository.UpsertModelPriceSetting(db, dto.ModelPriceSettingInput{
		Model: "openai-default", PricingStyle: entities.ModelPricingStyleOpenAI,
		SetCacheWriteDefaultTier: true, CacheWriteDefaultTier: &invalidTier,
	}); err == nil || !strings.Contains(err.Error(), "cache_write_default_tier") {
		t.Fatalf("expected invalid tier error, got %v", err)
	}
}
