package repository

import (
	"database/sql"
	"fmt"
	"math"
	"sort"
	"strings"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

var modelPriceSettingColumns = []string{
	"id",
	"model",
	"pricing_style",
	"prompt_price_per1_m",
	"completion_price_per1_m",
	"cache_read_price_per1_m",
	"cache_creation_price_per1_m",
	"cache_creation_long_price_per1_m",
	"cache_write_default_tier",
	"price_multiplier",
	"branches_json",
	"created_at",
	"updated_at",
}

// ListUsedModels 返回至少存在一条成功请求事件的本地模型列表。
// 先通过 model 覆盖索引收集去重候选，再用 EXISTS 短路校验成功记录，避免全表按 failed 回表扫描。
func ListUsedModels(db *gorm.DB) ([]string, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}

	// 调用方可能传入已链式初始化的句柄（clone == 0），子查询与外层查询必须各自克隆独立 Statement。
	subqueryDB := db.Session(&gorm.Session{NewDB: true})
	distinctModels := subqueryDB.Model(&entities.UsageEvent{}).Distinct("model")
	succeededExists := subqueryDB.Model(&entities.UsageEvent{}).
		Select("1").
		Where("usage_events.model = candidates.model AND usage_events.failed = ?", false)

	var modelsList []sql.NullString
	if err := db.Session(&gorm.Session{}).
		Table("(?) AS candidates", distinctModels).
		Where("EXISTS (?)", succeededExists).
		Pluck("candidates.model", &modelsList).Error; err != nil {
		return nil, fmt.Errorf("list used models: %w", err)
	}

	cleaned := make([]string, 0, len(modelsList))
	seen := make(map[string]struct{}, len(modelsList))
	for _, model := range modelsList {
		if !model.Valid {
			continue
		}
		trimmed := strings.TrimSpace(model.String)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		cleaned = append(cleaned, trimmed)
	}
	sort.Strings(cleaned)
	return cleaned, nil
}

func ListModelPriceSettings(db *gorm.DB) ([]entities.ModelPriceSetting, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}

	var settings []entities.ModelPriceSetting
	if err := db.Select(modelPriceSettingColumns).Order("model asc").Find(&settings).Error; err != nil {
		return nil, fmt.Errorf("list pricing settings: %w", err)
	}
	return settings, nil
}

func UpsertModelPriceSetting(db *gorm.DB, input dto.ModelPriceSettingInput) (*entities.ModelPriceSetting, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}

	modelName := strings.TrimSpace(input.Model)
	if modelName == "" {
		return nil, fmt.Errorf("model is required")
	}
	pricingStyle, err := normalizeModelPricingStyle(input.PricingStyle)
	if err != nil {
		return nil, err
	}

	isNew := false
	setting := &entities.ModelPriceSetting{}
	// upsert 的存在性查询属于写命令，使用官方 Write clause 避免被自动分流到 reader。
	if err := db.Clauses(dbresolver.Write).Select(modelPriceSettingColumns).Where("model = ?", modelName).First(setting).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			isNew = true
			setting = &entities.ModelPriceSetting{Model: modelName}
		} else {
			return nil, fmt.Errorf("load pricing setting: %w", err)
		}
	}

	setting.Model = modelName
	setting.PricingStyle = pricingStyle
	setting.PromptPricePer1M = input.PromptPricePer1M
	setting.CompletionPricePer1M = input.CompletionPricePer1M
	setting.CacheReadPricePer1M = input.CacheReadPricePer1M
	setting.CacheWritePricePer1M = input.CacheWritePricePer1M
	if input.SetCacheWriteLongPrice || input.CacheWriteLongPricePer1M != nil {
		setting.CacheWriteLongPricePer1M = input.CacheWriteLongPricePer1M
	}
	// 显式设置默认档时，无论 Claude 还是 OpenAI 均允许保存 nil（关闭分层）、short 或 long；
	// 仅新建且未显式指定时按风格兜底（Claude 为 short，OpenAI 保持 nil）。
	if input.SetCacheWriteDefaultTier || input.CacheWriteDefaultTier != nil {
		if input.CacheWriteDefaultTier == nil {
			setting.CacheWriteDefaultTier = nil
		} else {
			tier := strings.TrimSpace(*input.CacheWriteDefaultTier)
			if tier != entities.CacheWriteTierShort && tier != entities.CacheWriteTierLong {
				return nil, fmt.Errorf("cache_write_default_tier must be short or long")
			}
			setting.CacheWriteDefaultTier = &tier
		}
	} else if isNew && pricingStyle == entities.ModelPricingStyleClaude {
		tier := entities.CacheWriteTierShort
		setting.CacheWriteDefaultTier = &tier
	}
	multiplier, err := modelPriceMultiplierInputValue(input.PriceMultiplier)
	if err != nil {
		return nil, err
	}
	setting.PriceMultiplier = &multiplier
	if input.BranchesJSON != nil {
		setting.BranchesJSON = *input.BranchesJSON
	}

	if err := db.Save(setting).Error; err != nil {
		return nil, fmt.Errorf("save pricing setting: %w", err)
	}

	return setting, nil
}

func modelPriceMultiplierInputValue(input *float64) (float64, error) {
	if input == nil {
		return 1, nil
	}
	multiplier := *input
	if multiplier < 0 || math.IsNaN(multiplier) || math.IsInf(multiplier, 0) {
		return 0, fmt.Errorf("price_multiplier must be non-negative")
	}
	return multiplier, nil
}

func normalizeModelPricingStyle(style string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(style)) {
	case "":
		return entities.ModelPricingStyleOpenAI, nil
	case entities.ModelPricingStyleOpenAI:
		return entities.ModelPricingStyleOpenAI, nil
	case entities.ModelPricingStyleClaude:
		return entities.ModelPricingStyleClaude, nil
	default:
		return "", fmt.Errorf("pricing_style must be openai or claude")
	}
}

// DeleteModelPriceSettingRequired 删除完整配置及级联规则，返回不存在以供新合同映射 404。
func DeleteModelPriceSettingRequired(db *gorm.DB, model string) error {
	deleted, err := deleteModelPriceSetting(db, model)
	if err != nil {
		return err
	}
	if !deleted {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func deleteModelPriceSetting(db *gorm.DB, model string) (bool, error) {
	if db == nil {
		return false, fmt.Errorf("database is nil")
	}
	modelName := strings.TrimSpace(model)
	if modelName == "" {
		return false, fmt.Errorf("model is required")
	}
	result := db.Where("model = ?", modelName).Delete(&entities.ModelPriceSetting{})
	if result.Error != nil {
		return false, fmt.Errorf("delete pricing setting: %w", result.Error)
	}
	return result.RowsAffected > 0, nil
}
