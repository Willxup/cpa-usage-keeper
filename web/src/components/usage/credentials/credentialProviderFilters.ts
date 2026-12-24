import type { UsageIdentityTypeCount } from '@/lib/types'
import { resolveCredentialBrand, resolveSourceBrand, type Brand } from '@/lib/brands'

export type CredentialProviderFilterScope = 'credentials' | 'ai-provider'

interface KnownCredentialProviderFilter {
  key: string
  types: readonly string[]
}

// 筛选标识是本地偏好与链接里的稳定值，与 Logo 标识无关；types 是请求参数，按 CPA 原始 type 列出。
const CREDENTIAL_PROVIDER_FILTERS = [
  { key: 'antigravity', types: ['antigravity'] },
  { key: 'claude', types: ['claude'] },
  { key: 'codex', types: ['codex'] },
  { key: 'doubaowork', types: ['doubaowork'] },
  { key: 'opencode-zen-free', types: ['opencode-zen-free'] },
  { key: 'qoder', types: ['qoder'] },
  { key: 'trae', types: ['trae'] },
  { key: 'workbuddy', types: ['workbuddy'] },
  { key: 'zcode', types: ['zcode'] },
  { key: 'devin', types: ['devin'] },
  { key: 'copilot', types: ['copilot'] },
  // Gemini Credential 兼容 CPA 的原始与 CLI type，并统一复用 Gemini 品牌筛选。
  { key: 'gemini', types: ['gemini', 'gemini-cli'] },
  { key: 'kimi', types: ['kimi', 'kimi-ai', 'kimi.ai', 'kimi.com'] },
  // 认证文件的 meta 按 Muse 展示，筛选值仍是 meta。
  { key: 'meta', types: ['meta'] },
  { key: 'xai', types: ['xai'] },
  { key: 'vertex', types: ['vertex'] },
] as const satisfies readonly KnownCredentialProviderFilter[]

const AI_PROVIDER_FILTERS = [
  { key: 'codex', types: ['codex'] },
  { key: 'xai', types: ['xai'] },
  // AI Provider 的 Gemini 品牌同时兼容普通、CLI 与 Interactions 三种原始 type。
  { key: 'gemini', types: ['gemini', 'gemini-cli', 'gemini-interactions'] },
  { key: 'claude', types: ['claude'] },
  { key: 'vertex', types: ['vertex'] },
  { key: 'meta', types: ['meta'] },
  { key: 'openai', types: ['openai'] },
] as const satisfies readonly KnownCredentialProviderFilter[]

export type KnownCredentialProviderFilterKey = (typeof CREDENTIAL_PROVIDER_FILTERS)[number]['key'] | (typeof AI_PROVIDER_FILTERS)[number]['key']
export type CredentialProviderFilterKey = 'all' | KnownCredentialProviderFilterKey

export interface CredentialProviderFilterOption {
  key: CredentialProviderFilterKey
  count: number
  /** 名称与 Logo 按分区语境从品牌注册表解析；All 没有品牌。 */
  brand?: Brand
}

const FILTERS_BY_SCOPE: Record<CredentialProviderFilterScope, readonly KnownCredentialProviderFilter[]> = {
  'credentials': CREDENTIAL_PROVIDER_FILTERS,
  'ai-provider': AI_PROVIDER_FILTERS,
}

function credentialProviderFiltersForScope(scope: CredentialProviderFilterScope): readonly KnownCredentialProviderFilter[] {
  return FILTERS_BY_SCOPE[scope]
}

export function credentialProviderFilterTypes(scope: CredentialProviderFilterScope, filter: CredentialProviderFilterKey): string[] {
  if (filter === 'all') {
    return []
  }
  return [...credentialProviderFiltersForScope(scope).find((item) => item.key === filter)?.types ?? []]
}

// 恢复持久化筛选时使用：跨分区（例如 凭证独有的 antigravity）或未知的 key 一律回落到 all。
export function normalizeCredentialProviderFilterKey(scope: CredentialProviderFilterScope, value: unknown): CredentialProviderFilterKey {
  if (typeof value !== 'string' || value === 'all') {
    return 'all'
  }
  return credentialProviderFiltersForScope(scope).some((item) => item.key === value)
    ? value as CredentialProviderFilterKey
    : 'all'
}

// null 表示没有有效的链接筛选；显式 all 必须区别于回退到本地偏好。
export function resolveCredentialProviderFilterFromSearch(scope: CredentialProviderFilterScope, search: string): CredentialProviderFilterKey | null {
  const value = new URLSearchParams(search).get('provider')
  return value !== null && normalizeCredentialProviderFilterKey(scope, value) === value
    ? value as CredentialProviderFilterKey
    : null
}

export function buildCredentialProviderSearch(search: string, filter: CredentialProviderFilterKey): string {
  const params = new URLSearchParams(search)
  params.set('provider', filter)
  return `?${params.toString()}`
}

export function buildCredentialProviderFilterOptions(scope: CredentialProviderFilterScope, typeCounts: UsageIdentityTypeCount[], selected: CredentialProviderFilterKey = 'all'): CredentialProviderFilterOption[] {
  const countsByType = new Map<string, number>()
  let allCount = 0

  for (const item of typeCounts) {
    const count = finiteCount(item.count)
    if (count <= 0) {
      continue
    }
    allCount += count
    countsByType.set(item.type, (countsByType.get(item.type) ?? 0) + count)
  }

  if (allCount <= 0 && selected === 'all') {
    return []
  }

  const options: CredentialProviderFilterOption[] = [{ key: 'all', count: allCount }]
  const resolveBrand = scope === 'credentials' ? resolveCredentialBrand : resolveSourceBrand

  // 每个品牌按钮可以聚合多个原始 type；未知 type 仍只计入 All，不单独生成按钮。
  for (const filter of credentialProviderFiltersForScope(scope)) {
    const count = filter.types.reduce((sum, type) => sum + (countsByType.get(type) ?? 0), 0)
    // 链接指定的供应商即使暂时没有凭据，也保留选中项和返回 All 的入口。
    if (count <= 0 && filter.key !== selected) {
      continue
    }
    options.push({ key: filter.key as KnownCredentialProviderFilterKey, count, brand: resolveBrand(filter.key) })
  }

  return options
}

function finiteCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}
