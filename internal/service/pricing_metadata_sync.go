package service

import (
	"context"
	"math"
	"sort"
	"strings"
	"unicode"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/pricingmetadata"
)

// loadPricingSyncCatalog 获取当前模型标识和所选来源目录，供审核基础价格使用。
func (s *pricingService) loadPricingSyncCatalog(ctx context.Context, sourceID string) ([]string, pricingmetadata.Catalog, error) {
	if _, err := pricingmetadata.SourceByID(sourceID); err != nil {
		return nil, pricingmetadata.Catalog{}, err
	}
	models, err := s.effectiveModels(ctx)
	if err != nil {
		return nil, pricingmetadata.Catalog{}, err
	}
	catalog, err := s.metadataClient.Fetch(ctx, sourceID)
	if err != nil {
		return nil, pricingmetadata.Catalog{}, err
	}
	return models, catalog, nil
}

func validMetadataPrice(value float64) bool {
	return value >= 0 && !math.IsNaN(value) && !math.IsInf(value, 0)
}

type pricingCatalogIndex struct {
	exact      map[string][]pricingmetadata.Entry
	normalized map[string][]pricingmetadata.Entry
}

type pricingSyncCandidate struct {
	entry          pricingmetadata.Entry
	score          int
	idMatchLength  int
	effortFallback bool
}

// pricingSyncMatchedPrice 是来源匹配后的内部事实，新拉取接口只公开审核基础价所需字段。
type pricingSyncMatchedPrice struct {
	Model, MatchedModel, SourceProviderName, PricingStyle string
	BasePrices                                            pricing.BasePrices
	CacheWriteUnquoted                                    bool
}

// collectPricingSyncMatches 保持已确认的匹配优先级和去重结果，供新同步拉取使用。
func collectPricingSyncMatches(models []string, catalog pricingmetadata.Catalog) ([]pricingSyncMatchedPrice, []string) {
	entries := catalog.Entries
	index := buildPricingCatalogIndex(entries)
	matches := make([]pricingSyncMatchedPrice, 0, len(models))
	unmatched := make([]string, 0)
	seenModels := make(map[string]struct{}, len(models))

	for _, rawModel := range models {
		model := strings.TrimSpace(rawModel)
		if model == "" {
			continue
		}
		if _, ok := seenModels[model]; ok {
			continue
		}
		seenModels[model] = struct{}{}

		candidates := matchPricingCatalogCandidates(model, index)
		if len(candidates) == 0 {
			unmatched = append(unmatched, model)
			continue
		}

		match, ok := buildPricingSyncMatchFromCandidates(model, candidates)
		if !ok {
			unmatched = append(unmatched, model)
			continue
		}
		matches = append(matches, match)
	}

	sort.Slice(matches, func(left, right int) bool {
		return matches[left].Model < matches[right].Model
	})
	sort.Strings(unmatched)

	return matches, unmatched
}

func buildPricingSyncMatchFromCandidates(model string, candidates []pricingSyncCandidate) (pricingSyncMatchedPrice, bool) {
	for _, candidate := range candidates {
		match, ok := buildPricingSyncMatch(
			model,
			candidate.entry.Model,
			candidate.entry.ProviderID,
			candidate.entry.ProviderName,
		)
		if ok {
			return match, true
		}
	}
	return pricingSyncMatchedPrice{}, false
}

func buildPricingCatalogIndex(entries []pricingmetadata.Entry) pricingCatalogIndex {
	index := pricingCatalogIndex{
		exact:      make(map[string][]pricingmetadata.Entry, len(entries)*3),
		normalized: make(map[string][]pricingmetadata.Entry, len(entries)*3),
	}
	for _, entry := range entries {
		if !isTrustedPricingProvider(entry.ProviderID) {
			continue
		}
		model := entry.Model
		if strings.TrimSpace(model.ID) == "" && strings.TrimSpace(model.Name) == "" {
			continue
		}
		registerPricingCatalogIndexValues(index.exact, entry,
			model.ID, model.Name, stripPricingModelPrefix(model.ID), stripPricingModelPrefix(model.Name))
		registerPricingCatalogIndexValues(index.normalized, entry,
			normalizePricingModelKey(model.ID), normalizePricingModelKey(model.Name),
			normalizePricingModelKey(stripPricingModelPrefix(model.ID)), normalizePricingModelKey(stripPricingModelPrefix(model.Name)))
	}
	return index
}

func registerPricingCatalogIndexValues(target map[string][]pricingmetadata.Entry, entry pricingmetadata.Entry, values ...string) {
	// 同一模型的 ID、名称与去前缀形式常常相同，只注册一次，避免重复候选。
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		key := strings.ToLower(strings.TrimSpace(value))
		if key == "" {
			continue
		}
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		target[key] = append(target[key], entry)
	}
}

func matchPricingCatalogCandidates(model string, index pricingCatalogIndex) []pricingSyncCandidate {
	model = strings.TrimSpace(model)
	if model == "" {
		return nil
	}

	var candidates []pricingSyncCandidate
	add := func(entries []pricingmetadata.Entry, score int, matchModel string, effortFallback bool) {
		for _, entry := range entries {
			candidates = append(candidates, pricingSyncCandidate{
				entry:          entry,
				score:          score,
				idMatchLength:  pricingModelIDMatchLength(matchModel, entry.Model.ID),
				effortFallback: effortFallback,
			})
		}
	}

	suffix := stripPricingModelPrefix(model)
	if suffix != model {
		// CPA 前缀可由用户自由配置，价格匹配先使用去前缀后的真实模型 ID；
		// 完整 ID 仅作为低优先级兜底，不能用于推断 Models.dev 供应商。
		add(index.exact[strings.ToLower(suffix)], 100, model, false)
		add(index.normalized[normalizePricingModelKey(suffix)], 96, model, false)
		add(index.exact[strings.ToLower(model)], 92, model, false)
		add(index.normalized[normalizePricingModelKey(model)], 90, model, false)
	} else {
		add(index.exact[strings.ToLower(model)], 100, model, false)
		add(index.normalized[normalizePricingModelKey(model)], 92, model, false)
	}
	// 只在查询侧去除强度后缀；保留完整底座 ID，地区命名空间仍参与比较。
	if baseSuffix, ok := stripGeminiReasoningEffortSuffix(suffix); ok {
		baseModel := model[:len(model)-(len(suffix)-len(baseSuffix))]
		if suffix != model {
			add(index.exact[strings.ToLower(baseSuffix)], 88, baseModel, true)
			add(index.normalized[normalizePricingModelKey(baseSuffix)], 86, baseModel, true)
			add(index.exact[strings.ToLower(baseModel)], 84, baseModel, true)
			add(index.normalized[normalizePricingModelKey(baseModel)], 82, baseModel, true)
		} else {
			add(index.exact[strings.ToLower(baseModel)], 86, baseModel, true)
			add(index.normalized[normalizePricingModelKey(baseModel)], 82, baseModel, true)
		}
	}

	return sortedUniquePricingCandidates(model, candidates)
}

func pricingModelIDMatchLength(model, id string) int {
	model = strings.ToLower(strings.TrimSpace(model))
	id = strings.ToLower(strings.TrimSpace(id))
	if id == "" {
		return 0
	}
	// CPA 前缀之外仍保留目录完整 ID；明确地区 ID 比裸模型别名更具体。
	if model == id || strings.HasSuffix(model, "/"+id) || strings.HasSuffix(model, ":"+id) ||
		normalizePricingModelKey(stripPricingModelPrefix(model)) == normalizePricingModelKey(id) {
		return len(id)
	}
	return 0
}

func sortedUniquePricingCandidates(model string, candidates []pricingSyncCandidate) []pricingSyncCandidate {
	unique := make([]pricingSyncCandidate, 0, len(candidates))
	bestByKey := make(map[string]pricingSyncCandidate, len(candidates))
	for _, candidate := range candidates {
		key := strings.TrimSpace(candidate.entry.ProviderID) + "\x00" + strings.TrimSpace(candidate.entry.Model.ID)
		if key == "\x00" {
			continue
		}
		if existing, ok := bestByKey[key]; !ok || pricingCandidateLess(model, candidate, existing) {
			bestByKey[key] = candidate
		}
	}
	for _, candidate := range bestByKey {
		unique = append(unique, candidate)
	}
	sort.Slice(unique, func(left, right int) bool {
		return pricingCandidateLess(model, unique[left], unique[right])
	})
	return unique
}

func pricingCandidateLess(model string, left, right pricingSyncCandidate) bool {
	leftRank := pricingProviderRankForModel(model, left.entry.ProviderID)
	rightRank := pricingProviderRankForModel(model, right.entry.ProviderID)
	// 首选池内，官方单独标价的强度变体优先于另一官方来源的底座价。
	if leftRank < 100 && rightRank < 100 && left.effortFallback != right.effortFallback {
		return !left.effortFallback
	}
	// 先选本家族首选供应商；其余原厂和官方云即使仅命中归一化名称，也优先于聚合报价。
	if leftRank != rightRank && (leftRank < 100 || rightRank < 100) {
		return leftRank < rightRank
	}
	leftAggregator := isAggregatorPricingProvider(left.entry.ProviderID)
	rightAggregator := isAggregatorPricingProvider(right.entry.ProviderID)
	if leftAggregator != rightAggregator {
		return !leftAggregator
	}
	if left.score != right.score {
		return left.score > right.score
	}
	if leftRank != rightRank {
		return leftRank < rightRank
	}
	// 同等级候选先选完整 ID；只有别名可用时，较少命名空间的通用条目优先于地区变体。
	if left.idMatchLength != right.idMatchLength {
		return left.idMatchLength > right.idMatchLength
	}
	leftNamespaces := strings.Count(left.entry.Model.ID, "/")
	rightNamespaces := strings.Count(right.entry.Model.ID, "/")
	if leftNamespaces != rightNamespaces {
		return leftNamespaces < rightNamespaces
	}
	leftDeprecated := isDeprecatedPricingModel(left.entry.Model)
	rightDeprecated := isDeprecatedPricingModel(right.entry.Model)
	if leftDeprecated != rightDeprecated {
		return !leftDeprecated
	}
	if left.entry.Model.LastUpdated != right.entry.Model.LastUpdated {
		return left.entry.Model.LastUpdated > right.entry.Model.LastUpdated
	}
	if left.entry.ProviderID != right.entry.ProviderID {
		return left.entry.ProviderID < right.entry.ProviderID
	}
	return left.entry.Model.ID < right.entry.Model.ID
}

func isDeprecatedPricingModel(model pricingmetadata.Model) bool {
	return strings.EqualFold(strings.TrimSpace(model.Status), "deprecated")
}

// 只有通用顺位表明确列出的按量价格源才能进入候选索引。
func isTrustedPricingProvider(providerID string) bool {
	return pricingProviderRank(providerID) < 100
}

func isAggregatorPricingProvider(providerID string) bool {
	switch strings.ToLower(strings.TrimSpace(providerID)) {
	case "openrouter", "vercel":
		return true
	default:
		return false
	}
}

func pricingProviderRankForModel(model string, providerID string) int {
	family := pricingModelFamily(model)
	provider := strings.ToLower(strings.TrimSpace(providerID))
	if family != "" {
		for index, officialProvider := range officialPricingProvidersByFamily(family) {
			if provider == officialProvider {
				return index
			}
		}
	}
	return 100 + pricingProviderRank(provider)
}

func pricingModelFamily(model string) string {
	identity := strings.ToLower(stripPricingModelPrefix(model))
	normalized := normalizePricingModelKey(strings.TrimPrefix(identity, "ft:"))
	switch {
	case strings.HasPrefix(normalized, "gpt"), strings.HasPrefix(normalized, "chatgpt"),
		strings.HasPrefix(normalized, "o1"), strings.HasPrefix(normalized, "o3"), strings.HasPrefix(normalized, "o4"),
		strings.HasPrefix(normalized, "codex"), strings.HasPrefix(normalized, "computerusepreview"):
		return "openai"
	case strings.HasPrefix(normalized, "claude"):
		return "anthropic"
	case strings.HasPrefix(normalized, "deepseek"):
		return "deepseek"
	case strings.HasPrefix(normalized, "glm"):
		return "glm"
	case strings.HasPrefix(normalized, "qwen"), strings.HasPrefix(normalized, "qwq"):
		return "qwen"
	case strings.HasPrefix(normalized, "gemini"), strings.HasPrefix(normalized, "gemma"), strings.HasPrefix(normalized, "learnlm"):
		return "google"
	case strings.HasPrefix(normalized, "grok"):
		return "xai"
	case strings.HasPrefix(normalized, "minimax"):
		return "minimax"
	case strings.HasPrefix(normalized, "moonshot") || strings.HasPrefix(normalized, "kimi"):
		return "moonshot"
	case strings.HasPrefix(normalized, "doubao"):
		return "doubao"
	case strings.HasPrefix(normalized, "seed"), strings.HasPrefix(normalized, "dolaseed"):
		return "byteplus"
	// Mistral 的子系列不都以厂商品牌开头，open/labs 仍属于模型身份。
	case strings.HasPrefix(normalized, "mistral"), strings.HasPrefix(normalized, "devstral"),
		strings.HasPrefix(normalized, "codestral"), strings.HasPrefix(normalized, "magistral"),
		strings.HasPrefix(normalized, "ministral"), strings.HasPrefix(normalized, "mixtral"),
		strings.HasPrefix(normalized, "pixtral"), strings.HasPrefix(normalized, "voxtral"),
		strings.HasPrefix(normalized, "openmistral"), strings.HasPrefix(normalized, "openmixtral"),
		strings.HasPrefix(normalized, "opencodestral"), strings.HasPrefix(normalized, "labsdevstral"),
		strings.HasPrefix(normalized, "labsleanstral"):
		return "mistral"
	case strings.HasPrefix(normalized, "command"), strings.HasPrefix(normalized, "c4ai"):
		return "cohere"
	case strings.HasPrefix(normalized, "llama"), strings.HasPrefix(normalized, "metallama"), strings.HasPrefix(normalized, "muse"):
		return "meta"
	case strings.HasPrefix(normalized, "xiaomi"), strings.HasPrefix(normalized, "mimo"):
		return "xiaomi"
	default:
		return ""
	}
}

func officialPricingProvidersByFamily(family string) []string {
	switch family {
	case "openai":
		return []string{"openai", "azure", "azure-cognitive-services", "azure-ai"}
	case "anthropic":
		return []string{"anthropic", "google-vertex-anthropic", "amazon-bedrock", "amazon-bedrock-mantle"}
	case "deepseek":
		return []string{"deepseek", "volcengine", "alibaba-cn", "alibaba", "siliconflow-cn", "siliconflow"}
	case "glm":
		return []string{"zai", "zhipuai"}
	case "qwen":
		return []string{"alibaba-cn", "alibaba", "aliyun-bailian"}
	case "google":
		return []string{"google", "google-vertex"}
	case "xai":
		return []string{"xai", "azure-ai"}
	case "minimax":
		return []string{"minimax-cn", "minimax"}
	case "moonshot":
		return []string{"moonshotai-cn", "moonshotai"}
	case "doubao":
		return []string{"volcengine", "byteplus", "doubao"}
	case "byteplus":
		return []string{"byteplus", "volcengine", "doubao"}
	case "mistral":
		return []string{"mistral", "google-vertex-mistral", "azure-ai"}
	case "cohere":
		return []string{"cohere", "amazon-bedrock", "amazon-bedrock-mantle", "azure-ai"}
	case "meta":
		return []string{"meta", "llama", "amazon-bedrock", "amazon-bedrock-mantle", "azure-ai"}
	case "xiaomi":
		return []string{"xiaomi"}
	default:
		return nil
	}
}

func pricingProviderRank(providerID string) int {
	switch strings.ToLower(strings.TrimSpace(providerID)) {
	case "openai":
		return 0
	case "anthropic":
		return 1
	case "deepseek":
		return 2
	case "google":
		return 3
	case "alibaba-cn", "alibaba", "aliyun-bailian":
		return 4
	case "zai", "zhipuai":
		return 5
	case "xai":
		return 6
	case "minimax-cn", "minimax":
		return 7
	case "xiaomi":
		return 8
	case "moonshotai-cn", "moonshotai":
		return 9
	case "volcengine", "byteplus", "doubao":
		return 10
	case "mistral":
		return 11
	case "cohere":
		return 12
	case "meta", "llama":
		return 13
	case "google-vertex", "google-vertex-anthropic", "google-vertex-mistral":
		return 20
	case "amazon-bedrock":
		return 21
	case "azure", "azure-cognitive-services", "azure-ai":
		return 22
	case "siliconflow-cn", "siliconflow":
		return 23
	case "amazon-bedrock-mantle":
		return 24
	case "openrouter":
		return 30
	case "vercel":
		return 31
	default:
		return 100
	}
}

func stripPricingModelPrefix(model string) string {
	trimmed := strings.TrimSpace(model)
	if trimmed == "" {
		return ""
	}
	// ft: 是计费身份而非 CPA 前缀；包括完整微调 ID，避免再截成普通模型或组织后缀。
	// 只在原字符串上查找标记，避免 Unicode 小写化改变 UTF-8 长度后错用字节偏移。
	for index := 0; index+len("ft:") <= len(trimmed); index++ {
		if !strings.EqualFold(trimmed[index:index+len("ft:")], "ft:") {
			continue
		}
		prefix := strings.TrimRightFunc(trimmed[:index], unicode.IsSpace)
		if prefix == "" || strings.HasSuffix(prefix, "/") || strings.HasSuffix(prefix, ":") {
			return trimmed[index:]
		}
	}
	// Bedrock 等模型以 :0 标记版本；跳过数字版本后缀，再寻找 CPA 自定义前缀。
	for end := len(trimmed); end > 0; {
		index := strings.LastIndexAny(trimmed[:end], "/:")
		if index < 0 || index == len(trimmed)-1 {
			return trimmed
		}
		if trimmed[index] == ':' && isPricingModelVersion(trimmed[index+1:end]) {
			end = index
			continue
		}
		return strings.TrimSpace(trimmed[index+1:])
	}
	return trimmed
}

func stripGeminiReasoningEffortSuffix(suffix string) (string, bool) {
	const brand = "gemini"
	// 品牌必须从身份起点开始，ft: 微调模型不参与底座匹配。
	if len(suffix) <= len(brand) || !strings.EqualFold(suffix[:len(brand)], brand) {
		return "", false
	}
	boundary := suffix[len(brand)]
	if boundary != '-' && boundary != '_' && boundary != '.' && !(boundary >= '0' && boundary <= '9') {
		return "", false
	}
	for _, effort := range []string{"minimal", "low", "medium", "high", "xhigh", "max"} {
		cut := len(suffix) - len(effort) - 1
		if cut < len(brand) || (suffix[cut] != '-' && suffix[cut] != '_') || !strings.EqualFold(suffix[cut+1:], effort) {
			continue
		}
		base := suffix[:cut]
		if normalizePricingModelKey(base[len(brand):]) == "" {
			return "", false
		}
		return base, true
	}
	return "", false
}

func isPricingModelVersion(value string) bool {
	if value == "" {
		return false
	}
	for _, char := range value {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}

func normalizePricingModelKey(value string) string {
	var builder strings.Builder
	builder.Grow(len(value))
	for _, r := range value {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			builder.WriteRune(unicode.ToLower(r))
		}
	}
	return builder.String()
}

func buildPricingSyncMatch(model string, metadataModel pricingmetadata.Model, providerID string, providerName string) (pricingSyncMatchedPrice, bool) {
	if metadataModel.Cost.Input == nil || metadataModel.Cost.Output == nil {
		return pricingSyncMatchedPrice{}, false
	}
	input := *metadataModel.Cost.Input
	output := *metadataModel.Cost.Output
	if !validMetadataPrice(input) || !validMetadataPrice(output) {
		return pricingSyncMatchedPrice{}, false
	}

	pricingStyle := pricingStyleForMetadataModel(metadataModel)
	cacheRead := 0.0
	if metadataModel.Cost.CacheRead != nil {
		cacheRead = *metadataModel.Cost.CacheRead
	}
	cacheWrite := 0.0
	// 同步只导入来源的默认基础价，不导入长上下文 tiers，也不覆盖模型已有价格分支。
	if metadataModel.Cost.CacheWrite != nil {
		cacheWrite = *metadataModel.Cost.CacheWrite
	}
	if !validMetadataPrice(cacheRead) || !validMetadataPrice(cacheWrite) ||
		metadataModel.Cost.CacheWriteLong != nil && !validMetadataPrice(*metadataModel.Cost.CacheWriteLong) {
		return pricingSyncMatchedPrice{}, false
	}

	matchedModel := strings.TrimSpace(metadataModel.ID)
	if matchedModel == "" {
		matchedModel = strings.TrimSpace(metadataModel.Name)
	}
	providerName = strings.TrimSpace(providerName)
	if providerName == "" {
		providerName = strings.TrimSpace(providerID)
	}
	return pricingSyncMatchedPrice{
		Model: model, MatchedModel: matchedModel, SourceProviderName: providerName, PricingStyle: pricingStyle,
		BasePrices:         pricing.BasePrices{Input: input, Output: output, CacheRead: cacheRead, CacheWrite: cacheWrite, CacheWriteLong: metadataModel.Cost.CacheWriteLong},
		CacheWriteUnquoted: metadataModel.Cost.CacheWrite == nil,
	}, true
}

func pricingStyleForMetadataModel(model pricingmetadata.Model) string {
	if strings.Contains(strings.ToLower(model.ID), "claude") ||
		strings.Contains(strings.ToLower(model.Name), "claude") ||
		strings.Contains(strings.ToLower(model.Family), "claude") {
		return entities.ModelPricingStyleClaude
	}
	return entities.ModelPricingStyleOpenAI
}
