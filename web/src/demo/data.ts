import { activityBuckets, activityWindow } from './activity'
import { demoIdentityById } from './catalog'
import { generateSamples, type Sample } from './scenario'
import { decimal, priceEvent } from './pricing'
import { DEMO_TIMEZONE, dayStart, parseDay } from './timezone'
import type { AnalysisLatencyDiagnostics, AnalysisResponse, ModelPricingConfig, OverviewRealtimeBlock, UsageActivityResponse, UsageComparisonItem, UsageEvent, UsageEventsResponse, UsageIdentityModel, UsageIdentityModelsRange, UsageIdentityModelsResponse, UsageIdentityModelTotals, UsageOverviewComparisons, UsageOverviewResponse } from '@/lib/types'
export interface DemoEvent extends UsageEvent { id: string; keyId: string; identityId: string; authType: number; time: number }
export interface Bounds { start: number; end: number; exclusive: boolean }
export type DemoViewerKey = boolean | string
const second = 1000
const hour = 3600 * second
const day = 24 * hour
const replayInterval = 8 * second
const maxEvents = 20000
export const LIVE_MAX_CURSOR_AGE_MS = 5 * 60 * second
const toBase64Url = (value: string) => {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const fromBase64Url = (raw: string) => {
  if (!raw || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - raw.length % 4) % 4)
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}
export function liveScopeKey(params: URLSearchParams): string {
  const range = (params.get('range') || '8h').trim()
  const fields = ['unit', 'start', 'end', 'model', 'source', 'auth_type', 'api_key_id', 'result']
    .map(key => `${key}=${(params.get(key) || '').trim()}`)
  return `range=${range}&${fields.join('&')}`
}
export function encodeLiveCursor(id: number, anchorMs: number, scope: string): string {
  return toBase64Url(`v1|${id}|${anchorMs}|${scope}`)
}
export function decodeLiveCursor(raw: string, expectedScope: string): { id: number; anchorMs: number } | null {
  const decoded = fromBase64Url(raw)
  if (!decoded) return null
  const first = decoded.indexOf('|')
  const secondSep = first >= 0 ? decoded.indexOf('|', first + 1) : -1
  const third = secondSep >= 0 ? decoded.indexOf('|', secondSep + 1) : -1
  if (first < 0 || secondSep < 0 || third < 0) return null
  if (decoded.slice(0, first) !== 'v1') return null
  const id = Number(decoded.slice(first + 1, secondSep))
  const anchorMs = Number(decoded.slice(secondSep + 1, third))
  const scope = decoded.slice(third + 1)
  if (!Number.isSafeInteger(id) || id < 0 || !Number.isFinite(anchorMs) || scope !== expectedScope) return null
  return { id, anchorMs }
}
const parseBoolParam = (raw: string): boolean | null => {
  const trimmed = raw.trim()
  if (['1', 't', 'T', 'true', 'TRUE', 'True'].includes(trimmed)) return true
  if (['0', 'f', 'F', 'false', 'FALSE', 'False'].includes(trimmed)) return false
  return null
}
const iso = (ms: number) => new Date(ms).toISOString()
const localDay = dayStart
const nextDay = (ms: number) => dayStart(ms, 1)
const sum = (rows: DemoEvent[], get: (e: DemoEvent) => number) => rows.reduce((n, e) => n + get(e), 0)
const speed = (rows: DemoEvent[]) => {
  const valid = rows.filter(e => (e.speed_tps ?? 0) > 0), total = sum(valid, e => e.speed_tps ?? 0)
  return { speed_tps_sum: total, speed_sample_count: valid.length, mean_tps: valid.length ? total / valid.length : null }
}
const totals = (rows: DemoEvent[]) => ({
  requests: rows.length, failures: rows.filter(e => e.failed).length,
  input_tokens: sum(rows, e => e.tokens.input_tokens), output_tokens: sum(rows, e => e.tokens.output_tokens),
  reasoning_tokens: sum(rows, e => e.tokens.reasoning_tokens), cache_read_tokens: sum(rows, e => e.tokens.cache_read_tokens),
  cache_creation_tokens: sum(rows, e => e.tokens.cache_creation_tokens), total_tokens: sum(rows, e => e.tokens.total_tokens),
  cost_usd: decimal(sum(rows, e => e.cost_usd ?? 0)), cost_available: rows.every(e => e.cost_available),
})

// 所有页面共享这一条会话时间线；仅在请求或 SSE 唤醒时按经过时间补齐记录。
export class DemoData {
  private readonly start: number
  private readonly samples: Sample[]
  private readonly replay: Sample[]
  private lastReplay = 0
  private readonly keyLabels = new Map<string, string>()
  private readonly identityLabels = new Map<string, string>()
  private readonly disabledIdentities = new Set<string>()
  private readonly deletedIdentities = new Set<string>()
  private events: DemoEvent[]
  constructor(private readonly clock: () => number = Date.now, private readonly priceFor: (model: string) => ModelPricingConfig | undefined = () => undefined, samples?: Sample[]) {
    this.start = clock()
    for (const [id, item] of demoIdentityById) {
      if (item.disabled || item.quotaErrorStatus) this.disabledIdentities.add(id)
    }
    samples ??= generateSamples(this.start)
    this.samples = samples
    this.replay = samples.filter(e => e.age_seconds <= 3600 && !this.disabledIdentities.has(e.identity)).slice().reverse()
    if (!this.replay.length) this.replay = samples.filter(e => !this.disabledIdentities.has(e.identity)).slice(0, 1)
    this.events = samples.slice().reverse().map((sample, index) => this.event(sample, this.start - sample.age_seconds * second, index + 1))
  }
  private event(s: Sample, time: number, id: number): DemoEvent {
    const definition = demoIdentityById.get(s.identity)
    const type = definition?.type
    const executor = type === 'codex' ? 'CodexExecutor' : type === 'claude' ? 'ClaudeExecutor' : type === 'antigravity' ? 'AntigravityExecutor' : type === 'gemini' ? 'GeminiExecutor' : type === 'xai' ? 'XAIExecutor' : 'OpenAICompatExecutor'
    const efforts = s.model === 'gpt-6-astra' || s.model === 'gpt-6.1-sol' || s.model === 'claude-fable-5-2'
      ? ['low', 'medium', 'high', 'xhigh', 'max']
      : s.model === 'grok-4.7'
        ? ['low', 'medium', 'high', 'xhigh']
        : s.model === 'qwen4-max-preview'
          ? ['low', 'medium', 'xhigh']
          : s.model === 'kimi-k3.1-pro'
            ? ['low', 'high', 'max']
            : ['low', 'medium', 'high']
    const isOpenAIModel = s.model.startsWith('gpt-')
    const tier = isOpenAIModel
      ? (s.model === 'gpt-6.1-sol' && id % 11 === 0 ? 'ultrafast' : id % 5 === 0 ? 'priority' : id % 7 === 0 ? 'flex' : 'default')
      : ''
    const serviceTier = isOpenAIModel ? (id % 3 === 0 ? 'auto' : tier) : ''
    const endpoint = type === 'claude'
      ? 'POST /v1/messages'
      : type === 'gemini' || type === 'antigravity'
        ? `POST /v1beta/models/${s.model}:streamGenerateContent`
        : ['deepseek-api', 'qwen-api', 'kimi-api'].includes(s.identity)
          ? 'POST /v1/chat/completions'
          : 'POST /v1/responses'
    const event: DemoEvent = {
      id: String(id), request_id: `demo-request-${id}`, timestamp: iso(time), time, keyId: s.key, identityId: s.identity,
      authType: s.auth_type, api_key: this.keyLabels.get(s.key) || s.key, model: s.model, source: this.identityLabels.get(s.identity) || s.identity, source_raw: s.identity,
      source_type: type, auth_index: s.identity, isDelete: this.deletedIdentities.has(s.identity), failed: s.failed,
      status_code: definition?.quotaErrorStatus ?? (s.failed ? 429 : 200), stream: true, latency_ms: s.latency_ms, ...(s.ttft_ms > 0 ? { ttft_ms: s.ttft_ms } : {}),
      reasoning_effort: efforts[id % efforts.length], service_tier: serviceTier,
      effective_service_tier: tier, response_service_tier: tier, executor_type: executor,
      endpoint,
      response_model: s.model, pricing_style: s.model.startsWith('claude') ? 'claude' : 'openai',
      client_ip: `192.0.2.${1 + id % 250}`,
      x_forwarded_for: `198.51.100.${1 + id % 250}, 203.0.113.${1 + (id * 7) % 250}`,
      user_agent: ['KeeperDemoClient/1.0', 'SyntheticAgent/2.1', 'ExampleCLI/3.0'][id % 3],
      speed_tps: s.latency_ms > 0 && s.output_tokens > 0 ? s.output_tokens * 1000 / s.latency_ms : 0,
      tokens: { input_tokens: s.input_tokens, output_tokens: s.output_tokens, reasoning_tokens: s.reasoning_tokens,
        cache_read_tokens: s.cache_read_tokens, cache_creation_tokens: s.cache_creation_tokens, total_tokens: s.total_tokens },
      cost_usd: 0, cost_available: false,
    }
    // 历史和回放均在事件创建时使用当时配置；编辑不会追溯改写旧记录。
    const config = this.priceFor(event.model)
    if (config) { event.cost_usd = priceEvent(event, config); event.cost_available = true }
    return event
  }
  setKeyAlias(id: string, alias: string) {
    this.keyLabels.set(id, alias)
    for (const event of this.events) if (event.keyId === id) event.api_key = alias || id
  }
  setIdentityAlias(id: string, alias: string | null) {
    this.identityLabels.set(id, alias || '')
    for (const event of this.events) if (event.identityId === id) event.source = alias || id
  }
  setIdentityDisabled(id: string, disabled: boolean) {
    if (disabled) this.disabledIdentities.add(id)
    else if (!this.deletedIdentities.has(id) && !demoIdentityById.get(id)?.quotaErrorStatus) this.disabledIdentities.delete(id)
  }
  markIdentityDeleted(id: string) {
    this.deletedIdentities.add(id)
    this.disabledIdentities.add(id)
    for (const event of this.events) if (event.identityId === id) {
      event.isDelete = true
      delete event.source_type
    }
  }
  private pickReplaySample(step: number): Sample | undefined {
    const length = this.replay.length
    if (!length) return undefined
    const startIndex = (step - 1) % length
    for (let offset = 0; offset < length; offset++) {
      const candidate = this.replay[(startIndex + offset) % length]
      if (!this.disabledIdentities.has(candidate.identity) && !this.deletedIdentities.has(candidate.identity)) {
        return candidate
      }
    }
    return undefined
  }
  all(): DemoEvent[] {
    const due = Math.max(this.lastReplay, Math.floor((this.clock() - this.start) / replayInterval), 0)
    // 极长时间离线后直接跳至有界尾段，不生成无意义的中间对象。
    const first = Math.max(this.lastReplay + 1, due - maxEvents + 1)
    if (this.replay.length) for (let i = first; i <= due; i++) {
      const sample = this.pickReplaySample(i)
      if (!sample) continue
      this.events.push(this.event(sample, this.start + i * replayInterval, this.samples.length + i))
    }
    this.lastReplay = due
    // 固定历史样本不被回放挤掉；只淘汰最早的回放记录，查询和统计共享同一保留集合。
    if (this.events.length > maxEvents) this.events.splice(this.samples.length, this.events.length - maxEvents)
    return this.events
  }
  bounds(params: URLSearchParams, now = this.clock()): Bounds {
    const range = params.get('range') || '8h'
    if (range === 'today' || range === 'yesterday') {
      const start = dayStart(now, range === 'yesterday' ? -1 : 0)
      return { start, end: nextDay(start), exclusive: true }
    }
    if (range === 'custom') {
      const unit = params.get('unit'), startValue = params.get('start') || '', endValue = params.get('end') || ''
      if (unit !== 'day' && unit !== 'hour') throw new Error('invalid range')
      if (unit === 'hour' && ![startValue, endValue].every(v => /^\d{4}-\d\d-\d\dT\d\d:00:00(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v))) throw new Error('invalid range')
      const start = unit === 'day' ? parseDay(startValue) : Date.parse(startValue)
      const endStart = unit === 'day' ? parseDay(endValue) : Date.parse(endValue)
      const end = unit === 'day' ? nextDay(endStart) : endStart + hour
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error('invalid range')
      return { start, end, exclusive: true }
    }
    const m = /^(\d+)([hd])$/.exec(range)
    if (!m || +m[1] < 1 || +m[1] > (m[2] === 'h' ? 24 : 365)) throw new Error('invalid range')
    return { start: now - +m[1] * (m[2] === 'h' ? hour : day), end: now, exclusive: false }
  }
  private resolveViewerKey(params: URLSearchParams, viewerKey: DemoViewerKey = false) {
    const keyOnly = Boolean(viewerKey)
    const key = keyOnly ? (typeof viewerKey === 'string' ? viewerKey : 'key-1') : params.get('api_key_id')
    return { keyOnly, key }
  }
  private filterEvents(events: DemoEvent[], bounds: Bounds, params: URLSearchParams, viewerKey: DemoViewerKey = false): DemoEvent[] {
    const { key } = this.resolveViewerKey(params, viewerKey)
    const model = params.get('model'), source = params.get('source'), authType = params.get('auth_type'), result = params.get('result')
    return events.filter(e => e.time >= bounds.start && (bounds.exclusive ? e.time < bounds.end : e.time <= bounds.end)
      && (!key || e.keyId === key) && (!model || e.model === model) && (!source || e.identityId === source)
      && (!authType || String(e.authType) === authType) && (!result || (result === 'success' && !e.failed) || (result === 'failed' && e.failed)))
  }
  private queryBounds(params: URLSearchParams, now: number): Bounds {
    return !params.has('range') && params.has('source') && params.has('auth_type')
      ? { start: 0, end: now, exclusive: false }
      : this.bounds(params)
  }
  query(params: URLSearchParams, viewerKey: DemoViewerKey = false): DemoEvent[] {
    const now = this.clock()
    const all = this.all()
    return this.filterEvents(all, this.queryBounds(params, now), params, viewerKey)
  }
  private pageFromFiltered(params: URLSearchParams, filtered: DemoEvent[]): UsageEventsResponse {
    const rows = filtered.slice().reverse(), size = Math.min(200, Math.max(1, Number(params.get('page_size')) || 50)), page = Math.max(1, Number(params.get('page')) || 1)
    const cursor = params.get('cursor')
    let start = (page - 1) * size
    if (cursor) {
      try {
        const decoded = atob(cursor.replace(/-/g, '+').replace(/_/g, '/')), split = decoded.lastIndexOf('|')
        const time = Date.parse(decoded.slice(0, split)), id = BigInt(decoded.slice(split + 1))
        start = rows.findIndex(e => e.time < time || (e.time === time && BigInt(e.id) < id))
        if (start < 0) start = rows.length
      } catch { start = 0 }
    }
    const events = rows.slice(start, start + size), has_more = start + size < rows.length, last = events.at(-1)
    const next_cursor = has_more && last ? btoa(`${last.timestamp}|${last.id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : undefined
    return { events, total_count: rows.length, page, page_size: size, total_pages: Math.ceil(rows.length / size), has_more, next_cursor } satisfies UsageEventsResponse
  }
  page(params: URLSearchParams, viewerKey: DemoViewerKey = false): UsageEventsResponse {
    const includeLiveValues = params.getAll('include_live')
    if (!includeLiveValues.length) {
      return this.pageFromFiltered(params, this.query(params, viewerKey))
    }
    if (includeLiveValues.length !== 1) throw new Error('invalid range')
    const includeLive = parseBoolParam(includeLiveValues[0])
    if (includeLive === null) throw new Error('invalid range')
    if (!includeLive) {
      return this.pageFromFiltered(params, this.query(params, viewerKey))
    }
    if (params.get('cursor_mode') !== 'true') throw new Error('invalid range')
    if ((params.get('cursor') || '').trim()) throw new Error('invalid range')
    if (!params.has('range')) throw new Error('invalid range')
    const rawPage = (params.get('page') || '').trim()
    if (rawPage) {
      const parsedPage = Number(rawPage)
      if (!Number.isSafeInteger(parsedPage) || parsedPage < 1 || parsedPage > 1) throw new Error('invalid range')
    }
    const { page, lastId, bounds, now } = this.liveSnapshot(params, viewerKey)
    return {
      ...page,
      live_cursor: encodeLiveCursor(lastId, now, liveScopeKey(params)),
      range_start: iso(bounds.start),
      range_end: iso(bounds.end),
      end_exclusive: bounds.exclusive,
      snapshot_at: iso(now),
    } satisfies UsageEventsResponse
  }
  liveSnapshot(params: URLSearchParams, viewerKey: DemoViewerKey = false) {
    const now = this.clock()
    const all = this.all()
    const bounds = this.queryBounds(params, now)
    const filtered = this.filterEvents(all, bounds, params, viewerKey)
    const page = this.pageFromFiltered(params, filtered)
    const lastId = Number(all.at(-1)?.id ?? '0')
    return { page, lastId, bounds, now }
  }
  liveCatchup(params: URLSearchParams, lastId: number) {
    const now = this.clock()
    const all = this.all()
    const bounds = this.queryBounds(params, now)
    const filtered = this.filterEvents(all, bounds, params, false)
    const newestId = Number(all.at(-1)?.id ?? lastId)
    const appended = filtered.filter(e => Number(e.id) > lastId).slice().reverse()
    return { bounds, newestId, appended, totalCount: filtered.length, now }
  }
  private buckets(params: URLSearchParams, rows: DemoEvent[], now: number, bounds = this.bounds(params)) {
    const { start, end, exclusive } = bounds, daily = end - start > 2 * day
    // 包含当前未结束时段时截断到当前时刻，不生成未来空白 0 桶；已结束区间保留完整桶序列。
    const effectiveEnd = start <= now ? Math.min(end, now) : end
    const lastInstant = effectiveEnd < end || !exclusive ? effectiveEnd : Math.max(start, effectiveEnd - 1)
    const lastBucket = daily ? localDay(lastInstant) : Math.floor(lastInstant / hour) * hour
    const keys: number[] = []
    for (let t = daily ? localDay(start) : Math.floor(start / hour) * hour; t <= lastBucket && keys.length < 400; t = daily ? nextDay(t) : t + hour) keys.push(t)
    const groups = new Map(keys.map(k => [k, [] as DemoEvent[]]))
    const indexByEvent = new Map<DemoEvent, number>()
    const last = keys.at(-1)
    const limit = last === undefined ? -Infinity : daily ? nextDay(last) : last + hour
    // 只为桶边界做时区转换；每条记录定位一次，所有比较维度共用这个索引。
    for (const event of rows) {
      if (!keys.length || event.time < keys[0] || event.time >= limit) continue
      let low = 0, high = keys.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (keys[mid] <= event.time) low = mid + 1
        else high = mid
      }
      const index = low - 1
      groups.get(keys[index])!.push(event)
      indexByEvent.set(event, index)
    }
    return { keys, groups, daily, indexByEvent }
  }
  overview(params: URLSearchParams, viewerKey: DemoViewerKey = false): UsageOverviewResponse {
    const now = this.clock()
    const all = this.all()
    const bounds = this.bounds(params)
    const rows = this.filterEvents(all, bounds, params, viewerKey)
    const t = totals(rows), b = this.buckets(params, rows, now, bounds)
    const series = b.keys.map(k => totals(b.groups.get(k)!))
    const effectiveEnd = bounds.start <= now ? Math.min(bounds.end, now) : bounds.end
    const minutes = Math.max(1, Math.ceil((effectiveEnd - bounds.start) / 60000))
    const days = minutes > 1440 ? minutes / 1440 : null
    return { timezone: DEMO_TIMEZONE, usage: { total_requests: t.requests, success_count: t.requests - t.failures, failure_count: t.failures, total_tokens: t.total_tokens },
      summary: { rpm: t.requests / minutes, tpm: t.total_tokens / minutes, total_cost: t.cost_usd, cost_available: t.cost_available,
        input_tokens: t.input_tokens, cache_read_tokens: t.cache_read_tokens, cache_creation_tokens: t.cache_creation_tokens, reasoning_tokens: t.reasoning_tokens,
        ...(days !== null ? {
          daily_average_requests: t.requests / days,
          daily_average_tokens: t.total_tokens / days,
          daily_average_cost: t.cost_usd / days,
          daily_average_range_days: days,
        } : {}) },
      series: { buckets: b.daily ? b.keys.map(k => iso(k).slice(0, 10)) : b.keys.map(iso), requests: series.map(x => x.requests), tokens: series.map(x => x.total_tokens),
        rpm: series.map(x => x.requests / (b.daily ? 1440 : 60)), tpm: series.map(x => x.total_tokens / (b.daily ? 1440 : 60)),
        cost: series.map(x => x.cost_usd), cache_read_rate: series.map(x => x.input_tokens ? x.cache_read_tokens / x.input_tokens * 100 : null) } } satisfies UsageOverviewResponse
  }
  private groups(rows: DemoEvent[], key: (e: DemoEvent) => string, summarize = totals) {
    const groups = new Map<string, DemoEvent[]>()
    for (const row of rows) { const k = key(row); const group = groups.get(k) ?? []; group.push(row); groups.set(k, group) }
    return [...groups].map(([id, group]) => ({ id, group, ...summarize(group) })).sort((a, b) => b.total_tokens - a.total_tokens)
  }
  comparisons(params: URLSearchParams, viewerKey: DemoViewerKey = false): UsageOverviewComparisons {
    const now = this.clock()
    const all = this.all()
    const bounds = this.bounds(params)
    const { keyOnly } = this.resolveViewerKey(params, viewerKey)
    const rows = this.filterEvents(all, bounds, params, viewerKey)
    const b = this.buckets(params, rows, now, bounds)
    const build = (rs: DemoEvent[], key: 'model' | 'keyId' | 'identityId'): UsageComparisonItem[] => this.groups(rs, e => e[key]).map(g => {
      const { id, group, cost_usd, cost_available, ...metrics } = g
      const tokenSeries = Array<number>(b.keys.length).fill(0)
      // 每个维度只遍历其记录一次，不再按每个日期反复扫描整个分组。
      for (const event of group) {
        const index = b.indexByEvent.get(event)
        if (index !== undefined) tokenSeries[index] += event.tokens.total_tokens
      }
      return { key: id, label: this.keyLabels.get(id) || this.identityLabels.get(id) || id, ...metrics, cost: cost_available ? cost_usd : null,
        ...(key === 'identityId' && { source_type: group[0].source_type }),
        token_series: tokenSeries }
    })
    return { timezone: DEMO_TIMEZONE, granularity: b.daily ? 'daily' : 'hourly', buckets: b.keys.map(iso), models: build(rows, 'model'),
      api_keys: build(rows, 'keyId'), credentials: keyOnly ? [] : build(rows.filter(e => e.authType === 1), 'identityId'),
      ai_providers: keyOnly ? [] : build(rows.filter(e => e.authType === 2), 'identityId') } satisfies UsageOverviewComparisons
  }
  analysis(params: URLSearchParams, viewerKey: DemoViewerKey = false): AnalysisResponse {
    const now = this.clock()
    const all = this.all()
    const bounds = this.bounds(params)
    const { keyOnly } = this.resolveViewerKey(params, viewerKey)
    const rows = this.filterEvents(all, bounds, params, viewerKey), t = totals(rows), b = this.buckets(params, rows, now, bounds)
    const composition = (rs: DemoEvent[], key: (e: DemoEvent) => string) => {
      const groups = this.groups(rs, key)
      const total = groups.reduce((n, g) => n + g.total_tokens, 0)
      return groups.map(({ id, group: _group, ...metrics }) => ({ key: id, label: this.keyLabels.get(id) || this.identityLabels.get(id) || id,
        ...metrics, percent: total > 0 ? metrics.total_tokens / total * 100 : 0 }))
    }
    const models = this.groups(rows, e => e.model), keys = this.groups(rows, e => e.keyId)
    const cells = keys.flatMap(k => this.groups(k.group, e => e.model).map(({ id, group: _group, ...metrics }) => ({ api_key: k.id, model: id, ...metrics, intensity: t.total_tokens ? metrics.total_tokens / t.total_tokens : 0 })))
    return { timezone: DEMO_TIMEZONE, granularity: b.daily ? 'daily' : 'hourly', range_start: iso(bounds.start), range_end: iso(bounds.end),
      token_usage: b.keys.map(k => ({ bucket: iso(k), ...totals(b.groups.get(k)!) })),
      model_usage: { buckets: b.keys.map(iso), series: models.map(g => ({ model: g.id, total_tokens: b.keys.map(k => sum(b.groups.get(k)!.filter(e => e.model === g.id), e => e.tokens.total_tokens)), requests: b.keys.map(k => b.groups.get(k)!.filter(e => e.model === g.id).length) })) },
      model_speed: { range_start: iso(bounds.start), range_end: iso(bounds.end), buckets: b.keys.map(k => ({ start: iso(k), end: iso(b.daily ? nextDay(k) : k + hour) })),
        series: models.map(g => ({ model: g.id, total_tokens: g.total_tokens, speed_sample_count: g.group.filter(e => (e.speed_tps ?? 0) > 0).length,
          samples: b.keys.map(k => speed(b.groups.get(k)!.filter(e => e.model === g.id))) })) },
      api_key_composition: keyOnly ? [] : composition(rows, e => e.keyId), model_composition: composition(rows, e => e.model),
      credentials_composition: keyOnly ? [] : composition(rows.filter(e => e.authType === 1), e => e.identityId), ai_provider_composition: keyOnly ? [] : composition(rows.filter(e => e.authType === 2), e => e.identityId),
      heatmap: { api_keys: keys.map(k => k.id), api_key_labels: Object.fromEntries(keys.map(k => [k.id, this.keyLabels.get(k.id) || k.id])), models: models.map(m => m.id), cells },
      cost_summary: { total_cost_usd: t.cost_usd, cost_available: t.cost_available }, model_efficiency: models.map(({ id, group: _group, ...m }) => ({ model: id, ...m,
        cost_per_request_usd: m.cost_usd / m.requests, output_tokens_per_request: m.output_tokens / m.requests, cache_read_rate: m.input_tokens ? m.cache_read_tokens / m.input_tokens : 0 })) } satisfies AnalysisResponse
  }
  latency(rows: DemoEvent[]): AnalysisLatencyDiagnostics {
    const points: Array<{ ttft_ms: number; latency_ms: number }> = []
    const ttftValues: number[] = []
    const latencyValues: number[] = []
    let maxTtft = 0
    let maxLatency = 0
    for (const e of rows) {
      const ttft = e.ttft_ms ?? 0
      if (!e.failed && ttft > 0 && e.latency_ms > 0) {
        points.push({ ttft_ms: ttft, latency_ms: e.latency_ms })
        ttftValues.push(ttft)
        latencyValues.push(e.latency_ms)
        if (ttft > maxTtft) maxTtft = ttft
        if (e.latency_ms > maxLatency) maxLatency = e.latency_ms
      }
    }
    const percentile = (values: number[]) => {
      if (!values.length) return 0
      values.sort((a, b) => a - b)
      return values[Math.ceil(values.length * 0.95) - 1]
    }
    const sampled = points.length > 500
    const sampledPoints = sampled
      ? Array.from({ length: 500 }, (_, i) => points[Math.floor(i * (points.length - 1) / 499)])
      : points
    return {
      supported: true,
      points: sampledPoints,
      density: [],
      total_points: points.length,
      sampled,
      p95_ttft_ms: percentile(ttftValues),
      p95_latency_ms: percentile(latencyValues),
      max_ttft_ms: maxTtft,
      max_latency_ms: maxLatency,
    } satisfies AnalysisLatencyDiagnostics
  }
  realtime(params: URLSearchParams, viewerKey: DemoViewerKey = false): OverviewRealtimeBlock {
    const window = params.get('window') === '60m' ? '60m' : params.get('window') === '30m' ? '30m' : '15m'
    const seconds = window === '60m' ? 120 : window === '30m' ? 60 : 30, end = this.clock(), start = end - parseInt(window) * 60000
    const { keyOnly, key } = this.resolveViewerKey(params, viewerKey)
    const minutes = window === '60m' ? 10 : window === '30m' ? 5 : 3
    const span = seconds * second
    const warmup = minutes * 60 / seconds - 1
    const readStart = start - warmup * span
    // 左侧补 N−1 个桶，仅参与最初几个可见点的滑动计算。
    const buckets = Array.from({ length: 30 + warmup }, () => [] as DemoEvent[])
    for (const event of this.all()) {
      if (event.time < readStart || event.time > end || (key && event.keyId !== key)) continue
      const index = Math.min(buckets.length - 1, Math.floor((event.time - readStart) / span))
      buckets[index].push(event)
    }
    const visible = buckets.slice(warmup)
    const rows = visible.flat()
    // 请求和结果保留失败事件；Token、缓存和费用只累计有正 Token 的成功请求。
    const hasTokens = (e: DemoEvent) => !e.failed && e.tokens.total_tokens > 0
    const tokenTotals = (events: DemoEvent[]) => totals(events.filter(hasTokens))
    const tokenRows = rows.filter(hasTokens), t = totals(tokenRows)
    const rolling = visible.map((_, i) => {
      const events = buckets.slice(i, i + warmup + 1).flat()
      return { bucket: iso(start + i * span), requests: events.length, tokens: tokenTotals(events) }
    })
    const top = (rs: DemoEvent[], keyFn: (e: DemoEvent) => string) => {
      const items = this.groups(rs, keyFn, tokenTotals).filter(g => g.total_tokens > 0).map(g => ({
        key: g.id, label: this.keyLabels.get(g.id) || this.identityLabels.get(g.id) || g.id,
        tokens: g.total_tokens, input_tokens: g.input_tokens, cache_read_tokens: g.cache_read_tokens,
        requests: g.group.length, cost: g.cost_available ? g.cost_usd : null,
      })).sort((a, b) => b.tokens - a.tokens || (a.key < b.key ? -1 : 1))
      const total = items.reduce((n, item) => n + item.tokens, 0)
      // 余项合并原始指标，任一项未计价时保留未知费用。
      if (items.length > 5) {
        const other = items.splice(5)
        items.push({ key: '__realtime_others__', label: 'Other',
          tokens: other.reduce((n, x) => n + x.tokens, 0), input_tokens: other.reduce((n, x) => n + x.input_tokens, 0),
          cache_read_tokens: other.reduce((n, x) => n + x.cache_read_tokens, 0), requests: other.reduce((n, x) => n + x.requests, 0),
          cost: other.reduce<number | null>((n, x) => n === null || x.cost === null ? null : n + x.cost, 0),
        })
      }
      return items.map(item => ({ ...item, share: item.tokens / total * 100 }))
    }
    const latency = this.latency(rows)
    return { window, timezone: DEMO_TIMEZONE, bucket_seconds: seconds, window_start: iso(start), window_end: iso(end),
      insights: { summary: { requests: rows.length, failures: rows.filter(e => e.failed).length, token_requests: tokenRows.length, cached_requests: tokenRows.filter(e => e.tokens.cache_read_tokens > 0).length,
        total_tokens: t.total_tokens, input_tokens: t.input_tokens, output_tokens: t.output_tokens, reasoning_tokens: t.reasoning_tokens,
        cache_read_tokens: t.cache_read_tokens, cache_creation_tokens: t.cache_creation_tokens, cost: t.cost_available ? t.cost_usd : null },
        outcomes: visible.map((events, i) => ({ bucket: rolling[i].bucket, requests: events.length, failures: events.filter(e => e.failed).length })) },
      token_velocity: rolling.map(({ bucket, tokens }) => ({ bucket, tokens: tokens.total_tokens, tokens_per_minute: tokens.total_tokens / minutes, cost: tokens.cost_available ? tokens.cost_usd : undefined })),
      request_level: rolling.map(({ bucket, requests }) => ({ bucket, requests, requests_per_minute: requests / minutes })),
      cache_level: rolling.map(({ bucket, tokens }) => ({ bucket, input_tokens: tokens.input_tokens, cache_read_tokens: tokens.cache_read_tokens, cache_creation_tokens: tokens.cache_creation_tokens, cache_read_rate: tokens.input_tokens ? tokens.cache_read_tokens / tokens.input_tokens * 100 : null })),
      model_speed: { available: true, start: iso(start), mid: iso((start + end) / 2), end: iso(end), series: this.groups(rows, e => e.model, tokenTotals).map(g => ({ model: g.id, total_tokens: g.total_tokens,
        speed_sample_count: g.group.filter(e => (e.speed_tps ?? 0) > 0).length, first_half: speed(g.group.filter(e => e.time < (start + end) / 2)), second_half: speed(g.group.filter(e => e.time >= (start + end) / 2)) })) },
      latency_scatter: latency, current_usage: { models: top(rows, e => e.model), api_keys: keyOnly ? [] : top(rows, e => e.keyId), credentials: keyOnly ? [] : top(rows.filter(e => e.authType === 1), e => e.identityId), ai_providers: keyOnly ? [] : top(rows.filter(e => e.authType === 2), e => e.identityId) } } satisfies OverviewRealtimeBlock
  }
  activity(params: URLSearchParams, viewerKey: DemoViewerKey = false): UsageActivityResponse {
    const requested = params.get('window'), range = params.get('range')
    if (!requested) this.bounds(params) // 与其他查询共用参数校验。
    else if (!['day', 'week', 'month', 'year', 'today', 'yesterday'].includes(requested)) throw new Error('invalid range')
    const window = activityWindow(params), now = this.clock()
    const calendar = requested === 'today' || requested === 'yesterday' ? requested : range === 'today' || range === 'yesterday' ? range : null
    const reference = calendar === 'today' ? nextDay(localDay(now)) : calendar === 'yesterday' ? localDay(now) : now
    const spans = activityBuckets(window, reference), groups = spans.map(() => [] as DemoEvent[])
    const { key } = this.resolveViewerKey(params, viewerKey)
    const rows = this.all().filter(e => e.time >= spans[0].start && e.time < spans[spans.length - 1].end && e.time <= now && (!key || e.keyId === key))
    for (const row of rows) {
      let low = 0, high = spans.length
      while (low < high) { const mid = (low + high) >>> 1; if (row.time >= spans[mid].end) low = mid + 1; else high = mid }
      if (low < groups.length) groups[low].push(row)
    }
    const blocks = spans.map((span, i) => {
      const t = totals(groups[i])
      return { start_time: iso(span.start), end_time: iso(span.end), success: t.requests - t.failures, failure: t.failures, rate: t.requests ? (t.requests - t.failures) / t.requests : -1,
        input_tokens: t.input_tokens, output_tokens: t.output_tokens, reasoning_tokens: t.reasoning_tokens, cache_read_tokens: t.cache_read_tokens, cache_creation_tokens: t.cache_creation_tokens, total_tokens: t.total_tokens }
    })
    const t = totals(rows), grain = { day: 'short', week: 'medium', month: 'long', year: 'daily' } as const
    return { window, grain: grain[window], timezone: DEMO_TIMEZONE,
      total_success: t.requests - t.failures, total_failure: t.failures, success_rate: t.requests ? (t.requests - t.failures) / t.requests * 100 : 0,
      input_tokens: t.input_tokens, output_tokens: t.output_tokens, reasoning_tokens: t.reasoning_tokens, cache_read_tokens: t.cache_read_tokens, cache_creation_tokens: t.cache_creation_tokens, total_tokens: t.total_tokens,
      rows: 7, columns: 52, bucket_seconds: Math.max(...spans.map(span => (span.end - span.start) / second)), window_start: iso(spans[0].start), window_end: iso(spans[spans.length - 1].end), blocks } satisfies UsageActivityResponse
  }
  identityModels(identityId: string, rawRange: string | null): UsageIdentityModelsResponse {
    const trimmed = (rawRange ?? '').trim() || '7d'
    if (trimmed !== 'today' && trimmed !== '7d' && trimmed !== '30d') {
      throw new Error('range must be today, 7d, or 30d')
    }
    const range: UsageIdentityModelsRange = trimmed
    const days = range === 'today' ? 1 : range === '7d' ? 7 : 30
    const now = this.clock()
    const rangeStart = dayStart(now, 1 - days)
    const rangeEnd = nextDay(localDay(now))
    const rows = this.all().filter(e => e.identityId === identityId && e.time >= rangeStart && e.time < rangeEnd)
    const summarize = (group: DemoEvent[]): UsageIdentityModelTotals => {
      const t = totals(group)
      const unavailable = group.filter(e => !e.cost_available).length
      return {
        request_count: t.requests,
        input_tokens: t.input_tokens,
        output_tokens: t.output_tokens,
        reasoning_tokens: t.reasoning_tokens,
        cache_read_tokens: t.cache_read_tokens,
        cache_creation_tokens: t.cache_creation_tokens,
        total_tokens: t.total_tokens,
        cost_usd: t.cost_usd,
        unavailable_cost_count: unavailable,
        cost_available: unavailable === 0,
      }
    }
    const byModel = new Map<string, DemoEvent[]>()
    for (const row of rows) {
      const group = byModel.get(row.model) ?? []
      group.push(row)
      byModel.set(row.model, group)
    }
    const models: UsageIdentityModel[] = [...byModel.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([model, group]) => ({ model, ...summarize(group) }))
    return {
      identity_id: identityId,
      range,
      timezone: DEMO_TIMEZONE,
      range_start: iso(rangeStart),
      range_end: iso(rangeEnd),
      models,
      summary: summarize(rows),
    } satisfies UsageIdentityModelsResponse
  }
}
