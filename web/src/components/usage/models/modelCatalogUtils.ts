import type { TFunction } from 'i18next'
import type { AvailableModel } from '@/lib/api'
import { brandLabel, resolveModelBrand, type Brand } from '@/lib/brands'

export const MODEL_CATALOG_PREFERENCES_KEY = 'cpa-usage-keeper-models-preferences-v1'
// 识别出品牌时按品牌分组；否则保留 owned_by 原文作为名称。
export interface ModelProvider { key: string; brand?: Brand; owner?: string }
export interface CatalogModel extends AvailableModel { provider: ModelProvider }

function catalogProvider(brand: Brand | undefined, owner?: string): ModelProvider {
  const raw = owner?.trim() || ''
  return brand ? { key: `provider:${brand.id}`, brand } : { key: raw ? `owner:${raw.toLowerCase()}` : 'unknown', owner: raw }
}

export function modelProvider(modelID: string, owner?: string): ModelProvider {
  return catalogProvider(resolveModelBrand(modelID, owner), owner)
}

export function modelProviderLabel(provider: ModelProvider, t: TFunction): string {
  return provider.brand ? brandLabel(provider.brand, t) : provider.owner ?? ''
}

export function normalizeCatalog(models: AvailableModel[]): CatalogModel[] {
  const seen = new Set<string>()
  return models.flatMap((model) => {
    if (!model.id?.trim() || seen.has(model.id)) return []
    seen.add(model.id)
    return [{ ...model, provider: modelProvider(model.id, model.owned_by) }]
  }).sort((a, b) => a.id.localeCompare(b.id))
}

export function modelProviderFromFilter(filter: string): ModelProvider | undefined {
  const match = /^(?:provider|owner):(.+)$/.exec(filter)
  if (!match) return undefined
  // 筛选值只带 owner，不带模型 ID，按 owner 重新识别品牌。
  const provider = catalogProvider(resolveModelBrand('', match[1]), match[1])
  return provider.brand ? provider : undefined
}

export function loadModelProviderFilter(): string {
  try {
    const saved = JSON.parse(localStorage.getItem(MODEL_CATALOG_PREFERENCES_KEY) ?? 'null')
    const value = saved?.providerFilter
    if (saved?.version !== 1 || typeof value !== 'string' || value.length > 256 || value === 'all') return 'all'
    // 旧 owner 筛选迁移到有图标的品牌；无图标的旧筛选只计入 All。
    return modelProviderFromFilter(value)?.key ?? 'all'
  } catch { return 'all' }
}

export function persistModelProviderFilter(providerFilter: string): void {
  try { localStorage.setItem(MODEL_CATALOG_PREFERENCES_KEY, JSON.stringify({ version: 1, providerFilter })) }
  catch { /* 存储不可用不应阻止当前页筛选。 */ }
}
