import { decodeLiveCursor, DemoData, encodeLiveCursor, LIVE_MAX_CURSOR_AGE_MS, liveScopeKey, type Bounds, type DemoEvent } from './data'
import { demoIdentities, demoIdentityById } from './catalog'
import { decimal, defaultPrice, DEEPSEEK_FLASH, priceEvent, pricingRuleFields } from './pricing'
import { createRankingProxy, demoRankingStatus, type RankingFetch } from './ranking'
import { compareDemoSubscriptionExpiry, demoSubscriptionBillingView, handleDemoSubscriptionBilling, type DemoSubscriptionBilling } from './subscriptionBilling'
import { dayStart, DEMO_TIMEZONE } from './timezone'
import type {
  AuthManagedSessionItem, AuthManagedSessionsResponse, AuthRole, AuthSessionResponse,
  ClaudeResetGrantsResponse, CodexQuotaHistoryResponse, QuotaCyclePlan, CpaApiKeyDisplayItem,
  CpaApiKeyOptionsResponse, CpaApiKeySettingsResponse, CpaApiKeysResponse,
  CredentialsManagementResponse, DeletePricingModelResponse, ErrorEventsResponse,
  ModelPricingConfig, PricingBasePrices, PricingErrorResponse, PricingModelOptionsResponse,
  PricingModelsResponse, PricingRecalculationOptions, PricingRecalculationTask,
  PricingSyncApplyResponse, PricingSyncFetchResponse, QuotaAutoRefreshSchedule, QuotaAutoRefreshSettings,
  SavePricingModelResponse, StartPricingRecalculationResponse, StatusResponse, SubscriptionQuotaAnalysisResponse,
  UpdateCheckResponse, UsageEventModelFilterOptionsResponse,
  UsageEventSourceFilterOptionsResponse, UsageIdentitiesPageResponse,
  UsageIdentitiesResponse, UsageIdentity, UsageQuotaCacheItem,
  UsageQuotaCacheResponse, UsageQuotaCheckResponse, UsageQuotaInspectionResult,
  UsageQuotaInspectionStatusResponse, UsageQuotaRefreshRejectedAuthIndex,
  UsageQuotaRefreshResponse, UsageQuotaRefreshTaskResponse, UsageQuotaResetCredit, UsageQuotaResetCreditsResponse,
  UsageQuotaResetResponse, UsageQuotaRow, UsageSessionsResponse, VersionResponse,
} from '@/lib/types'
import type { AvailableModel, CredentialPriorityResponse, CredentialStatusResponse } from '@/lib/api'
import type { StartupStatus } from '@/lib/startup'

export const DEMO_PASSWORD = 'keeper-demo'
export const DEMO_API_KEY = 'demo-key-1'
// 离线演示模拟服务端按供应商返回的有序选项，正式页面只消费接口数据。
const demoPlanOptions = new Map<string, string[]>([
  ['codex', ['free', 'go', 'plus', 'team', 'pro-10x', 'pro-20x', 'pro-50x']],
  ['claude', ['free', 'pro', 'team', 'max-5x', 'max-20x']],
  ['antigravity', ['free', 'pro', 'ultra-lite', 'ultra']],
])
const AI_PROVIDER_STATUS_SUPPORTED_TYPES = new Set(['codex', 'xai', 'gemini', 'gemini-interactions', 'claude', 'vertex'])
const AI_PROVIDER_PRIORITY_SUPPORTED_TYPES = new Set([...AI_PROVIDER_STATUS_SUPPORTED_TYPES, 'meta', 'openai'])
type IdentityState = { alias: string | null; priority: number; disabled: boolean; deleted: boolean; resetAt: number; subscriptionBilling?: DemoSubscriptionBilling }
const json = (body: unknown, status = 200) => Response.json(body, { status })
const error = (message: string, status: number) => json({ error: message }, status)
const iso = (time: number) => new Date(time).toISOString()
const distinct = (values: string[]) => [...new Set(values)]
const quotaErrorMessage = (status: 401 | 402) => status === 401
  ? 'HTTP 401: Unauthorized - Demo expired credential'
  : 'HTTP 402: Payment required - Demo billing error'
const isQuotaLimitReached = (rows: UsageQuotaRow[]) => rows.some(row =>
  row.limitReached === true
  || (row.usedPercent !== undefined && row.usedPercent >= 100)
  || (row.remainingFraction !== undefined && row.remainingFraction <= 0)
  || (row.used !== undefined && row.limit !== undefined && row.limit > 0 && row.used >= row.limit),
)
const validPrices = (value: unknown): value is PricingBasePrices => {
  if (!value || typeof value !== 'object') return false
  const prices = value as Record<string, unknown>
  return ['input', 'output', 'cache_read', 'cache_write'].every(key => typeof prices[key] === 'number' && Number.isFinite(prices[key]) && (prices[key] as number) >= 0)
}

const hour = 3600000
const recalculationBounds = (now: number) => ({
  // 以受理时刻为准：向上取 30 天前的整点，最晚整点必须早于当前时刻。
  earliest: Math.ceil((now - 30 * 86400000) / hour) * hour,
  latest: Math.floor((now - 1) / hour) * hour,
})

export interface DemoTransportOptions {
  // 测试注入的排行服务请求函数；浏览器中默认使用全局 fetch。
  rankingFetch?: RankingFetch
}

// Demo 只模拟传输和业务状态；除排行榜公开只读接口外绝不回退到网络，刷新会重新创建整个实例。
export function createDemoTransport(clock: () => number = Date.now, options: DemoTransportOptions = {}) {
  const version = import.meta.env.VITE_DEMO_VERSION || 'dev'
  const models = distinct(demoIdentities.filter(item => !item.disabled && !item.quotaErrorStatus).flatMap(item => [...item.models]))
  const prices = new Map<string, ModelPricingConfig>(models.map((model, i) => [model, defaultPrice(model, i)]))
  const data = new DemoData(clock, model => prices.get(model))
  const ranking = createRankingProxy(options.rankingFetch ?? ((input, init) => globalThis.fetch(input, init)), clock)
  const sessionStart = clock()
  const original = data.all()
  const identities = new Map<string, IdentityState>(demoIdentities.map(item => [item.id, { alias: null, priority: 0, disabled: !!item.disabled, deleted: false, resetAt: 0 }]))
  const discoveredKeyIds = distinct(original.map(e => e.keyId)).sort()
  const keyAliases = new Map<string, string>((discoveredKeyIds.length ? discoveredKeyIds : ['key-1', 'key-2', 'key-3']).map(id => [id, '']))
  const apiKeySecret = (id: string) => id === 'key-1' ? DEMO_API_KEY : `demo-${id}`
  let role: AuthRole | null = null, viewerKeyId: string | null = null, sessionAlias = '', sessionLoginAt = sessionStart, revision = 1, taskSeq = 0, task: PricingRecalculationTask | null = null, inspectionComplete = false
  let autoRefresh: QuotaAutoRefreshSettings = { enabled: false, schedule: null }, autoDueAt = 0
  const streams = new Set<() => void>(), deletedCycles = new Set<string>()
  const cyclePlanOverrides = new Map<string, string>()
  const fiveHours = 5 * 3600000, week = 7 * 86400000
  const quotaWindows = new Map<string, { end: number; used: number; previousUsed?: number }>()
  const codexResetCredits = new Map<string, UsageQuotaResetCredit[]>(demoIdentities
    .filter(item => item.type === 'codex')
    .map(item => [item.id, Array.from({ length: item.disabled || item.quotaErrorStatus ? 0 : 2 }, (_, index) => ({
      id: `${item.id}-credit-${index + 1}`,
      status: 'available',
      expiresAt: iso(sessionStart + (index + 1) * week),
    }))]))
  const grants = new Map<string, import('@/lib/types').CredentialAccess>()
  const accessFor = (id: string): import('@/lib/types').CredentialAccess => grants.get(id) ?? { identityIds: [], canViewDetail: false, canRefreshQuota: false }
  const keyItem = (id: string): CpaApiKeyDisplayItem => ({ sourceType: 'native', accessProvider: '', id, keyAlias: keyAliases.get(id) || '', displayKey: id === 'key-1' ? 'demo-…-1' : `demo-…-${id.slice(4)}`, label: keyAliases.get(id) || id, lastSyncedAt: null })
  const activeIdentity = (id: string) => {
    const state = identities.get(id), definition = demoIdentityById.get(id)
    if (!state || state.deleted || !definition) return null
    return { state, definition }
  }
  const identity = (id: string): UsageIdentity | null => {
    const state = identities.get(id), definition = demoIdentityById.get(id), all = data.all().filter(e => e.identityId === id)
    if (!state || !definition) return null
    const rows = all.filter(e => e.time > state.resetAt), count = (f: (e: DemoEvent) => number) => rows.reduce((n, e) => n + f(e), 0)
    const end = clock(), start = end - 5 * 3600000, recent = all.filter(e => e.time >= start && e.time <= end)
    const buckets = Array.from({ length: 30 }, (_, index) => {
      const from = start + index * 600000, to = from + 600000
      const group = recent.filter(e => e.time >= from && (index === 29 ? e.time <= to : e.time < to)), success = group.filter(e => !e.failed).length
      return { start_time: iso(from), end_time: iso(to), success, failure: group.length - success, rate: group.length ? success / group.length * 100 : 0 }
    })
    const success = recent.filter(e => !e.failed).length
    const credential_health = { window_seconds: 18000, bucket_seconds: 600, window_start: iso(start), window_end: iso(end), total_success: success,
      total_failure: recent.length - success, success_rate: recent.length ? success / recent.length * 100 : 0,
      input_tokens: recent.reduce((n, e) => n + e.tokens.input_tokens, 0), cache_read_tokens: recent.reduce((n, e) => n + e.tokens.cache_read_tokens, 0), buckets }
    const authType = definition.authType
    return { id, name: id, alias: state.alias, displayName: state.alias || id, auth_type: authType, auth_type_name: authType === 1 ? 'oauth' : 'apikey',
      identity: id, type: definition.type, provider: definition.provider, prefix: '',
      ...(definition.plan ? { subscription: { provider: definition.provider, plan: definition.plan } } : {}),
      ...(state.subscriptionBilling ? { subscription_billing: demoSubscriptionBillingView(state.subscriptionBilling, end) } : {}),
      ...(authType === 1 ? { file_name: `${id}.json`, quota_refresh_supported: true } : {}), priority: state.priority, disabled: state.disabled, is_deleted: state.deleted, total_requests: rows.length,
      success_count: rows.filter(e => !e.failed).length, failure_count: rows.filter(e => e.failed).length,
      input_tokens: count(e => e.tokens.input_tokens), output_tokens: count(e => e.tokens.output_tokens), reasoning_tokens: count(e => e.tokens.reasoning_tokens),
      cache_read_tokens: count(e => e.tokens.cache_read_tokens), total_tokens: count(e => e.tokens.total_tokens),
      last_aggregated_usage_event_id: rows.at(-1)?.id || '', first_used_at: all[0]?.timestamp, last_used_at: all.at(-1)?.timestamp, stats_updated_at: iso(end), credential_health,
      created_at: all[0]?.timestamp || iso(sessionStart), updated_at: iso(end), ...(state.resetAt ? { stats_reset_at: iso(state.resetAt) } : {}) }
  }
  const quotaWindow = (id: string, width: number, at: number) => {
    const key = `${id}:${width}`
    let window = quotaWindows.get(key)
    if (!window) {
      const definition = demoIdentityById.get(id)!
      const offset = definition.resetMinutes * 60000 + (width === week ? 3 * 86400000 : 0)
      window = { end: sessionStart + offset, used: definition.usedPercent }
      quotaWindows.set(key, window)
    }
    if (at >= window.end) {
      const cycles = Math.floor((at - window.end) / width) + 1
      // 历史只展示上一周期。跳过多个 5h 周期时，中间没有刷新的周期用量为零。
      window.previousUsed = width === fiveHours && cycles > 1 ? 0 : window.used
      window.end += cycles * width
      if (width === fiveHours) window.used = 0
    }
    return window
  }
  const refreshQuota = (id: string, at: number) => {
    for (const width of [fiveHours, week]) {
      const window = quotaWindow(id, width, at)
      window.used = Math.min(100, window.used + 3)
    }
  }
  const secondaryUsed = (used: number) => used > 0 ? Math.min(97, used + 5) : 0
  const day = 86400000
  const refreshInterval = ({ unit, value }: QuotaAutoRefreshSchedule) =>
    unit === 'week' ? week : { minute: 60000, hour: 3600000, day }[unit] * value
  const firstRefreshDue = (schedule: QuotaAutoRefreshSchedule, now: number) => {
    if (schedule.unit === 'minute' || schedule.unit === 'hour') return now + refreshInterval(schedule)
    // UTC 零点含当前时刻；周计划的值表示目标星期，日计划的间隔从首次触发后起算。
    const midnight = Math.ceil(now / day) * day
    if (schedule.unit === 'day') return midnight
    const daysUntil = (schedule.value % 7 - new Date(midnight).getUTCDay() + 7) % 7
    return midnight + daysUntil * day
  }
  // 与请求回放一样按需推进模拟定时刷新，跳过已禁用/已删除/失效身份。
  const advanceQuotaRefresh = () => {
    const schedule = autoRefresh.schedule
    if (!autoRefresh.enabled || !schedule) return
    const now = clock(), interval = refreshInterval(schedule)
    while (autoDueAt <= now) {
      for (const [id, state] of identities) {
        const def = demoIdentityById.get(id)
        if (state.deleted || state.disabled || def?.authType !== 1 || def.quotaErrorStatus) continue
        refreshQuota(id, autoDueAt)
      }
      autoDueAt += interval
    }
  }
  const isCodexWeeklyOnly = (plan?: string) => plan === 'pro-20x' || plan === 'pro-5x'
  const isClaudeWeeklyOnly = (plan?: string) => plan === 'max-20x'
  const windowUsage = (id: string, resetAtMs: number, windowSeconds: number, modelFilter?: (model: string) => boolean) => {
    const now = clock(), startMs = resetAtMs - windowSeconds * 1000, endMs = Math.min(now, resetAtMs)
    let tokens = 0, cost = 0
    for (const e of data.all()) {
      if (e.identityId !== id || e.time < startMs || e.time > endMs) continue
      if (modelFilter && !modelFilter(e.model)) continue
      tokens += e.tokens.total_tokens
      cost += e.cost_usd ?? 0
    }
    return { window_usage_tokens: tokens, window_usage_cost: decimal(cost) }
  }
  const quota = (id: string): UsageQuotaCheckResponse => {
    const definition = demoIdentityById.get(id)
    const now = clock()
    const { end: reset5h, used: used5h } = quotaWindow(id, fiveHours, now)
    const { end: resetWeekly, used: primaryWeekly } = quotaWindow(id, week, now)
    const resetAfter5h = Math.max(0, Math.round((reset5h - now) / 1000))
    const resetAfterWeekly = Math.max(0, Math.round((resetWeekly - now) / 1000))
    const usedWeekly = secondaryUsed(primaryWeekly)
    const subscription = definition?.plan ? { provider: definition.provider, plan: definition.plan } : undefined
    if (definition?.type === 'antigravity') {
      const frac = (pctUsed: number) => Number(((100 - pctUsed) / 100).toFixed(4))
      const isAnyGemini = (m: string) => m.startsWith('gemini-')
      const isClaudeGpt = (m: string) => m.startsWith('claude-') || m.startsWith('gpt-')
      const hasGeminiPool = definition.models.some(isAnyGemini)
      const gemini5hUsed = hasGeminiPool ? used5h : 0
      const geminiWeeklyUsed = hasGeminiPool ? usedWeekly : 0
      // main 已移除独立 Argon 组（6eeb0462），全部 gemini-* 模型统一归入 Gemini Models 共享池。
      const rows: UsageQuotaRow[] = [
        { key: 'bucket.antigravity-gemini-models.gemini-5h', label: '5h', scope: 'quota_group', metric: '5h', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models', groupDescription: 'Models within this group: Gemini Flash, Gemini Pro', remainingFraction: frac(gemini5hUsed), window: { seconds: 18000 }, resetAt: iso(reset5h), ...windowUsage(id, reset5h, 18000, isAnyGemini) },
        { key: 'bucket.antigravity-gemini-models.gemini-weekly', label: 'Weekly', scope: 'quota_group', metric: 'weekly', groupKey: 'antigravity-gemini-models', groupLabel: 'Gemini Models', groupDescription: 'Models within this group: Gemini Flash, Gemini Pro', remainingFraction: frac(geminiWeeklyUsed), window: { seconds: 604800 }, resetAt: iso(resetWeekly), ...windowUsage(id, resetWeekly, 604800, isAnyGemini) },
        { key: 'bucket.antigravity-claude-and-gpt-models.3p-5h', label: '5h', scope: 'quota_group', metric: '5h', groupKey: 'antigravity-claude-and-gpt-models', groupLabel: 'Claude and GPT models', groupDescription: 'Models within this group: Claude Opus, Claude Sonnet, GPT-OSS', remainingFraction: 1, window: { seconds: 18000 }, resetAt: iso(reset5h), ...windowUsage(id, reset5h, 18000, isClaudeGpt) },
        { key: 'bucket.antigravity-claude-and-gpt-models.3p-weekly', label: 'Weekly', scope: 'quota_group', metric: 'weekly', groupKey: 'antigravity-claude-and-gpt-models', groupLabel: 'Claude and GPT models', groupDescription: 'Models within this group: Claude Opus, Claude Sonnet, GPT-OSS', remainingFraction: 1, window: { seconds: 604800 }, resetAt: iso(resetWeekly), ...windowUsage(id, resetWeekly, 604800, isClaudeGpt) },
      ]
      return { id, ...(subscription ? { subscription } : {}), quota: rows } satisfies UsageQuotaCheckResponse
    }
    if (definition?.type === 'claude') {
      const rows: UsageQuotaRow[] = isClaudeWeeklyOnly(definition.plan)
        ? [{ key: 'seven_day', label: 'Weekly', scope: 'window', usedPercent: primaryWeekly, window: { seconds: 604800 }, resetAt: iso(resetWeekly), ...windowUsage(id, resetWeekly, 604800) }]
        : [
            { key: 'five_hour', label: '5h', scope: 'window', usedPercent: used5h, window: { seconds: 18000 }, resetAt: iso(reset5h), ...windowUsage(id, reset5h, 18000) },
            { key: 'seven_day', label: 'Weekly', scope: 'window', usedPercent: usedWeekly, window: { seconds: 604800 }, resetAt: iso(resetWeekly), ...windowUsage(id, resetWeekly, 604800) },
          ]
      return { id, ...(subscription ? { subscription } : {}), quota: rows, claudeResetGrants: { eligible: false, atLimit: false, grants: [], availableCount: 0 } } satisfies UsageQuotaCheckResponse
    }
    const weeklyOnlyCodex = definition?.type === 'codex' && isCodexWeeklyOnly(definition.plan)
    const rows: UsageQuotaRow[] = weeklyOnlyCodex
      ? [{ key: 'rate_limit.primary_window', label: 'Weekly', scope: 'window', usedPercent: primaryWeekly, allowed: primaryWeekly < 100, limitReached: primaryWeekly >= 100, window: { seconds: 604800 }, resetAt: iso(resetWeekly), resetAfterSeconds: resetAfterWeekly, ...windowUsage(id, resetWeekly, 604800) }]
      : [
          { key: 'rate_limit.primary_window', label: '5h', scope: 'window', usedPercent: used5h, allowed: used5h < 100, limitReached: used5h >= 100, window: { seconds: 18000 }, resetAt: iso(reset5h), resetAfterSeconds: resetAfter5h, ...windowUsage(id, reset5h, 18000) },
          { key: 'rate_limit.secondary_window', label: 'Weekly', scope: 'window', usedPercent: usedWeekly, allowed: usedWeekly < 100, limitReached: usedWeekly >= 100, window: { seconds: 604800 }, resetAt: iso(resetWeekly), resetAfterSeconds: resetAfterWeekly, ...windowUsage(id, resetWeekly, 604800) },
        ]
    return {
      id,
      ...(subscription ? { subscription } : {}),
      quota: rows,
      ...(definition?.type === 'codex' ? { rateLimitResetCreditsAvailableCount: codexResetCredits.get(id)?.length ?? 0 } : {}),
    } satisfies UsageQuotaCheckResponse
  }
  const inspection = (): UsageQuotaInspectionStatusResponse => {
    const items = [...identities.keys()].map(identity).filter((i): i is UsageIdentity => !!i && !i.is_deleted && !i.disabled && i.auth_type === 1)
    const results: UsageQuotaInspectionResult[] = inspectionComplete ? items.map(i => {
      const def = demoIdentityById.get(i.id)
      if (def?.quotaErrorStatus === 401 || def?.quotaErrorStatus === 402) {
        return {
          auth_index: i.id,
          name: i.displayName || i.name,
          type: i.type,
          file_name: i.file_name,
          status: def.quotaErrorStatus === 401 ? 'unauthorized_401' : 'payment_required_402',
          error: quotaErrorMessage(def.quotaErrorStatus),
          http_status_code: def.quotaErrorStatus,
          refreshed_at: iso(clock()),
        }
      }
      const q = quota(i.id)
      return {
        auth_index: i.id,
        name: i.displayName || i.name,
        type: i.type,
        file_name: i.file_name,
        status: isQuotaLimitReached(q.quota) ? 'limit_reached' : 'normal',
        refreshed_at: iso(clock()),
      }
    }) : []
    const count = (status: UsageQuotaInspectionResult['status']) => results.filter(r => r.status === status).length
    return {
      total: items.length,
      cached: inspectionComplete ? items.length : 0,
      running: false,
      completed: inspectionComplete,
      ...(inspectionComplete ? { completed_at: iso(clock()) } : {}),
      normal: count('normal'),
      limit_reached: count('limit_reached'),
      unauthorized_401: count('unauthorized_401'),
      payment_required_402: count('payment_required_402'),
      unauthorized_401_402: count('unauthorized_401') + count('payment_required_402'),
      other_failed: count('other_failed'),
      unknown: inspectionComplete ? 0 : items.length,
      results,
    } satisfies UsageQuotaInspectionStatusResponse
  }
  type HistoryWindowSpec = {
    window_role: string
    group_key?: string
    group_label?: string
    window_kind: 'five_hour' | 'weekly'
    window_seconds: number
    roleCode: number
    modelFilter?: (model: string) => boolean
    usedPercent: (used: number) => number
  }
  const historySpecs = (id: string): HistoryWindowSpec[] => {
    const definition = demoIdentityById.get(id)
    if (definition?.type === 'antigravity') {
      const isGemini = (model: string) => model.startsWith('gemini-')
      const isClaudeGpt = (model: string) => model.startsWith('claude-') || model.startsWith('gpt-')
      return [
        { window_role: 'gemini_5h', group_key: 'antigravity-gemini-models', group_label: 'Gemini', window_kind: 'five_hour', window_seconds: 18000, roleCode: 1, modelFilter: isGemini, usedPercent: used => used },
        { window_role: 'gemini_weekly', group_key: 'antigravity-gemini-models', group_label: 'Gemini', window_kind: 'weekly', window_seconds: 604800, roleCode: 3, modelFilter: isGemini, usedPercent: secondaryUsed },
        { window_role: 'claude_gpt_5h', group_key: 'antigravity-claude-and-gpt-models', group_label: 'Claude & GPT', window_kind: 'five_hour', window_seconds: 18000, roleCode: 5, modelFilter: isClaudeGpt, usedPercent: () => 0 },
        { window_role: 'claude_gpt_weekly', group_key: 'antigravity-claude-and-gpt-models', group_label: 'Claude & GPT', window_kind: 'weekly', window_seconds: 604800, roleCode: 7, modelFilter: isClaudeGpt, usedPercent: () => 0 },
      ]
    }
    if (definition?.type === 'codex' && isCodexWeeklyOnly(definition.plan)) {
      return [{ window_role: 'primary', window_kind: 'weekly', window_seconds: 604800, roleCode: 1, usedPercent: used => used }]
    }
    if (definition?.type === 'claude' && isClaudeWeeklyOnly(definition.plan)) {
      return [{ window_role: 'secondary', window_kind: 'weekly', window_seconds: 604800, roleCode: 3, usedPercent: used => used }]
    }
    return [
      { window_role: 'primary', window_kind: 'five_hour', window_seconds: 18000, roleCode: 1, usedPercent: used => used },
      { window_role: 'secondary', window_kind: 'weekly', window_seconds: 604800, roleCode: 3, usedPercent: secondaryUsed },
    ]
  }
  // 个位区分同一账号同时重置的窗口角色。跨周期时人工值仍跟随原来的结束时间。
  const cycleId = (roleCode: number, end: number) => end * 10 + roleCode
  const cyclePlan = (id: string, cycle: number): QuotaCyclePlan => {
    const automatic = demoIdentityById.get(id)?.plan ?? null
    const override = cyclePlanOverrides.get(`${id}:${cycle}`)
    return { plan: override ?? automatic, automatic, mixed: false, overridden: override !== undefined }
  }
  const history = (id: string, roleName: string | null): CodexQuotaHistoryResponse => {
    const now = clock()
    const provider = demoIdentityById.get(id)!.type
    const range = { provider, subscription_plan_options: demoPlanOptions.get(provider), generated_at: iso(now), range_start: iso(dayStart(now, -90)) }
    const specs = historySpecs(id).map(spec => ({ ...spec, cycle: quotaWindow(id, spec.window_seconds * 1000, now) }))
    const toWindow = (spec: typeof specs[number]) => ({
      window_role: spec.window_role,
      ...(spec.group_key ? { group_key: spec.group_key } : {}),
      ...(spec.group_label ? { group_label: spec.group_label } : {}),
      window_kind: spec.window_kind,
      window_seconds: spec.window_seconds,
      has_current_cycle: !deletedCycles.has(`${id}:${cycleId(spec.roleCode, spec.cycle.end)}`),
      last_observed_at: iso(now),
    })
    const windows = specs.map(toWindow)
    const selectedSpec = roleName ? (specs.find(w => w.window_role === roleName) ?? null) : (specs[0] ?? null)
    const selected = selectedSpec ? toWindow(selectedSpec) : null
    if (!selectedSpec || !selected) return { ...range, windows, selected_window: null, cycles: [] } satisfies CodexQuotaHistoryResponse
    const width = selectedSpec.window_seconds * 1000
    const cycles = ([0, 1] as const).map(index => {
      const end = selectedSpec.cycle.end - index * width, start = end - width, observedEnd = Math.min(end, now)
      const rows = data.all().filter(e => e.identityId === id && e.time >= start && e.time <= observedEnd && (!selectedSpec.modelFilter || selectedSpec.modelFilter(e.model)))
      const usageOf = (items: DemoEvent[]) => {
        const count = (f: (e: DemoEvent) => number) => items.reduce((n, e) => n + f(e), 0)
        return { requests: items.length, successful_requests: items.filter(e => !e.failed).length, failed_requests: items.filter(e => e.failed).length,
          input_tokens: count(e => e.tokens.input_tokens), output_tokens: count(e => e.tokens.output_tokens), reasoning_tokens: count(e => e.tokens.reasoning_tokens),
          cache_read_tokens: count(e => e.tokens.cache_read_tokens), cache_creation_tokens: count(e => e.tokens.cache_creation_tokens), total_tokens: count(e => e.tokens.total_tokens),
          total_cost_usd: decimal(count(e => e.cost_usd ?? 0)), cost_available: items.every(e => e.cost_available) }
      }
      const timestamps = [...new Set(rows.filter(row => row.tokens.total_tokens > 0).map(row => row.time))]
      // 会话内采用窗口末次模拟用量；仅会话前的历史按流量生成示例百分点。
      const observed = index ? selectedSpec.cycle.previousUsed : selectedSpec.cycle.used
      const consumed = observed === undefined ? (timestamps.length ? 82 : 0) : selectedSpec.usedPercent(observed)
      const observations = Math.min(14, consumed, timestamps.length)
      const steps = Array.from({ length: observations }, () => 1)
      const crossPoints = steps.map((_, i) => i).filter(i => i % 3 !== 0)
      for (let extra = consumed - observations, n = 0; extra > 0 && observations > 0; extra--, n++) {
        // 保留多个单点样本，额外百分点轮流分配给跨点样本。
        steps[crossPoints.length ? crossPoints[n % crossPoints.length] : 0]++
      }
      let fromPercent = 100, previous = start
      const transitions = steps.map((step, i) => {
        const nextIndex = Math.floor((i + 1) * timestamps.length / observations)
        const to = i === steps.length - 1 ? observedEnd : timestamps[nextIndex]
        const from = previous
        const usage = usageOf(rows.filter(e => e.time >= from && (i === steps.length - 1 ? e.time <= to : e.time < to)))
        const transition = { from_remaining_percent: fromPercent, to_remaining_percent: fromPercent - step, percentage_points: step, is_direct: step === 1,
          interval_started_at: iso(from), interval_ended_at: iso(to), usage_ready: true, usage, tokens_per_point: usage.total_tokens / step,
          cost_per_point: usage.total_cost_usd / step, cost_per_point_available: usage.cost_available }
        previous = to
        fromPercent -= step
        return transition
      })
      const cycle = cycleId(selectedSpec.roleCode, end)
      return { id: cycle, subscription_plan: cyclePlan(id, cycle), status: (index ? 'completed' : 'current') as 'current' | 'completed', window_seconds: selected.window_seconds, window_started_at: iso(start), reset_at: iso(end),
        effective_started_at: iso(start), effective_ended_at: iso(observedEnd), first_observed_at: iso(start), last_observed_at: iso(observedEnd), first_remaining_percent: steps.length ? 100 : 100 - consumed, last_remaining_percent: 100 - consumed,
        observation_count: steps.length + 1, usage_ready: true, cost_stale: false, usage: usageOf(rows), transitions }
    }).filter(cycle => !deletedCycles.has(`${id}:${cycle.id}`))
    return { ...range, windows, selected_window: selected, cycles } satisfies CodexQuotaHistoryResponse
  }
  const closeStreams = () => { for (const close of [...streams]) close() }
  const live = (params: URLSearchParams, signal?: AbortSignal | null): Response => {
    const now = clock()
    const currentBounds = data.bounds(params, now)
    const subscribedRange = params.get('range') || '8h'
    const scope = liveScopeKey(params)
    const rawCursors = params.getAll('live_cursor')
    const hasLiveCursor = rawCursors.length > 0
    let decodedCursor: { id: number; anchorMs: number } | null = null
    if (hasLiveCursor) {
      if (rawCursors.length !== 1) return error('invalid live_cursor', 400)
      decodedCursor = decodeLiveCursor(rawCursors[0], scope)
      if (!decodedCursor) return error('invalid live_cursor', 400)
    }
    const formatBounds = (bounds: Bounds) => ({ range_start: iso(bounds.start), range_end: iso(bounds.end), end_exclusive: bounds.exclusive })
    const rangeChanged = (previous: Bounds, next: Bounds) => (
      ((subscribedRange === 'today' || subscribedRange === 'yesterday') && previous.start !== next.start)
      || next.start < previous.start
      || next.end < previous.end
    )
    const sseHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' }
    const encoder = new TextEncoder()
    let timer: ReturnType<typeof setInterval> | undefined, controller: ReadableStreamDefaultController<Uint8Array> | undefined, closed = false
    const cleanup = () => { if (closed) return; closed = true; if (timer) clearInterval(timer); signal?.removeEventListener('abort', cleanup); streams.delete(cleanup); try { controller?.close() } catch { /* 流已由消费方关闭。 */ } }
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
        const send = (event: string, payload: unknown) => { if (!closed) c.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)) }
        let last = 0
        let anchorBounds = currentBounds
        const flushCatchup = (emitHeartbeat: boolean) => {
          const catchup = data.liveCatchup(params, last)
          if (rangeChanged(anchorBounds, catchup.bounds)) {
            send('reset', { code: 'range_changed', reason: 'range_changed' })
            cleanup()
            return
          }
          if (catchup.appended.length > 250) {
            send('reset', { code: 'replay_limit', reason: 'replay_limit' })
            cleanup()
            return
          }
          const nextCursor = hasLiveCursor ? encodeLiveCursor(catchup.newestId, catchup.now, scope) : undefined
          if (catchup.appended.length) {
            for (let offset = 0; offset < catchup.appended.length; offset += 50) {
              const isLastBatch = offset + 50 >= catchup.appended.length
              send('append', {
                ...formatBounds(catchup.bounds),
                events: catchup.appended.slice(offset, offset + 50),
                ...(isLastBatch && nextCursor ? { live_cursor: nextCursor } : {}),
              })
            }
          } else if (hasLiveCursor && catchup.newestId > last && nextCursor) {
            send('checkpoint', { ...formatBounds(catchup.bounds), live_cursor: nextCursor })
          } else if (emitHeartbeat) {
            send('heartbeat', { ...formatBounds(catchup.bounds), busy: false, total_count: catchup.totalCount })
          }
          last = catchup.newestId
          anchorBounds = catchup.bounds
        }

        if (hasLiveCursor && decodedCursor) {
          if (decodedCursor.anchorMs > now || now - decodedCursor.anchorMs > LIVE_MAX_CURSOR_AGE_MS) {
            send('reset', { code: 'stale_cursor', reason: 'stale_cursor' })
            cleanup()
            return
          }
          const oldBounds = data.bounds(params, decodedCursor.anchorMs)
          if (rangeChanged(oldBounds, currentBounds)) {
            send('reset', { code: 'range_changed', reason: 'range_changed' })
            cleanup()
            return
          }
          last = decodedCursor.id
          anchorBounds = oldBounds
          // 增量流在任何追赶前先发 ready 握手帧，对齐 #741 协议。
          send('ready', formatBounds(oldBounds))
          flushCatchup(false)
          if (closed) return
        } else {
          const { page: initial, lastId, bounds: initialBounds, now: snapshotNow } = data.liveSnapshot(params)
          last = lastId
          anchorBounds = initialBounds
          send('snapshot', { ...initial, ...formatBounds(initialBounds), snapshot_at: iso(snapshotNow) })
        }

        timer = setInterval(() => flushCatchup(true), 5000)
        streams.add(cleanup)
        signal?.addEventListener('abort', cleanup, { once: true })
        if (signal?.aborted) cleanup()
      },
      cancel: cleanup,
    })
    return new Response(stream, { headers: sseHeaders })
  }
  const logout = () => { role = null; viewerKeyId = null; closeStreams() }
  const request = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const signal = init.signal ?? (input instanceof Request ? input.signal : undefined)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const url = new URL(input instanceof Request ? input.url : String(input), typeof location === 'undefined' ? 'http://demo.local/' : location.href)
    const prefix = '/api/v1', at = url.pathname.indexOf(prefix + '/')
    if (at < 0) return error('Unsupported demo endpoint', 501)
    const path = url.pathname.slice(at + prefix.length), method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(), p = url.searchParams
    let body: Record<string, unknown> = {}
    if (typeof init.body === 'string') { try { body = JSON.parse(init.body) as Record<string, unknown> } catch { return error('Invalid JSON', 400) } }
    if (path === '/startup/status' && method === 'GET') return json({ phase: 'ready', message: '', progress: null } satisfies StartupStatus)
    if (path === '/auth/session' && method === 'GET') {
      if (!role) return json({ authenticated: false, oidc_login_enabled: false } satisfies AuthSessionResponse)
      const boundKey = role === 'api_key_viewer' && viewerKeyId ? keyItem(viewerKeyId) : null
      return json({
        authenticated: true,
        role,
        oidc_login_enabled: false,
        ranking_enabled: true,
        ...(boundKey ? { api_key: { id: boundKey.id, display_key: boundKey.displayKey, alias: boundKey.keyAlias, has_credentials: !!accessFor(boundKey.id).identityIds.length } } : {}),
      } satisfies AuthSessionResponse)
    }
    if (path === '/auth/login' && method === 'POST') {
      if (body.password !== DEMO_PASSWORD) return error('Invalid password', 401)
      // 与正式 Keeper 一致：每次密码登录都是新会话，别名清空、登录时间取当前时刻。
      role = 'admin'; viewerKeyId = null; sessionAlias = ''; sessionLoginAt = clock()
      return json({})
    }
    if (path === '/auth/api-key-login' && method === 'POST') {
      const provided = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
      const matchedId = [...keyAliases.keys()].find(id => apiKeySecret(id) === provided)
      if (!matchedId) return error('Invalid API key', 401)
      role = 'api_key_viewer'; viewerKeyId = matchedId; return json({})
    }
    if (path === '/auth/logout' && method === 'POST') { logout(); return json({}) }
    if (!role) return error('Authentication required', 401)
    advanceQuotaRefresh()
    if (path === '/version' && method === 'GET') return json({ version, updateCheckEnabled: false } satisfies VersionResponse)
    if (path === '/status' && method === 'GET') return json({ running: true, sync_running: true, timezone: DEMO_TIMEZONE, cpa_request_log_access_enabled: false } satisfies StatusResponse)
    // 榜单、洞察与头像目录同时向管理员和 API Key 访客开放（对齐 internal/api/ranking.go）。
    if (path === '/ranking/insights/models' && method === 'GET') return ranking.insights(p.get('granularity') ?? 'day', p.get('refresh') === '1', signal)
    const leaderboardMatch = /^\/ranking\/leaderboards\/([^/]+)\/([^/]+)$/.exec(path)
    if (leaderboardMatch && method === 'GET') {
      return ranking.leaderboard(decodeURIComponent(leaderboardMatch[1]), decodeURIComponent(leaderboardMatch[2]), p.get('refresh') === '1', signal)
    }
    if (path === '/ranking/avatars/catalog' && method === 'GET') return ranking.catalog(signal)
    if (path.startsWith('/ranking/avatars/') && method === 'GET') return ranking.image(path.slice('/ranking/avatars/'.length), signal)
    const keyOnly = role === 'api_key_viewer'
    if (keyOnly && !path.startsWith('/key-')) return error('Forbidden', 403)
    if (!keyOnly && path.startsWith('/key-')) return error('Forbidden', 403)
    if (path === '/ranking/status' && method === 'GET') return json(demoRankingStatus())
    const viewerScope = keyOnly ? (viewerKeyId ?? 'key-1') : false
    const { identityIds: shared, canViewDetail, canRefreshQuota } = accessFor(viewerScope || '')
    if (path.startsWith('/key-credentials/') && !shared.length) return error('Forbidden', 403)
    try {
      if (method === 'GET' && (path === '/usage/overview' || path === '/key-overview')) return json(data.overview(p, viewerScope))
      if (method === 'GET' && (path === '/usage/overview/comparisons' || path === '/key-overview/comparisons')) return json(data.comparisons(p, viewerScope))
      if (method === 'GET' && (path === '/usage/overview/realtime' || path === '/key-overview/realtime')) return json(data.realtime(p, viewerScope))
      if (method === 'GET' && (path === '/usage/activity' || path === '/key-activity')) return json(data.activity(p, viewerScope))
      if (method === 'GET' && (path === '/usage/analysis' || path === '/key-analysis')) return json(data.analysis(p, viewerScope))
      if (method === 'GET' && (path === '/usage/analysis/latency' || path === '/key-analysis/latency')) return json(data.latency(data.query(p, viewerScope)))
      if (method === 'GET' && path === '/usage/analysis/subscription-quotas') {
        // 用空结果演示尚未积累订阅周期结算数据的场景。
        return json({ generated_at: iso(clock()), timezone: DEMO_TIMEZONE, items: [] } satisfies SubscriptionQuotaAnalysisResponse)
      }
      if (method === 'GET' && path === '/usage/events') return json(data.page(p))
      if (method === 'GET' && path === '/usage/sessions') {
        // 演示请求没有会话 ID，按正式接口的规则不参与会话汇总。
        return json({ sessions: [], total_count: 0, has_more: false, data_time: iso(clock()) } satisfies UsageSessionsResponse)
      }
      if (method === 'GET' && path === '/usage/events/live') return live(p, signal)
      if (method === 'GET' && path === '/usage/events/filters/models') return json({ models: distinct(data.all().map(e => e.model)).sort() } satisfies UsageEventModelFilterOptionsResponse)
      if (method === 'GET' && path === '/usage/events/filters/sources') {
        const sources = [...identities.keys()]
          .map(identity)
          .filter((i): i is UsageIdentity => !!i && !i.is_deleted && i.total_requests > 0)
          .map(i => ({ value: i.id, label: i.displayName || i.id, displayName: i.displayName || i.id }))
        return json({ sources } satisfies UsageEventSourceFilterOptionsResponse)
      }
      if (method === 'GET' && path === '/usage/identities') return json({ identities: [...identities.keys()].map(identity).filter((i): i is UsageIdentity => !!i && !i.is_deleted) } satisfies UsageIdentitiesResponse)
      if (method === 'GET' && (path === '/usage/identities/page' || path === '/key-credentials/page')) {
        let rows = [...identities.keys()].map(identity).filter((i): i is UsageIdentity => !!i && !i.is_deleted)
        if (keyOnly) rows = rows.filter(i => shared.includes(i.id))
        else if (p.get('auth_type')) rows = rows.filter(i => String(i.auth_type) === p.get('auth_type'))
        if (p.get('active_only') === 'true') rows = rows.filter(i => !i.disabled)
        const counts = [...new Set(rows.map(i => i.type))].map(type => ({ type, count: rows.filter(i => i.type === type).length }))
        if (p.getAll('type').length) rows = rows.filter(i => p.getAll('type').includes(i.type))
        const sort = p.get('sort')
        if (keyOnly) {
          rows.sort((a, b) => (b.priority ?? -Infinity) - (a.priority ?? -Infinity) ||
            (a.file_name ?? '').localeCompare(b.file_name ?? '') || a.id.localeCompare(b.id))
        } else if (sort === 'subscription_period_end' && p.get('auth_type') === '1') {
          rows.sort(compareDemoSubscriptionExpiry)
        } else {
          rows.sort((a, b) => sort === 'total_requests' ? b.total_requests - a.total_requests : sort === 'total_tokens' ? b.total_tokens - a.total_tokens : sort === 'last_used_at' ? (b.last_used_at || '').localeCompare(a.last_used_at || '') : (b.priority || 0) - (a.priority || 0))
        }
        const page = Math.max(1, Number(p.get('page')) || 1), size = Math.max(1, Math.min(200, Number(p.get('page_size')) || 50))
        const result = { identities: rows.slice((page - 1) * size, page * size), total_count: rows.length, page, page_size: size, total_pages: Math.ceil(rows.length / size), type_counts: counts } satisfies UsageIdentitiesPageResponse
        if (!keyOnly) return json(result)
        return json({ ...result, canViewDetail, canRefreshQuota, timezone: DEMO_TIMEZONE, identities: result.identities.map(({ id, identity, type, provider, auth_type, auth_type_name, alias, priority, disabled, plugin_quota_supported, quota_refresh_supported, credential_health, period_stats, total_requests, success_count, failure_count, input_tokens, cache_read_tokens, total_tokens, last_used_at }) => ({
          id, identity, type, provider, auth_type, auth_type_name, name: alias || `***${id.slice(-4)}`, displayName: alias || `***${id.slice(-4)}`, priority, disabled, plugin_quota_supported, quota_refresh_supported, credential_health, period_stats, total_requests, success_count, failure_count, input_tokens, cache_read_tokens, total_tokens, last_used_at,
        })) })
      }
      const detail = method === 'GET' && keyOnly ? /^\/key-credentials\/([^/]+)(?:\/(errors|models|quota-history|requests))?$/.exec(path) : null
      if (detail) {
        if (!canViewDetail) return error('Forbidden', 403)
        const id = decodeURIComponent(detail[1])
        if (!shared.includes(id) || !activeIdentity(id)) return error('Not found', 404)
        if (!detail[2]) return json({ ...identity(id), file_path: undefined, note: undefined, last_aggregated_usage_event_id: undefined })
        if (detail[2] === 'quota-history') return json(history(id, p.get('window_role')))
        if (detail[2] === 'requests') {
          const params = new URLSearchParams({ source: id, auth_type: 'oauth', cursor_mode: 'true', page_size: p.get('page_size') || '50' })
          if (p.get('cursor')) params.set('cursor', p.get('cursor')!)
          return json(data.page(params))
        }
      }
      const identityMatch = detail ?? /^\/usage\/identities\/([^/]+)(?:\/(errors|models|stats\/reset|subscription-billing(?:\/(?:renew|undo))?))?$/.exec(path)
      if (identityMatch) {
        const id = decodeURIComponent(identityMatch[1]), found = activeIdentity(id)
        if (!found) return error('Identity not found', 404)
        const { state, definition } = found
        const action = identityMatch[2]
        if (action?.startsWith('subscription-billing')) {
          if (definition.authType !== 1) return json({ error: 'Subscription billing is only available for credentials', code: 'subscription_billing_unsupported' }, 409)
          return handleDemoSubscriptionBilling(state, method, action, body, clock(), () => identity(id)!)
        }
        if (identityMatch[2] === 'models' && method === 'GET') {
          const rangeParam = (p.get('range') ?? '').trim() || '7d'
          if (rangeParam !== 'today' && rangeParam !== '7d' && rangeParam !== '30d') {
            return error('range must be today, 7d, or 30d', 400)
          }
          return json(data.identityModels(id, rangeParam))
        }
        if (identityMatch[2] === 'errors' && method === 'GET') {
          const errors = data.all().filter(e => e.identityId === id && e.failed).slice().reverse()
          const cursor = p.get('cursor'), index = cursor ? errors.findIndex(e => e.id === cursor) : -1
          if (cursor && index < 0) return error('Invalid cursor', 400)
          const size = Math.max(1, Math.min(100, Number(p.get('page_size')) || 50)), offset = index + 1, page = errors.slice(offset, offset + size)
          const has_more = offset + size < errors.length
          const isAuthErr = definition.quotaErrorStatus === 401 || definition.quotaErrorStatus === 402
          return json({
            events: page.map(e => ({
              id: e.id,
              timestamp: e.timestamp,
              provider: definition.provider,
              model: e.model,
              status_code: definition.quotaErrorStatus ?? 429,
              body_summary: definition.quotaErrorStatus ? quotaErrorMessage(definition.quotaErrorStatus) : 'Simulated rate limit',
              body_truncated: false,
              retryable: !isAuthErr,
            })),
            has_more,
            ...(has_more ? { next_cursor: page.at(-1)!.id } : {}),
          } satisfies ErrorEventsResponse)
        }
        if (identityMatch[2] === 'stats/reset' && method === 'POST') { state.resetAt = clock(); return json(identity(id)!) }
        if (!identityMatch[2] && method === 'PATCH') { state.alias = typeof body.alias === 'string' ? body.alias : null; data.setIdentityAlias(id, state.alias); return json(identity(id)!) }
        if (!identityMatch[2] && method === 'GET') return json(identity(id)!)
      }
      if (method === 'GET' && path === '/usage/api-keys/options') {
        const scope = p.get('scope')
        if (!scope && !p.has('range')) return json({ options: [...keyAliases.keys()].map(id => ({ id, label: keyItem(id).label })) } satisfies CpaApiKeyOptionsResponse)
        const rows = scope === 'realtime' ? data.all().filter(e => e.time >= clock() - (parseInt(p.get('window') || '15') || 15) * 60000) : data.query(p)
        const ids = new Set(rows.map(e => e.keyId)); return json({ options: [...keyAliases.keys()].filter(id => ids.has(id)).map(id => ({ id, label: keyItem(id).label })) } satisfies CpaApiKeyOptionsResponse)
      }
      if (method === 'GET' && path === '/usage/api-keys') return json({ items: [...keyAliases.keys()].map(id => keyItem(id)) } satisfies CpaApiKeysResponse)
      if (method === 'GET' && path === '/usage/api-keys/settings') return json({ items: [...keyAliases.keys()].map(id => {
        const { identityIds, ...permissions } = accessFor(id)
        return { ...keyItem(id), ...permissions, apiKey: apiKeySecret(id), credentialCount: identityIds.length,
          credentialTypes: distinct(identityIds.map(key => demoIdentityById.get(key)!.type)) }
      }), hideApiKeyPlaintext: false } satisfies CpaApiKeySettingsResponse)
      const accessMatch = /^\/usage\/api-keys\/([^/]+)\/credential-access$/.exec(path)
      if (accessMatch) {
        const key = decodeURIComponent(accessMatch[1])
        if (!keyAliases.has(key)) return error('Key not found', 404)
        const access = accessFor(key)
        const options = [...identities.keys()].map(identity).filter((row): row is UsageIdentity => !!row && row.auth_type === 1 && !row.is_deleted)
          .map(row => ({ id: row.id, name: row.name, type: row.type, displayName: row.displayName, fileName: row.file_name, disabled: row.disabled }))
        if (method === 'GET') return json({ access, options })
        if (method === 'PUT') {
          const next = body.access as typeof access
          if (!Array.isArray(next?.identityIds) || next.identityIds.some(id => !options.some(o => o.id === id))) return error('Invalid selection', 400)
          const accounts = body.expectedAccounts as Record<string, { name: string }> | undefined
          if (JSON.stringify(body.expected) !== JSON.stringify(access) || next.identityIds.some(id =>
            !access.identityIds.includes(id) && accounts?.[id]?.name !== options.find(o => o.id === id)?.name)) return error('Access changed', 409)
          if (typeof next.canViewDetail !== 'boolean' || typeof next.canRefreshQuota !== 'boolean') return error('Invalid access', 400)
          if (next.identityIds.length) grants.set(key, next)
          else grants.delete(key)
          return new Response(null, { status: 204 })
        }
      }
      const keyMatch = /^\/usage\/api-keys\/([^/]+)$/.exec(path)
      if (keyMatch && method === 'PATCH') { const id = decodeURIComponent(keyMatch[1]); if (!keyAliases.has(id)) return error('Key not found', 404); const alias = String(body.keyAlias || ''); keyAliases.set(id, alias); data.setKeyAlias(id, alias); return json(keyItem(id) satisfies CpaApiKeyDisplayItem) }
      if (path === '/auth/sessions' && method === 'GET') return json({ items: [{ id: 'demo-session', kind: 'admin', role: 'admin', source: 'standard', current: true, alias: sessionAlias, loginAt: iso(sessionLoginAt), lastSeenAt: iso(clock()), expiresAt: iso(clock() + 86400000) }] } satisfies AuthManagedSessionsResponse)
      if (path === '/auth/sessions/demo-session' && method === 'PATCH') { sessionAlias = String(body.alias || ''); return json({ id: 'demo-session', kind: 'admin', role: 'admin', source: 'standard', current: true, alias: sessionAlias } satisfies AuthManagedSessionItem) }
      if (path === '/auth/sessions/demo-session' && method === 'DELETE') { logout(); return json({}) }
      if (path === '/credentials/status' && method === 'PATCH') {
        const names = Array.isArray(body.names) ? body.names.map(String).filter(Boolean) : []
        if (!names.length || typeof body.disabled !== 'boolean') return error('names and disabled are required', 400)
        let affected = 0
        for (const name of names) {
          const id = name.replace(/\.json$/, ''), found = activeIdentity(id)
          if (found && found.definition.authType === 1) {
            found.state.disabled = body.disabled
            data.setIdentityDisabled(id, found.state.disabled)
            affected++
          }
        }
        return json({ names, affected } satisfies CredentialsManagementResponse)
      }
      if (path === '/credentials' && method === 'DELETE') {
        const names = Array.isArray(body.names) ? body.names.map(String).filter(Boolean) : []
        if (!names.length) return error('names are required', 400)
        let affected = 0
        for (const name of names) {
          const id = name.replace(/\.json$/, ''), found = activeIdentity(id)
          if (found && found.definition.authType === 1) {
            found.state.deleted = true
            for (const [key, access] of grants) {
              access.identityIds = access.identityIds.filter(id => id !== found.definition.id)
              if (!access.identityIds.length) grants.delete(key)
            }
            data.markIdentityDeleted(id)
            affected++
          }
        }
        return json({ names, affected } satisfies CredentialsManagementResponse)
      }
      const credentialMatch = /^\/(credentials|ai-providers)\/([^/]+)\/(status|priority)$/.exec(path)
      if (credentialMatch && method === 'PATCH') {
        const targetKind = credentialMatch[1], id = decodeURIComponent(credentialMatch[2]), found = activeIdentity(id)
        const expectedAuthType = targetKind === 'credentials' ? 1 : 2
        if (!found || found.definition.authType !== expectedAuthType) return error('Identity not found', 404)
        if (credentialMatch[3] === 'status') {
          if (targetKind === 'ai-providers' && !AI_PROVIDER_STATUS_SUPPORTED_TYPES.has(found.definition.type.toLowerCase())) {
            return error('credential status is not supported', 409)
          }
          if (typeof body.disabled !== 'boolean') return error('disabled is required', 400)
          found.state.disabled = body.disabled
          data.setIdentityDisabled(id, found.state.disabled)
          return json({ auth_index: id, disabled: found.state.disabled } satisfies CredentialStatusResponse)
        }
        if (targetKind === 'ai-providers' && !AI_PROVIDER_PRIORITY_SUPPORTED_TYPES.has(found.definition.type.toLowerCase())) {
          return error('credential priority is not supported', 409)
        }
        if (typeof body.priority !== 'number' || !Number.isSafeInteger(body.priority)) return error('priority must be a safe integer', 400)
        found.state.priority = body.priority
        return json({ auth_index: id, priority: found.state.priority } satisfies CredentialPriorityResponse)
      }
      if ((path === '/quota/cache' || path === '/key-credentials/quota/cache') && method === 'POST') {
        const ids = Array.isArray(body.auth_indexes) ? distinct(body.auth_indexes.map(String).map(v => v.trim()).filter(Boolean)) : []
        if (!ids.length) return error('auth_indexes are required', 400)
        if (keyOnly && ids.some(id => !shared.includes(id))) return error('Not found', 404)
        const items: UsageQuotaCacheItem[] = []
        for (const id of ids) {
          const found = activeIdentity(id)
          if (!found || found.definition.authType !== 1) continue
          if (found.definition.quotaErrorStatus) {
            items.push({ auth_index: id, file_name: `${id}.json`, status: 'failed', error: quotaErrorMessage(found.definition.quotaErrorStatus), http_status_code: found.definition.quotaErrorStatus, refreshed_at: iso(clock()), expires_at: iso(clock() + 3600000) })
          } else {
            items.push({ auth_index: id, file_name: `${id}.json`, status: 'completed', quota: quota(id), refreshed_at: iso(clock()), expires_at: iso(clock() + 3600000) })
          }
        }
        if (keyOnly) return json({ items: items.map(({ auth_index, quota, status }) => ({ auth_index, status, quota: quota && { id: auth_index, quota: quota.quota } })) })
        return json({ items } satisfies UsageQuotaCacheResponse)
      }
      if ((path === '/quota/refresh' || path === '/key-credentials/quota/refresh') && method === 'POST') {
        const rawIds = Array.isArray(body.auth_indexes) ? body.auth_indexes.map(String) : []
        if (keyOnly && !canRefreshQuota) return error('Forbidden', 403)
        if (keyOnly && rawIds.length !== 1) return error('Select one credential', 400)
        if (keyOnly && !shared.includes(rawIds[0])) return error('Not found', 404)
        if (keyOnly && identity(rawIds[0])?.plugin_quota_supported === false) return error('Invalid target', 400)
        if (!rawIds.length) return error('auth_indexes are required', 400)
        const seen = new Set<string>(), tasks: Array<{ authIndex: string }> = [], rejected: UsageQuotaRefreshRejectedAuthIndex[] = []
        for (const raw of rawIds) {
          const id = raw.trim()
          if (!id) { rejected.push({ authIndex: id, error: 'invalid' }); continue }
          if (seen.has(id)) { rejected.push({ authIndex: id, error: 'duplicate_request' }); continue }
          seen.add(id)
          const found = activeIdentity(id)
          if (!found) { rejected.push({ authIndex: id, error: 'not_found' }); continue }
          if (found.definition.authType !== 1) { rejected.push({ authIndex: id, error: 'not_credential' }); continue }
          if (!found.state.disabled && !found.definition.quotaErrorStatus) {
            refreshQuota(id, clock())
          }
          tasks.push({ authIndex: id })
        }
        return json({ tasks, rejected, accepted: tasks.length, skipped: rejected.length, limit: Math.max(100, rawIds.length) } satisfies UsageQuotaRefreshResponse)
      }
      if (path === '/quota/inspection' && method === 'POST') { inspectionComplete = true; return json(inspection()) }
      if (path === '/quota/inspection' && method === 'GET') return json(inspection())
      if (path === '/quota/reset' && method === 'POST') {
        const id = String(body.auth_index || '').trim()
        if (!id) return error('auth_index is required', 400)
        const found = activeIdentity(id)
        if (!found || found.definition.authType !== 1) return error('Identity not found', 404)
        if (found.definition.type !== 'codex') return error('quota_reset_failed', 400)
        const creditId = body.credit_id
        if (creditId != null && (typeof creditId !== 'string' || !creditId.trim() || body.grant_id || body.organization_id)) {
          return error('quota_reset_failed', 400)
        }
        const credits = codexResetCredits.get(id) ?? []
        const creditIndex = creditId == null ? 0 : credits.findIndex(credit => credit.id === creditId)
        if (creditIndex < 0) return json({ authIndex: id, code: 'no_credit' } satisfies UsageQuotaResetResponse)
        if (!credits.length) return error('quota_reset_failed', 400)
        credits.splice(creditIndex, 1)
        const now = clock()
        quotaWindow(id, fiveHours, now).used = 0
        quotaWindow(id, week, now).used = 0
        return json({ authIndex: id, code: 'reset', windowsReset: isCodexWeeklyOnly(found.definition.plan) ? 1 : 2 } satisfies UsageQuotaResetResponse)
      }
      const viewerTask = /^\/key-credentials\/quota\/refresh\/([^/]+)$/.exec(path)
      if (viewerTask && method === 'GET') {
        if (!canRefreshQuota) return error('Forbidden', 403)
        const id = decodeURIComponent(viewerTask[1])
        if (!shared.includes(id)) return error('Not found', 404)
        if (activeIdentity(id)?.definition.quotaErrorStatus) return json({ authIndex: id, status: 'failed' })
        return json({ authIndex: id, status: 'completed', quota: { id, quota: quota(id).quota } })
      }
      const quotaMatch = /^\/quota\/(refresh|history|reset-credits|claude-reset-grants)\/([^/]+)(?:\/cycles\/(\d+)(\/subscription-plan)?)?$/.exec(path)
      if (quotaMatch) {
        const id = decodeURIComponent(quotaMatch[2]), found = activeIdentity(id)
        if (!found || found.definition.authType !== 1) return error('Identity not found', 404)
        const { definition } = found
        if (quotaMatch[1] === 'refresh' && method === 'GET') {
          if (definition.quotaErrorStatus) {
            return json({ authIndex: id, file_name: `${id}.json`, status: 'failed', error: quotaErrorMessage(definition.quotaErrorStatus), http_status_code: definition.quotaErrorStatus, refreshed_at: iso(clock()), expiresAt: iso(clock() + 3600000) } satisfies UsageQuotaRefreshTaskResponse)
          }
          return json({ authIndex: id, file_name: `${id}.json`, status: 'completed', quota: quota(id), refreshed_at: iso(clock()), expiresAt: iso(clock() + 3600000) } satisfies UsageQuotaRefreshTaskResponse)
        }
        if (quotaMatch[1] === 'reset-credits' && method === 'GET') {
          if (definition.type !== 'codex') return error('quota_reset_credits_failed', 400)
          const credits = codexResetCredits.get(id) ?? []
          return json({ authIndex: id, availableCount: credits.length, credits } satisfies UsageQuotaResetCreditsResponse)
        }
        if (quotaMatch[1] === 'claude-reset-grants' && method === 'GET') {
          if (definition.type !== 'claude') return error('quota_reset_credits_failed', 400)
          return json({ authIndex: id, status: { eligible: false, atLimit: false, grants: [], availableCount: 0 } } satisfies ClaudeResetGrantsResponse)
        }
        if (quotaMatch[1] === 'history') {
          if (definition.type !== 'codex' && definition.type !== 'claude' && definition.type !== 'antigravity') return error('quota history request is invalid', 400)
          if (quotaMatch[4]) {
            if (method !== 'PUT') return error('Method not allowed', 405)
            const cycle = Number(quotaMatch[3])
            const plan = body?.plan
            if (!Number.isSafeInteger(cycle) || cycle <= 0 || !body || Object.keys(body).length !== 1 ||
              (plan !== null && (typeof plan !== 'string' || !demoPlanOptions.get(definition.type)?.includes(plan)))) {
              return error('invalid quota cycle plan', 400)
            }
            const key = `${id}:${cycle}`, now = clock()
            const exists = historySpecs(id).some(spec => {
              const width = spec.window_seconds * 1000
              const { end } = quotaWindow(id, width, now)
              return cycle === cycleId(spec.roleCode, end) || cycle === cycleId(spec.roleCode, end - width)
            })
            if (!exists || deletedCycles.has(key)) return error('quota cycle not found', 404)
            if (plan === null) cyclePlanOverrides.delete(key)
            else cyclePlanOverrides.set(key, plan)
            return json(cyclePlan(id, cycle))
          }
          if (method === 'DELETE' && quotaMatch[3]) {
            const cycleId = Number(quotaMatch[3])
            if (!Number.isSafeInteger(cycleId) || cycleId <= 0) return error('auth_index and positive cycle_id are required', 400)
            deletedCycles.add(`${id}:${cycleId}`)
            cyclePlanOverrides.delete(`${id}:${cycleId}`)
            return json({})
          }
          if (method === 'GET') {
            const requestedRole = p.get('window_role')?.trim().toLowerCase() ?? null
            const allowedRoles = definition.type === 'antigravity'
              ? ['gemini_5h', 'gemini_weekly', 'claude_gpt_5h', 'claude_gpt_weekly']
              : ['primary', 'secondary']
            if (requestedRole !== null && !allowedRoles.includes(requestedRole)) {
              return error('invalid window_role', 400)
            }
            return json(history(id, requestedRole))
          }
        }
      }
      if (path === '/quota/auto-refresh/settings' && method === 'GET') return json(autoRefresh satisfies QuotaAutoRefreshSettings)
      if (path === '/quota/auto-refresh/settings' && method === 'PUT') {
        const settings = body as unknown as QuotaAutoRefreshSettings, schedule = settings.schedule
        if (typeof settings.enabled !== 'boolean' || (settings.enabled && (!schedule || !['minute', 'hour', 'day', 'week'].includes(schedule.unit) || !Number.isSafeInteger(schedule.value) || schedule.value < 1))) return error('Invalid auto-refresh schedule', 400)
        autoRefresh = settings
        if (settings.enabled && schedule) autoDueAt = firstRefreshDue(schedule, clock())
        return json(autoRefresh satisfies QuotaAutoRefreshSettings)
      }
      if (path === '/update/check' && method === 'GET') return json({ currentVersion: version, latestVersion: version, updateAvailable: false, canCompare: true, message: '' } satisfies UpdateCheckResponse)
      if (path === '/models' && method === 'GET') return json({ object: 'list', data: distinct(original.map(e => e.model)).map(id => ({ id, object: 'model', owned_by: 'demo' })) } satisfies { object: string; data: AvailableModel[] })
      if (path === '/pricing/models' && method === 'GET') return json({ models: [...prices.values()], config_revision: revision } satisfies PricingModelsResponse)
      if (path === '/pricing/model-options' && method === 'GET') return json({ models: distinct(data.all().filter(e => !e.failed).map(e => e.model)).sort() } satisfies PricingModelOptionsResponse)
      if (path === '/pricing/models' && method === 'PUT') {
        const config = body as unknown as ModelPricingConfig
        if (!config.model || !validPrices(config.base_prices) || !Array.isArray(config.branches) || !Array.isArray(config.conditional_multipliers)) return error('Invalid pricing model', 400)
        for (const [index, rule] of config.conditional_multipliers.entries()) {
          const invalid = (field: string, code: string) => json({ code: 'invalid_pricing', message: 'Invalid model pricing',
            fields: [{ path: `conditional_multipliers[${index}].${field}`, code }] } satisfies PricingErrorResponse, 400)
          const key = typeof rule?.key === 'string' ? rule.key.trim().toLowerCase() : ''
          if (!pricingRuleFields.has(key)) return invalid('key', rule?.key == null ? 'required' : 'invalid')
          if (rule.value != null && typeof rule.value !== 'string') return invalid('value', 'invalid')
          const value = rule.value?.trim()
          if (!value) return invalid('value', 'required')
          if (!Number.isFinite(rule.multiplier) || rule.multiplier < 0) return invalid('multiplier', rule.multiplier == null ? 'required' : 'invalid')
          config.conditional_multipliers[index] = { key, value, multiplier: rule.multiplier }
        }
        prices.set(config.model, config)
        return json({ model: config.model, config_revision: ++revision } satisfies SavePricingModelResponse)
      }
      if (path === '/pricing/models' && method === 'DELETE') { const model = p.get('model') || ''; if (!prices.delete(model)) return error('Model not found', 404); return json({ config_revision: ++revision } satisfies DeletePricingModelResponse) }
      if (path === '/pricing/recalculations/options' && method === 'GET') {
        const { earliest, latest } = recalculationBounds(clock())
        return json({ timezone: DEMO_TIMEZONE, earliest_start: iso(earliest), latest_start: iso(latest), step_seconds: 3600, max_days: 30, config_revision: revision } satisfies PricingRecalculationOptions)
      }
      if (path === '/pricing/recalculations/current' && method === 'GET') return json(task satisfies PricingRecalculationTask | null)
      if (path === '/pricing/recalculations' && method === 'POST') {
        const rawStart = body.start_at
        if (rawStart == null) return json({ code: 'invalid_request', message: 'Start hour is required', fields: [{ path: 'start_at', code: 'required' }] } satisfies PricingErrorResponse, 400)
        const start = typeof rawStart === 'string' ? Date.parse(rawStart) : NaN
        if (!Number.isFinite(start)) return json({ code: 'invalid_request', message: 'Invalid pricing recalculation request' } satisfies PricingErrorResponse, 400)
        const { earliest, latest } = recalculationBounds(clock())
        // Date.parse 截断毫秒之后的小数，仍需拒绝这些非整点。
        if (start % hour !== 0 || /\.\d*[1-9]/.test(String(rawStart)) || start < earliest || start > latest) {
          return json({ code: 'invalid_request', message: 'Invalid pricing recalculation start', fields: [{ path: 'start_at', code: 'invalid' }] } satisfies PricingErrorResponse, 400)
        }
        if (Number(body.config_revision) !== revision) {
          return json({
            error: 'Pricing configuration changed',
            code: 'pricing_changed',
            message: 'Pricing configuration changed',
            fields: [{ path: 'config_revision', code: 'invalid' }],
          } satisfies PricingErrorResponse & { error: string }, 409)
        }
        const rows = data.all().filter(e => e.time >= start)
        for (const row of rows) { const config = prices.get(row.model); if (!config) { row.cost_available = !row.tokens.input_tokens && !row.tokens.output_tokens && !row.tokens.cache_read_tokens && !row.tokens.cache_creation_tokens; row.cost_usd = 0; continue }
          row.cost_usd = priceEvent(row, config)
          row.cost_available = true }
        task = { task_id: `demo-recalculation-${++taskSeq}`, status: 'completed', stage: 'finalizing', start_at: iso(start), end_at: iso(clock()), config_revision: revision, processed_count: rows.length, total_count: rows.length, updated_at: iso(clock()), error: null }
        return json({ started: true, task } satisfies StartPricingRecalculationResponse)
      }
      if (path === '/pricing/sync/fetch' && method === 'GET') {
        // 模拟来源快照与本地配置独立，不进行真实第三方请求。
        const source = p.get('source'); if (source !== 'models-dev' && source !== 'litellm') return error('Invalid source', 400)
        const factor = source === 'models-dev' ? 1.1 : 0.9
        return json({ source, matches: models.map((model, i) => {
          const snapshot = defaultPrice(model, i), multiplier = model === DEEPSEEK_FLASH ? 1 : factor, base = snapshot.base_prices
          return { model, matched_model: model, provider: 'demo', pricing_style: snapshot.pricing_style,
            base_prices: { input: decimal(base.input * multiplier), output: decimal(base.output * multiplier), cache_read: decimal(base.cache_read * multiplier), cache_write: decimal(base.cache_write * multiplier) } }
        }), unmatched_models: [] } satisfies PricingSyncFetchResponse)
      }
      if (path === '/pricing/sync/apply' && method === 'POST') {
        if (!Array.isArray(body.items)) return error('Invalid pricing data', 400)
        const entries = body.items as Array<Partial<ModelPricingConfig>>
        if (entries.some(entry => !entry || !entry.model || !validPrices(entry.base_prices) || !entry.pricing_style)) return error('Invalid pricing data', 400)
        for (const entry of entries) {
          const model = entry.model!, old = prices.get(model)
          const base = entry.base_prices!
          prices.set(model, { model, model_multiplier: old?.model_multiplier ?? 1, conditional_multipliers: old?.conditional_multipliers ?? [],
            branches: old?.branches ?? (model === DEEPSEEK_FLASH ? defaultPrice(model, models.indexOf(model)).branches : []),
            base_prices: { input: decimal(base.input), output: decimal(base.output), cache_read: decimal(base.cache_read), cache_write: decimal(base.cache_write) },
            pricing_style: old?.pricing_style ?? entry.pricing_style! })
        }
        return json({ models: [...prices.values()], config_revision: ++revision } satisfies PricingSyncApplyResponse)
      }
      return error(`Unsupported demo endpoint: ${method} ${path}`, 501)
    } catch (e) { if (e instanceof Error && e.message === 'invalid range') return error('Invalid range', 400); throw e }
  }
  return { request, data, close: logout }
}

export const demoTransport = createDemoTransport()
