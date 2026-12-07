package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	repodto "cpa-usage-keeper/internal/repository/dto"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

var ErrInvalidPricingSyncSource = errors.New("invalid pricing sync source")

func validPricingSyncSource(source string) bool {
	return source == "models-dev" || source == "litellm"
}

// FetchPricingSync 拉取选定来源并沿用现有模型匹配优先级，只返回审核所需的基础价。
func (s *pricingService) FetchPricingSync(ctx context.Context, source string) (servicedto.PricingSyncFetchResponse, error) {
	if !validPricingSyncSource(source) {
		return servicedto.PricingSyncFetchResponse{}, ErrInvalidPricingSyncSource
	}
	models, catalog, err := s.loadPricingSyncCatalog(ctx, source)
	if err != nil {
		return servicedto.PricingSyncFetchResponse{}, err
	}
	matches, unmatched := collectPricingSyncMatches(models, catalog)
	response := servicedto.PricingSyncFetchResponse{
		Source: source, Matches: make([]servicedto.PricingSyncFetchMatch, 0, len(matches)), UnmatchedModels: unmatched,
	}
	snapshot := s.catalog.Snapshot()
	for _, match := range matches {
		// 旧客户端不会回传来源状态，预览先回填存量模型已有 cache_write，避免把缺报价显示为免费。
		if current, ok := snapshot.PricingModelConfig(match.Model); ok && match.CacheWriteUnquoted {
			match.BasePrices.CacheWrite = current.BasePrices.CacheWrite
		}
		response.Matches = append(response.Matches, servicedto.PricingSyncFetchMatch{
			Model: match.Model, MatchedModel: match.MatchedModel, Provider: match.SourceProviderName,
			PricingStyle: match.PricingStyle, BasePrices: match.BasePrices, CacheWriteUnquoted: match.CacheWriteUnquoted,
		})
	}
	return response, nil
}

// ApplyPricingSync 只把审核后的四项基础价写入当时数据库配置；新模型才初始化风格、倍率和空规则。
// 所有项、候选编译与单次修订在同一事务内完成，提交后只发布一次快照，不改历史费用。
func (s *pricingService) ApplyPricingSync(ctx context.Context, request servicedto.PricingSyncApplyRequest) (servicedto.PricingSyncApplyResponse, error) {
	if !validPricingSyncSource(request.Source) {
		return servicedto.PricingSyncApplyResponse{}, ErrInvalidPricingSyncSource
	}
	if len(request.Items) == 0 {
		return servicedto.PricingSyncApplyResponse{}, fmt.Errorf("%w: %w", ErrInvalidPricingInput,
			&pricing.ValidationError{Path: "items", Code: "invalid", Reason: "items must not be empty"})
	}
	names := make([]string, len(request.Items))
	seen := make(map[string]struct{}, len(request.Items))
	for index, item := range request.Items {
		name := strings.TrimSpace(item.Model)
		if name == "" {
			return servicedto.PricingSyncApplyResponse{}, pricingSyncItemInputError(index,
				&pricing.ValidationError{Path: "model", Code: "required", Reason: "model is required"})
		}
		if _, exists := seen[name]; exists {
			return servicedto.PricingSyncApplyResponse{}, pricingSyncItemInputError(index,
				&pricing.ValidationError{Path: "model", Code: "invalid", Reason: "duplicate model"})
		}
		seen[name] = struct{}{}
		names[index] = name
	}
	candidate, revision, err := s.mutatePricingRevision(ctx, func(tx *gorm.DB) error {
		// 事务内读取当前真实配置；拉取后的普通保存即使先提交，也不会被旧审核草稿覆盖。
		current, err := repository.LoadPricingSnapshot(ctx, tx)
		if err != nil {
			return err
		}
		for index, item := range request.Items {
			name := names[index]
			config, exists := current.PricingModelConfig(name)
			if !exists {
				config = pricing.ModelPricingConfig{Model: name, ModelMultiplier: 1,
					ConditionalMultipliers: []pricing.RuleConfig{}, Branches: []pricing.PriceBranch{}}
			}
			// 来源风格仍需校验；已有模型的实际计价风格不由同步覆盖。
			if item.PricingStyle != entities.ModelPricingStyleClaude && item.PricingStyle != entities.ModelPricingStyleOpenAI {
				return pricingSyncItemInputError(index, &pricing.ValidationError{Path: "pricing_style", Code: "invalid", Reason: "pricing_style must be openai or claude"})
			}
			if !exists {
				config.PricingStyle = item.PricingStyle
			}
			if !validMetadataPrice(item.BasePrices.CacheWrite) {
				return pricingSyncItemInputError(index, &pricing.ValidationError{Path: "base_prices.cache_write", Code: "invalid", Reason: "cache write price must be a finite non-negative number"})
			}
			if item.BasePrices.CacheWriteLong != nil && !validMetadataPrice(*item.BasePrices.CacheWriteLong) {
				return pricingSyncItemInputError(index, &pricing.ValidationError{Path: "base_prices.cache_write_long", Code: "invalid", Reason: "cache write long price must be a finite non-negative number"})
			}
			previousWrite, previousLong := config.BasePrices.CacheWrite, config.BasePrices.CacheWriteLong
			config.BasePrices = item.BasePrices
			// 来源缺通用 cache_write 且审核中未编辑时，在事务内保留存量模型最新写入价，而不是把缺失转成免费。
			if exists && item.CacheWriteUnquoted {
				config.BasePrices.CacheWrite = previousWrite
			}
			// 提交项带非空长档报价时更新长档价，并在未开启分层时自动开启为 short（已有 long 则保留）。
			// 来源无长档报价时，存量模型保留原长档价与原默认档位；新建模型按风格默认（Claude short，OpenAI nil）。
			if item.BasePrices.CacheWriteLong != nil {
				if config.CacheWriteDefaultTier == nil {
					shortTier := entities.CacheWriteTierShort
					config.CacheWriteDefaultTier = &shortTier
				}
			} else {
				config.BasePrices.CacheWriteLong = previousLong
				if !exists && config.PricingStyle == entities.ModelPricingStyleClaude {
					shortTier := entities.CacheWriteTierShort
					config.CacheWriteDefaultTier = &shortTier
				}
			}
			if _, err := pricing.CompilePricingSnapshot([]pricing.ModelPricingConfig{config}, time.Local); err != nil {
				return pricingSyncItemInputError(index, err)
			}
			if !exists {
				one, emptyBranches := 1.0, "[]"
				_, err := repository.UpsertModelPriceSetting(tx, repodto.ModelPriceSettingInput{
					Model: name, PricingStyle: item.PricingStyle,
					PromptPricePer1M: item.BasePrices.Input, CompletionPricePer1M: item.BasePrices.Output,
					CacheReadPricePer1M: item.BasePrices.CacheRead, CacheWritePricePer1M: item.BasePrices.CacheWrite,
					CacheWriteLongPricePer1M: config.BasePrices.CacheWriteLong, SetCacheWriteLongPrice: true,
					CacheWriteDefaultTier: config.CacheWriteDefaultTier, SetCacheWriteDefaultTier: true,
					PriceMultiplier: &one, BranchesJSON: &emptyBranches,
				})
				if err != nil {
					return err
				}
				continue
			}
			updates := map[string]any{
				"prompt_price_per1_m": item.BasePrices.Input, "completion_price_per1_m": item.BasePrices.Output,
				"cache_read_price_per1_m": item.BasePrices.CacheRead, "cache_creation_price_per1_m": config.BasePrices.CacheWrite,
			}
			if item.BasePrices.CacheWriteLong != nil {
				updates["cache_creation_long_price_per1_m"] = *item.BasePrices.CacheWriteLong
				if config.CacheWriteDefaultTier != nil {
					updates["cache_write_default_tier"] = *config.CacheWriteDefaultTier
				}
			}
			if err := tx.Clauses(dbresolver.Write).Model(&entities.ModelPriceSetting{}).Where("model = ?", name).Updates(updates).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, repository.ErrInvalidPricingSnapshot) {
			return servicedto.PricingSyncApplyResponse{}, fmt.Errorf("%w: %w", ErrInvalidPricingInput, err)
		}
		return servicedto.PricingSyncApplyResponse{}, err
	}
	response := servicedto.PricingSyncApplyResponse{Models: make([]pricing.ModelPricingConfig, 0, len(names)), ConfigRevision: revision}
	for _, name := range names {
		config, ok := candidate.PricingModelConfig(name)
		if !ok {
			return servicedto.PricingSyncApplyResponse{}, fmt.Errorf("applied model missing from committed snapshot")
		}
		response.Models = append(response.Models, config)
	}
	return response, nil
}

func pricingSyncItemInputError(index int, err error) error {
	var field *pricing.ValidationError
	if errors.As(err, &field) {
		return fmt.Errorf("%w: %w", ErrInvalidPricingInput, &pricing.ValidationError{
			Path: fmt.Sprintf("items[%d].%s", index, field.Path), Code: field.Code, Reason: field.Reason,
		})
	}
	return fmt.Errorf("%w: item %d: %w", ErrInvalidPricingInput, index, err)
}
