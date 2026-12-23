import type { TFunction } from 'i18next'
import { BRAND_DEFINITIONS, type BrandDefinition, type BrandId, type BrandKind, type BrandLogoStyle } from './registry'

export type { BrandId, BrandKind } from './registry'

export interface BrandLogo extends BrandLogoStyle {
  /** 图片所属条目；产品沿用品牌的标识，渲染为 data-provider-brand-icon。 */
  readonly id: BrandId
}

export interface Brand {
  readonly id: BrandId
  readonly kind: BrandKind
  readonly name: string
  readonly nameKey?: string
  readonly logo: BrandLogo
}

const definitions = Object.entries(BRAND_DEFINITIONS) as Array<[BrandId, BrandDefinition]>

// 产品借用品牌的 Logo 时连同标识一起沿用，同一张图只有一个 data-provider-brand-icon。
function logoOf(id: BrandId): BrandLogo {
  const { logo } = BRAND_DEFINITIONS[id] as BrandDefinition
  return typeof logo === 'string' ? logoOf(logo as BrandId) : { ...logo, id }
}

export const BRANDS: ReadonlyMap<BrandId, Brand> = new Map(definitions.map(([id, definition]) => [id, {
  id,
  kind: definition.kind,
  name: definition.name,
  nameKey: definition.nameKey,
  logo: logoOf(id),
}]))

// 每种输入一张索引；同一字段内的别名冲突由完整性测试保证不存在。
function indexBy(field: 'types' | 'owners' | 'credentialTypes' | 'rankingModels' | 'sessionClients' | 'rankingClients'): ReadonlyMap<string, Brand> {
  return new Map(definitions.flatMap(([id, definition]) => (definition[field] ?? []).map((alias) => [alias, BRANDS.get(id)!] as const)))
}

const byType = indexBy('types')
const byOwner = indexBy('owners')
const byCredentialType = indexBy('credentialTypes')
const byRankingModel = indexBy('rankingModels')
const bySessionClient = indexBy('sessionClients')
const byRankingClient = indexBy('rankingClients')
const modelRules = definitions.flatMap(([id, definition]) => definition.model ? [[definition.model, BRANDS.get(id)!] as const] : [])

function normalize(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? ''
}

export function brandLabel(brand: Brand, t: TFunction): string {
  return brand.nameKey ? t(brand.nameKey) : brand.name
}

/** 请求事件与会话来源、AI 供应商、订阅额度账号：按 CPA 原始 type 识别。 */
export function resolveSourceBrand(type: string | null | undefined): Brand | undefined {
  return byType.get(normalize(type))
}

/** 认证文件：先看凭证语境的改判，再按原始 type 识别。 */
export function resolveCredentialBrand(type: string | null | undefined): Brand | undefined {
  const key = normalize(type)
  return byCredentialType.get(key) ?? byType.get(key)
}

/** 模型：先按模型家族前缀识别，再回退到 owned_by。 */
export function resolveModelBrand(modelId: string, owner?: string): Brand | undefined {
  // xxx/gpt-* 中的 xxx 是路由命名空间；只用最后一段识别，展示和复制仍保留完整 ID。
  const name = normalize(modelId.trim().split('/').pop())
  const ownerKey = normalize(owner)
  return modelRules.find(([pattern]) => pattern.test(name))?.[1] ?? byOwner.get(ownerKey) ?? byType.get(ownerKey)
}

/** Ranking 目录的模型名：在模型规则之外，识别排行榜归一后的精确名称。 */
export function resolveRankingModelBrand(model: string): Brand | undefined {
  return resolveModelBrand(model) ?? byRankingModel.get(model)
}

/** 会话客户端：按后端返回的客户端 ID 精确识别。 */
export function resolveSessionClientBrand(id: string | null | undefined): Brand | undefined {
  return id ? bySessionClient.get(id) : undefined
}

/** 排行榜上报客户端：服务端数组元素经裁剪、小写后识别。 */
export function resolveRankingClientBrand(value: string): Brand | undefined {
  return byRankingClient.get(normalize(value))
}
