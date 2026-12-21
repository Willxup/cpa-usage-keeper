import type { ClaudeResetGrantStatus, UsageCredentialHealth, UsageIdentity, UsageQuotaCheckResponse, UsageQuotaRow, UsageSubscriptionBillingInput, ViewerQuotaAccount } from '@/lib/types'
import { calculateCacheReadRate, formatCompactTokenValue } from '@/utils/usage'
import { resolveCredentialSubscriptionBadge, type SubscriptionBadgeModel } from './credentialSubscription'
import { credentialBrandOverride } from './credentialBrand'

export const CREDENTIALS_PAGE_SIZE = 10
export const CREDENTIAL_PAGE_SIZE_OPTIONS = [5, 10, 20, 50] as const
const FIVE_HOUR_WINDOW_SECONDS = 5 * 60 * 60
const WEEKLY_WINDOW_SECONDS = 7 * 24 * 60 * 60
const THIRTY_DAY_WINDOW_SECONDS = 30 * 24 * 60 * 60
const AVERAGE_MONTH_WINDOW_SECONDS = 365 * 24 * 60 * 60 / 12

type QuotaStatus = 'ok' | 'warning' | 'danger' | 'unknown'

export interface QuotaWindowUsageDisplay {
  tokens: string
  cost: string
}

export interface QuotaBillingUsageDisplay {
  used?: string
  limit?: string
  remaining?: string
}

export interface DisplayQuota {
  usageBreakdown?: UsageQuotaRow['usageBreakdown']
  key: string
  label: string
  scope?: string
  groupKey?: string
  groupLabel?: string
  groupDescription?: string
  percent: number | null
  barPercent: number | null
  percentKind: 'used' | 'remaining' | 'unknown'
  limitReached?: boolean
  used?: number
  limit?: number
  remaining?: number
  resetText?: string
  windowSeconds?: number
  windowUsage?: QuotaWindowUsageDisplay
  windowUsageEstimate?: QuotaWindowUsageDisplay
  billingUsage?: QuotaBillingUsageDisplay
  status: QuotaStatus
}

export interface CredentialRow {
  quotaCache?: Pick<ViewerQuotaAccount, 'status' | 'updated_at' | 'fresh_until'>
  identity: UsageIdentity
  displayName: string
  maskedIdentity: string
  providerLabel: string
  typeLabel: string
  authTypeLabel: string
  priorityLabel?: string
  subscriptionBadge?: SubscriptionBadgeModel
  remainingDaysLabel?: string
  expiresAtLabel?: string
  totalRequests: number
  successCount: number
  failureCount: number
  successRate: number | null
  totalTokens: number
  /** 统计周期内（重置后）的输入与缓存读取 Token，详情累计统计的第二行使用。 */
  inputTokens: number
  cacheReadTokens: number
  cacheReadRate: number | null
  /** 最近 5h 滚动窗口内的缓存率，与终身 cacheReadRate 同公式、不同作用域。 */
  windowCacheReadRate: number | null
  tokensEstimated?: boolean
  quota: UsageQuotaRow[]
  quotaResetCreditsAvailableCount?: number | null
  claudeResetGrants?: ClaudeResetGrantStatus
  quotaLoading: boolean
  quotaError?: string
  refreshStatus?: 'queued' | 'running' | 'completed' | 'failed'
  quotaResetting?: boolean
  displayQuotas: DisplayQuota[]
  credentialHealth?: UsageCredentialHealth
}

export interface AiProviderCredentialRow {
  identity: UsageIdentity
  displayName: string
  maskedIdentity: string
  providerLabel: string
  typeLabel: string
  authTypeLabel: string
  priorityLabel?: string
  totalRequests: number
  successCount: number
  failureCount: number
  successRate: number | null
  totalTokens: number
  /** 统计周期内（重置后）的输入与缓存读取 Token，详情累计统计的第二行使用。 */
  inputTokens: number
  cacheReadTokens: number
  cacheReadRate: number | null
  /** 最近 5h 滚动窗口内的缓存率，与终身 cacheReadRate 同公式、不同作用域。 */
  windowCacheReadRate: number | null
  lastUsedText?: string
  statsUpdatedText?: string
  credentialHealth?: UsageCredentialHealth
}

export type CredentialDetailSelection =
  | { kind: 'credential'; row: CredentialRow }
  | { kind: 'ai-provider'; row: AiProviderCredentialRow }

export type CredentialEditChange =
  | { field: 'alias'; value: string }
  | { field: 'priority'; value: number }
  | { field: 'disabled'; value: boolean }
  /** null 表示清除订阅信息。 */
  /** expectedPeriodEnd 是编辑框打开时看到的到期时间（未设置为 null），用于多人同时管理时的冲突检查。 */
  | { field: 'subscription_billing'; value: UsageSubscriptionBillingInput | null; expectedPeriodEnd?: string | null }

export interface CredentialIdentityGroups {
  credentials: UsageIdentity[]
  aiProviders: UsageIdentity[]
}

export interface CredentialsPage<T> {
  items: T[]
  page: number
  pageSize: number
  total: number
  totalPages: number
}

export function splitCredentialIdentities(identities: UsageIdentity[]): CredentialIdentityGroups {
  return identities.reduce<CredentialIdentityGroups>((groups, identity) => {
    if (identity.auth_type === 1) {
      groups.credentials.push(identity)
    } else if (identity.auth_type === 2) {
      groups.aiProviders.push(identity)
    }
    return groups
  }, { credentials: [], aiProviders: [] })
}

export type CredentialSIWCState = 'not_linked' | 'not_enabled' | 'enabled' | 'invalid'

export function credentialSIWCState(identity: UsageIdentity): CredentialSIWCState | null {
  if (identity.auth_type !== 1 || identity.type.trim().toLowerCase() !== 'codex') {
    return null
  }

  const { siwc_bound: bound, use_siwc: use, siwc_status: status } = identity
  // 只分类明确一致的快照；invalid 可由缺失令牌引起，因此优先于 bound。
  if (use === true && status === 'invalid') return 'invalid'
  if (status != null && status !== 'off' && status !== 'valid' && status !== 'invalid') return null
  if (use !== true && (status == null || status === 'off')) {
    if (bound === false) return 'not_linked'
    if (bound === true && use === false) return 'not_enabled'
  }
  if (bound === true && use === true && status === 'valid') return 'enabled'
  return null
}

export function selectQuotaEligibleAuthIndexes(identities: UsageIdentity[]): string[] {
  return identities
    .filter((identity) => identity.auth_type === 1 && !identity.is_deleted && identity.plugin_quota_supported !== false)
    .map((identity) => identity.identity)
}

export function paginateCredentials<T>(items: T[], page: number, pageSize = CREDENTIALS_PAGE_SIZE): CredentialsPage<T> {
  const normalizedPageSize = Math.max(1, Math.floor(pageSize))
  const totalPages = Math.max(1, Math.ceil(items.length / normalizedPageSize))
  const normalizedPage = Math.min(Math.max(1, Math.floor(page)), totalPages)
  const start = (normalizedPage - 1) * normalizedPageSize

  return {
    items: items.slice(start, start + normalizedPageSize),
    page: normalizedPage,
    pageSize: normalizedPageSize,
    total: items.length,
    totalPages,
  }
}

export function buildCredentialRows(
  // Credentials 行合并 usage identity、缓存 quota 和刷新任务状态，组件不再重复拼装字段。
  identities: UsageIdentity[],
  quotas: Map<string, UsageQuotaCheckResponse> = new Map(),
  quotaStates: Map<string, Pick<CredentialRow, 'quotaLoading' | 'quotaError' | 'refreshStatus' | 'quotaResetting' | 'quotaCache'>> = new Map(),
): CredentialRow[] {
  return identities.map((identity) => {
    // 元数据刷新可能先于缓存清理到达，失去能力时不再读取旧额度和错误。
    const enabled = identity.plugin_quota_supported !== false
    const quotaResponse = enabled ? quotas.get(identity.identity) : undefined
    const quota = quotaResponse?.quota ?? []
    const state = enabled ? quotaStates.get(identity.identity) : undefined
    const displayQuotas = quota
      .filter((item) => item.scope !== 'balance')
      .map((item) => toDisplayQuota(item, state?.quotaCache?.updated_at))
      .filter(isDisplayableQuota)
    const subscriptionBadge = resolveCredentialSubscriptionBadge(quotaResponse?.subscription ?? identity.subscription)
    const brand = credentialBrandOverride(identity.type)
    const providerLabel = credentialProviderLabel(identity)

    return {
      identity,
      displayName: credentialDisplayName(identity),
      maskedIdentity: identity.identity,
      providerLabel: brand && providerLabel.toLowerCase() === identity.type.trim().toLowerCase() ? brand.name : providerLabel,
      typeLabel: brand?.name ?? credentialTypeLabel(identity),
      authTypeLabel: credentialAuthTypeLabel(identity),
      priorityLabel: credentialPriorityLabel(identity.priority),
      subscriptionBadge,
      remainingDaysLabel: remainingDaysLabel(identity.active_until),
      expiresAtLabel: formatCredentialTimestamp(identity.active_until),
      ...credentialUsageStats(identity),
      windowCacheReadRate: windowCacheReadRate(identity.credential_health),
      tokensEstimated: identity.type?.trim().toLowerCase() === 'doubaowork',
      quota,
      quotaResetCreditsAvailableCount: quotaResponse?.rateLimitResetCreditsAvailableCount,
      claudeResetGrants: quotaResponse?.claudeResetGrants,
      quotaCache: state?.quotaCache,
      quotaLoading: state?.quotaLoading ?? false,
      quotaError: state?.quotaError,
      refreshStatus: state?.refreshStatus,
      quotaResetting: state?.quotaResetting ?? false,
      displayQuotas,
      credentialHealth: identity.credential_health,
    }
  })
}

export function buildAiProviderCredentialRows(identities: UsageIdentity[]): AiProviderCredentialRow[] {
  return identities.map((identity) => ({
    identity,
    displayName: credentialDisplayName(identity),
    maskedIdentity: identity.identity,
    providerLabel: credentialProviderLabel(identity),
    typeLabel: credentialTypeLabel(identity),
    authTypeLabel: credentialAuthTypeLabel(identity),
    priorityLabel: credentialPriorityLabel(identity.priority),
    ...credentialUsageStats(identity),
    windowCacheReadRate: windowCacheReadRate(identity.credential_health),
    lastUsedText: identity.last_used_at,
    statsUpdatedText: identity.stats_updated_at,
    credentialHealth: identity.credential_health,
  }))
}

function toDisplayQuota(row: UsageQuotaRow, observedAt?: string): DisplayQuota | undefined {
  // 后端 quota row 可能是 used、remaining 或 remainingFraction，这里统一成展示进度。
  const used = finiteNumber(row.used)
  const limit = finiteNumber(row.limit)
  const remaining = finiteNumber(row.remaining)
  const percentDisplay = quotaPercent(row, used, limit)

  const windowSeconds = finiteNumber(row.window?.seconds)
  const label = quotaLabel(row, windowSeconds)
  if (!label) {
    return undefined
  }

  return {
    usageBreakdown: row.usageBreakdown,
    key: row.key,
    label,
    scope: row.scope,
    groupKey: row.groupKey,
    groupLabel: row.groupLabel,
    groupDescription: row.groupDescription,
    percent: percentDisplay.percent,
    barPercent: quotaBarPercent(percentDisplay.percent, percentDisplay.kind),
    percentKind: percentDisplay.kind,
    limitReached: row.limitReached,
    used,
    limit,
    remaining,
    resetText: row.resetAt ?? relativeQuotaReset(row.resetAfterSeconds, observedAt),
    windowSeconds,
    windowUsage: quotaWindowUsage(row),
    windowUsageEstimate: quotaWindowUsageEstimate(row, percentDisplay),
    billingUsage: quotaBillingUsage(row),
    status: quotaStatus(row, percentDisplay.percent, percentDisplay.kind),
  }
}

function quotaBillingUsage(row: UsageQuotaRow): QuotaBillingUsageDisplay | undefined {
  if (row.metric !== 'usd_cents') {
    return undefined
  }
  const used = finiteNumber(row.used)
  const limit = finiteNumber(row.limit)
  const remaining = finiteNumber(row.remaining)
  if (used === undefined && limit === undefined && remaining === undefined) {
    return undefined
  }
  return {
    used: used === undefined ? undefined : formatUSDCents(used),
    limit: limit === undefined ? undefined : formatUSDCents(limit),
    remaining: remaining === undefined ? undefined : formatUSDCents(remaining),
  }
}

function formatUSDCents(cents: number): string {
  return formatQuotaWindowCost(cents / 100)
}

function quotaWindowUsage(row: UsageQuotaRow): QuotaWindowUsageDisplay | undefined {
  const tokens = finiteNumber(row.window_usage_tokens)
  const cost = finiteNumber(row.window_usage_cost)
  if (tokens === undefined || cost === undefined) {
    return undefined
  }
  return {
    tokens: formatCompactTokenValue(tokens),
    cost: formatQuotaWindowCost(cost),
  }
}

function quotaWindowUsageEstimate(row: UsageQuotaRow, percentDisplay: { percent: number | null; kind: DisplayQuota['percentKind'] }): QuotaWindowUsageDisplay | undefined {
  // 估算只在已用百分比可外推时生效；0%、满额或免费窗口都继续展示当前值。
  const tokens = finiteNumber(row.window_usage_tokens)
  const cost = finiteNumber(row.window_usage_cost)
  const usedPercent = quotaUsedPercent(percentDisplay)
  if (tokens === undefined || cost === undefined || usedPercent === undefined) {
    return undefined
  }
  if (tokens <= 0 || cost <= 0 || usedPercent <= 0 || usedPercent >= 100) {
    return undefined
  }
  const ratio = usedPercent / 100
  return {
    tokens: formatCompactTokenValue(tokens / ratio),
    cost: formatQuotaWindowCost(cost / ratio),
  }
}

function formatQuotaWindowCost(cost: number): string {
  // 限额条下方空间很紧，窗口成本统一展示两位小数，避免 0 显示成 0.0000。
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cost || 0).replace(/^US\$/, '$')
}

function quotaLabel(row: UsageQuotaRow, windowSeconds?: number): string | undefined {
  // 对已知窗口按秒数纠正标签；未知窗口不展示 Window 占位，避免误导用户。
  const label = row.label || row.metric || row.scope || row.key
  if (windowSeconds === FIVE_HOUR_WINDOW_SECONDS) {
    return knownWindowLabel(label, '5h')
  }
  if (windowSeconds === WEEKLY_WINDOW_SECONDS) {
    return knownWindowLabel(label, 'Weekly')
  }
  if (windowSeconds === THIRTY_DAY_WINDOW_SECONDS || windowSeconds === AVERAGE_MONTH_WINDOW_SECONDS) {
    return knownWindowLabel(label, 'Monthly')
  }
  if (windowSeconds !== undefined) {
    return unknownWindowLabel(row, label)
  }
  if (genericWindowLabel(label)) {
    return unknownWindowLabel(row, label)
  }
  return label
}

function knownWindowLabel(label: string, replacement: string): string {
  if (label === '5h' || label === 'Weekly' || label === 'Monthly' || label === 'Window') {
    return replacement
  }
  for (const candidate of ['5h', 'Weekly', 'Monthly', 'Window']) {
    if (label.includes(candidate)) {
      return label.replace(candidate, replacement)
    }
  }
  return label
}

function genericWindowLabel(label: string): boolean {
  return /\bWindow\b/.test(label)
}

function unknownWindowLabel(row: UsageQuotaRow, label: string): string | undefined {
  const role = quotaWindowRole(row.key)
  if (!role) {
    return genericWindowLabel(label) ? undefined : label
  }
  for (const candidate of ['5h', 'Weekly', 'Monthly', 'Window']) {
    if (label === candidate) {
      return role
    }
    if (label.includes(candidate)) {
      return label.replace(candidate, role)
    }
  }
  return quotaRoleLabel(row)
}

function quotaRoleLabel(row: UsageQuotaRow): string | undefined {
  const role = quotaWindowRole(row.key)
  if (!role) {
    return undefined
  }
  const prefix = quotaWindowRolePrefix(row)
  return prefix ? `${prefix} ${role}` : role
}

function quotaWindowRole(key: string): string | undefined {
  if (key.endsWith('.primary_window')) {
    return 'Primary'
  }
  if (key.endsWith('.secondary_window')) {
    return 'Secondary'
  }
  return undefined
}

function quotaWindowRolePrefix(row: UsageQuotaRow): string {
  if (row.key.startsWith('code_review_rate_limit.')) {
    return 'Code Review'
  }
  if (!row.key.startsWith('additional_rate_limits.')) {
    return ''
  }
  const keyName = row.key
    .replace(/^additional_rate_limits\./, '')
    .replace(/\.(primary|secondary)_window$/, '')
  return firstNonEmpty(row.metric, keyName) ?? ''
}

function quotaPercent(row: UsageQuotaRow, used?: number, limit?: number): { percent: number | null; kind: DisplayQuota['percentKind'] } {
  // 优先使用 provider 已给出的百分比；没有时才用 used/limit 推导。
  const usedPercent = finiteNumber(row.usedPercent)
  if (usedPercent !== undefined) {
    return { percent: clampPercent(usedPercent), kind: 'used' }
  }
  const remainingFraction = finiteNumber(row.remainingFraction)
  if (remainingFraction !== undefined) {
    return { percent: clampPercent(remainingFraction * 100), kind: 'remaining' }
  }
  if (used !== undefined && limit !== undefined && limit > 0) {
    return { percent: clampPercent((used / limit) * 100), kind: 'used' }
  }
  return { percent: null, kind: 'unknown' }
}

function quotaStatus(row: UsageQuotaRow, percent: number | null, kind: DisplayQuota['percentKind']): QuotaStatus {
  if (row.limitReached) {
    return 'danger'
  }
  return quotaRemainingStatus(quotaBarPercent(percent, kind))
}

export function quotaRemainingStatus(remainingPercent: number | null): QuotaStatus {
  if (remainingPercent === null) {
    return 'unknown'
  }
  if (remainingPercent < 20) {
    return 'danger'
  }
  if (remainingPercent < 50) {
    return 'warning'
  }
  return 'ok'
}

function quotaBarPercent(percent: number | null, kind: DisplayQuota['percentKind']): number | null {
  // 进度条表达“剩余额度”：已用越高条越短，剩余比例则直接使用。
  if (percent === null) {
    return null
  }
  return kind === 'used' ? clampPercent(100 - percent) : percent
}

function quotaUsedPercent(percentDisplay: { percent: number | null; kind: DisplayQuota['percentKind'] }): number | undefined {
  if (percentDisplay.percent === null) {
    return undefined
  }
  if (percentDisplay.kind === 'used') {
    return clampPercent(percentDisplay.percent)
  }
  if (percentDisplay.kind === 'remaining') {
    return clampPercent(100 - percentDisplay.percent)
  }
  return undefined
}

function isDisplayableQuota(quota: DisplayQuota | undefined): quota is DisplayQuota {
  return quota !== undefined && (quota.barPercent !== null || Boolean(quota.usageBreakdown?.length))
}

function credentialDisplayName(identity: UsageIdentity): string {
  return firstNonEmpty(identity.displayName, identity.identity) ?? '-'
}

function credentialProviderLabel(identity: UsageIdentity): string {
  return firstNonEmpty(identity.provider, identity.type) ?? '-'
}

function credentialTypeLabel(identity: UsageIdentity): string {
  return firstNonEmpty(identity.type, identity.provider) ?? '-'
}

function credentialAuthTypeLabel(identity: UsageIdentity): string {
  return firstNonEmpty(identity.auth_type_name) ?? (identity.auth_type === 1 ? 'Credential' : 'AI provider')
}

function credentialPriorityLabel(priority: number | undefined): string | undefined {
  if (typeof priority !== 'number' || !Number.isFinite(priority)) {
    return undefined
  }
  return `P${priority}`
}

function remainingDaysLabel(activeUntil?: string): string | undefined {
  if (!activeUntil) {
    return undefined
  }
  const untilMs = Date.parse(activeUntil)
  if (!Number.isFinite(untilMs)) {
    return undefined
  }
  const dayMs = 24 * 60 * 60 * 1000
  return `${Math.max(0, Math.ceil((untilMs - Date.now()) / dayMs))}d`
}

export function formatCredentialTimestamp(activeUntil?: string): string | undefined {
  if (!activeUntil || !Number.isFinite(Date.parse(activeUntil))) {
    return undefined
  }
  const match = activeUntil.trim().match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/i,
  )
  if (!match) {
    return undefined
  }
  const [, year, month, day, hour, minute, second, rawOffset] = match
  const offset = rawOffset.toUpperCase() === 'Z' || rawOffset === '+00:00' || rawOffset === '-00:00'
    ? 'UTC'
    : `UTC${rawOffset}`
  return `${year}-${month}-${day} ${hour}:${minute}:${second} ${offset}`
}

function credentialUsageStats(identity: UsageIdentity) {
  const stats = identity.period_stats ?? identity
  return {
    totalRequests: safeNumber(stats.total_requests),
    successCount: safeNumber(stats.success_count),
    failureCount: safeNumber(stats.failure_count),
    successRate: successRate(stats),
    totalTokens: safeNumber(stats.total_tokens),
    inputTokens: safeNumber(stats.input_tokens),
    cacheReadTokens: safeNumber(stats.cache_read_tokens),
    cacheReadRate: calculateCacheReadRate({ inputTokens: stats.input_tokens, cacheReadTokens: stats.cache_read_tokens }),
  }
}

// 独立刷新本轮统计和健康快照，元数据与额度继续由列表维护。
export function updateCredentialDetailStats(selection: CredentialDetailSelection, updated: UsageIdentity): CredentialDetailSelection {
  const identity = {
    ...selection.row.identity,
    total_requests: updated.total_requests,
    success_count: updated.success_count,
    failure_count: updated.failure_count,
    input_tokens: updated.input_tokens,
    output_tokens: updated.output_tokens,
    reasoning_tokens: updated.reasoning_tokens,
    cache_read_tokens: updated.cache_read_tokens,
    total_tokens: updated.total_tokens,
    last_aggregated_usage_event_id: updated.last_aggregated_usage_event_id,
    first_used_at: updated.first_used_at,
    last_used_at: updated.last_used_at,
    stats_updated_at: updated.stats_updated_at,
    stats_reset_at: updated.stats_reset_at,
    period_stats: updated.period_stats,
    priority: updated.priority,
    subscription_billing: updated.subscription_billing ?? null,
    // 重置响应不带健康快照时保留旧值；详情读取返回的空窗口也必须应用。
    credential_health: updated.credential_health ?? selection.row.identity.credential_health,
  }
  const stats = {
    ...credentialUsageStats(identity),
    credentialHealth: identity.credential_health,
    windowCacheReadRate: windowCacheReadRate(identity.credential_health),
  }
  if (selection.kind === 'credential') {
    return { kind: 'credential', row: { ...selection.row, identity, priorityLabel: credentialPriorityLabel(identity.priority), ...stats } }
  }
  return { kind: 'ai-provider', row: { ...selection.row, identity, priorityLabel: credentialPriorityLabel(identity.priority), ...stats, lastUsedText: identity.last_used_at, statsUpdatedText: identity.stats_updated_at } }
}

function successRate(identity: Pick<UsageIdentity, 'total_requests' | 'success_count'>): number | null {
  const total = safeNumber(identity.total_requests)
  if (total <= 0) {
    return null
  }
  return (safeNumber(identity.success_count) / total) * 100
}

// 5h 窗口缓存率复用同一个 calculateCacheReadRate，只把分子分母换成健康窗口的合计值。
function windowCacheReadRate(health?: UsageCredentialHealth): number | null {
  if (!health) {
    return null
  }
  return calculateCacheReadRate({
    inputTokens: health.input_tokens,
    cacheReadTokens: health.cache_read_tokens,
  })
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) {
      return trimmed
    }
  }
  return undefined
}

function safeNumber(value: number | undefined): number {
  return Number.isFinite(value) ? Number(value) : 0
}

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

function relativeQuotaReset(seconds?: number, observedAt?: string): string | undefined {
  const observed = Date.parse(observedAt ?? '')
  return seconds != null && Number.isFinite(seconds) && Math.abs(seconds) <= 366 * 86400 && Number.isFinite(observed)
    ? new Date(observed + seconds * 1000).toISOString() : undefined
}
