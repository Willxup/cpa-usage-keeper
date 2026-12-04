import { DemoData, type DemoEvent } from './data'
import { demoIdentities, demoIdentityById } from './catalog'
import { decimal, defaultPrice, DEEPSEEK_FLASH, priceEvent } from './pricing'
import { DEMO_TIMEZONE } from './timezone'
import type { AuthRole, ModelPricingConfig, PricingBasePrices, PricingRecalculationTask, QuotaAutoRefreshSettings, UsageIdentity } from '@/lib/types'

export const DEMO_PASSWORD = 'keeper-demo'
export const DEMO_API_KEY = 'demo-key-1'
const AI_PROVIDER_STATUS_SUPPORTED_TYPES = new Set(['codex', 'xai', 'gemini', 'gemini-interactions', 'claude', 'vertex'])
const AI_PROVIDER_PRIORITY_SUPPORTED_TYPES = new Set([...AI_PROVIDER_STATUS_SUPPORTED_TYPES, 'meta', 'openai'])
type IdentityState = { alias: string | null; priority: number; disabled: boolean; deleted: boolean; resetAt: number }
const json = (body: unknown, status = 200) => Response.json(body, { status })
const error = (message: string, status: number) => json({ error: message }, status)
const iso = (time: number) => new Date(time).toISOString()
const distinct = (values: string[]) => [...new Set(values)]
const validPrices = (value: unknown): value is PricingBasePrices => {
  if (!value || typeof value !== 'object') return false
  const prices = value as Record<string, unknown>
  return ['input', 'output', 'cache_read', 'cache_write'].every(key => typeof prices[key] === 'number' && Number.isFinite(prices[key]) && (prices[key] as number) >= 0)
}

// Demo 只模拟传输和业务状态，绝不回退到网络；刷新会重新创建整个实例。
export function createDemoTransport(clock: () => number = Date.now) {
  const version = import.meta.env.VITE_DEMO_VERSION || 'dev'
  const models = distinct(demoIdentities.filter(item => !item.disabled).flatMap(item => [...item.models]))
  const prices = new Map<string, ModelPricingConfig>(models.map((model, i) => [model, defaultPrice(model, i)]))
  const data = new DemoData(clock, model => prices.get(model))
  const sessionStart = clock()
  const original = data.all()
  const identities = new Map<string, IdentityState>(demoIdentities.map(item => [item.id, { alias: null, priority: 0, disabled: !!item.disabled, deleted: false, resetAt: 0 }]))
  const discoveredKeyIds = distinct(original.map(e => e.keyId)).sort()
  const keyAliases = new Map<string, string>((discoveredKeyIds.length ? discoveredKeyIds : ['key-1', 'key-2', 'key-3']).map(id => [id, '']))
  const apiKeySecret = (id: string) => id === 'key-1' ? DEMO_API_KEY : `demo-${id}`
  const inspectionKinds = new Map(demoIdentities.filter(item => item.authType === 1 && !item.disabled).slice(0, 2).map((item, i) => [item.id, i ? 'payment_required_402' : 'unauthorized_401']))
  let role: AuthRole | null = null, viewerKeyId: string | null = null, sessionAlias = '', revision = 1, taskSeq = 0, task: PricingRecalculationTask | null = null, inspectionComplete = false
  let autoRefresh: QuotaAutoRefreshSettings = { enabled: false, schedule: null }, autoLast = clock()
  const streams = new Set<() => void>(), quotaValues = new Map(demoIdentities.map(item => [item.id, item.usedPercent])), deletedCycles = new Set<string>()
  const keyItem = (id: string) => ({ sourceType: 'native' as const, accessProvider: '', id, keyAlias: keyAliases.get(id) || '', displayKey: id === 'key-1' ? 'demo-…-1' : `demo-…-${id.slice(4)}`, label: keyAliases.get(id) || id, lastSyncedAt: null })
  const activeIdentity = (id: string) => {
    const state = identities.get(id), definition = demoIdentityById.get(id)
    if (!state || !definition) return null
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
      ...(authType === 1 ? { file_name: `${id}.json` } : {}), priority: state.priority, disabled: state.disabled, is_deleted: state.deleted, total_requests: rows.length,
      success_count: rows.filter(e => !e.failed).length, failure_count: rows.filter(e => e.failed).length,
      input_tokens: count(e => e.tokens.input_tokens), output_tokens: count(e => e.tokens.output_tokens), reasoning_tokens: count(e => e.tokens.reasoning_tokens),
      cache_read_tokens: count(e => e.tokens.cache_read_tokens), total_tokens: count(e => e.tokens.total_tokens),
      last_aggregated_usage_event_id: rows.at(-1)?.id || '', first_used_at: all[0]?.timestamp, last_used_at: all.at(-1)?.timestamp, stats_updated_at: iso(end), credential_health,
      created_at: all[0]?.timestamp || iso(sessionStart), updated_at: iso(end), ...(state.resetAt ? { stats_reset_at: iso(state.resetAt) } : {}) }
  }
  // 与请求回放一样按需推进模拟定时刷新，不为未打开的页面保留后台计时器。
  const advanceQuotaRefresh = () => {
    const schedule = autoRefresh.schedule
    if (!autoRefresh.enabled || !schedule) return
    const unitMs = { minute: 60000, hour: 3600000, day: 86400000, week: 604800000 }[schedule.unit]
    const interval = unitMs * schedule.value, steps = Math.floor((clock() - autoLast) / interval)
    if (steps <= 0) return
    for (const id of identities.keys()) quotaValues.set(id, ((quotaValues.get(id) ?? 25) + steps * 3) % 90)
    autoLast += steps * interval
  }
  const cycleEnd = (id: string, width: number) => {
    const first = sessionStart + (width === 18000000 ? (demoIdentityById.get(id)?.resetMinutes ?? 120) * 60000 : 4 * 86400000)
    return first + Math.max(0, Math.ceil((clock() - first) / width)) * width
  }
  const used = (id: string, secondary: boolean) => Math.min(100, (quotaValues.get(id) ?? 25) + (secondary ? 12 : 0))
  const quota = (id: string) => {
    const definition = demoIdentityById.get(id)
    return { id, ...(definition?.plan ? { subscription: { provider: definition.provider, plan: definition.plan } } : {}),
      quota: [{ key: 'primary', label: '5 hour', usedPercent: used(id, false), window: { seconds: 18000 }, resetAt: iso(cycleEnd(id, 18000000)) },
        { key: 'secondary', label: 'Weekly', usedPercent: used(id, true), window: { seconds: 604800 }, resetAt: iso(cycleEnd(id, 604800000)) }] }
  }
  const inspection = () => {
    const items = [...identities.keys()].map(identity).filter((i): i is UsageIdentity => !!i && !i.is_deleted && i.auth_type === 1)
    const results = inspectionComplete ? items.map(i => ({ auth_index: i.id, name: i.name, file_name: i.file_name, type: i.type, status: inspectionKinds.get(i.id) || 'normal', refreshed_at: iso(clock()) })) : []
    const count = (status: string) => results.filter(r => r.status === status).length
    return { total: items.length, cached: inspectionComplete ? items.length : 0, running: false, completed: inspectionComplete,
      ...(inspectionComplete ? { completed_at: iso(clock()) } : {}), normal: count('normal'), limit_reached: 0, unauthorized_401: count('unauthorized_401'), payment_required_402: count('payment_required_402'),
      unauthorized_401_402: count('unauthorized_401') + count('payment_required_402'), other_failed: 0, unknown: inspectionComplete ? 0 : items.length, results }
  }
  const history = (id: string, roleName: string) => {
    const windows = (['primary', 'secondary'] as const).map((window_role, i) => ({ window_role, window_kind: i ? 'weekly' : 'five_hour', window_seconds: i ? 604800 : 18000, has_current_cycle: !deletedCycles.has(`${id}:${i ? 3 : 1}`), last_observed_at: iso(clock()) }))
    const selected = windows.find(w => w.window_role === roleName) ?? windows[0], width = selected.window_seconds * 1000
    const cycles = [0, 1].map(index => {
      const cycleId = (selected.window_role === 'primary' ? 1 : 3) + index
      const end = cycleEnd(id, width) - index * width, start = end - width, observedEnd = Math.min(end, clock())
      const rows = data.all().filter(e => e.identityId === id && e.time >= start && e.time <= observedEnd)
      const usageOf = (items: DemoEvent[]) => {
        const count = (f: (e: DemoEvent) => number) => items.reduce((n, e) => n + f(e), 0)
        return { requests: items.length, successful_requests: items.filter(e => !e.failed).length, failed_requests: items.filter(e => e.failed).length,
          input_tokens: count(e => e.tokens.input_tokens), output_tokens: count(e => e.tokens.output_tokens), reasoning_tokens: count(e => e.tokens.reasoning_tokens),
          cache_read_tokens: count(e => e.tokens.cache_read_tokens), cache_creation_tokens: count(e => e.tokens.cache_creation_tokens), total_tokens: count(e => e.tokens.total_tokens),
          total_cost_usd: decimal(count(e => e.cost_usd ?? 0)), cost_available: items.every(e => e.cost_available) }
      }
      // 以实际事件时间划分观测，避免出现没有任何用量却消耗额度的虚假转换。
      const consumed = index ? 82 : used(id, selected.window_role === 'secondary')
      const timestamps = [...new Set(rows.map(row => row.time))]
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
          interval_started_at: iso(from), interval_ended_at: iso(to), usage, tokens_per_point: usage.total_tokens / step,
          cost_per_point: usage.total_cost_usd / step, cost_per_point_available: usage.cost_available }
        previous = to
        fromPercent -= step
        return transition
      })
      return { id: cycleId, status: index ? 'completed' : 'current', window_seconds: selected.window_seconds, window_started_at: iso(start), reset_at: iso(end),
        effective_started_at: iso(start), effective_ended_at: iso(observedEnd), first_observed_at: iso(start), last_observed_at: iso(observedEnd), first_remaining_percent: steps.length ? 100 : 100 - consumed, last_remaining_percent: 100 - consumed,
        observation_count: steps.length + 1, usage: usageOf(rows), transitions }
    }).filter(cycle => !deletedCycles.has(`${id}:${cycle.id}`))
    return { generated_at: iso(clock()), range_start: iso(clock() - 30 * 86400000), windows, selected_window: selected, cycles }
  }
  const closeStreams = () => { for (const close of [...streams]) close() }
  const live = (params: URLSearchParams, signal?: AbortSignal | null): Response => {
    const { page: initial, lastId, bounds: initialBounds } = data.liveSnapshot(params)
    const subscribedRange = params.get('range') || '8h'
    const subscribedStart = initialBounds.start
    const encoder = new TextEncoder()
    let timer: ReturnType<typeof setInterval> | undefined, controller: ReadableStreamDefaultController<Uint8Array> | undefined, closed = false
    const cleanup = () => { if (closed) return; closed = true; if (timer) clearInterval(timer); signal?.removeEventListener('abort', cleanup); streams.delete(cleanup); try { controller?.close() } catch { /* 流已由消费方关闭。 */ } }
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
        const formatBounds = (bounds: typeof initialBounds) => ({ range_start: iso(bounds.start), range_end: iso(bounds.end), end_exclusive: bounds.exclusive })
        const send = (event: string, payload: unknown) => { if (!closed) c.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)) }
        let last = lastId
        send('snapshot', { ...initial, ...formatBounds(initialBounds), snapshot_at: iso(clock()) })
        timer = setInterval(() => {
          const catchup = data.liveCatchup(params, last)
          if ((subscribedRange === 'today' || subscribedRange === 'yesterday') && catchup.bounds.start !== subscribedStart) {
            send('reset', { code: 'range_changed', reason: 'range_changed' })
            cleanup()
            return
          }
          if (catchup.appended.length > 250) {
            send('reset', { code: 'replay_limit', reason: 'replay_limit' })
            cleanup()
            return
          }
          last = catchup.newestId
          if (catchup.appended.length) {
            for (let offset = 0; offset < catchup.appended.length; offset += 50) {
              send('append', { ...formatBounds(catchup.bounds), events: catchup.appended.slice(offset, offset + 50) })
            }
          } else {
            send('heartbeat', { ...formatBounds(catchup.bounds), total_count: catchup.totalCount })
          }
        }, 5000)
        streams.add(cleanup)
        signal?.addEventListener('abort', cleanup, { once: true })
        if (signal?.aborted) cleanup()
      },
      cancel: cleanup,
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } })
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
    if (path === '/startup/status' && method === 'GET') return json({ phase: 'ready', message: '', progress: null })
    if (path === '/auth/session' && method === 'GET') {
      if (!role) return json({ authenticated: false, oidc_login_enabled: false })
      const boundKey = role === 'api_key_viewer' && viewerKeyId ? keyItem(viewerKeyId) : null
      return json({
        authenticated: true,
        role,
        oidc_login_enabled: false,
        ...(boundKey ? { api_key: { id: boundKey.id, display_key: boundKey.displayKey, alias: boundKey.keyAlias } } : {}),
      })
    }
    if (path === '/auth/login' && method === 'POST') { if (body.password !== DEMO_PASSWORD) return error('Invalid password', 401); role = 'admin'; viewerKeyId = null; return json({}) }
    if (path === '/auth/api-key-login' && method === 'POST') {
      const provided = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
      const matchedId = [...keyAliases.keys()].find(id => apiKeySecret(id) === provided)
      if (!matchedId) return error('Invalid API key', 401)
      role = 'api_key_viewer'; viewerKeyId = matchedId; return json({})
    }
    if (path === '/auth/logout' && method === 'POST') { logout(); return json({}) }
    if (!role) return error('Authentication required', 401)
    advanceQuotaRefresh()
    if (path === '/version' && method === 'GET') return json({ version, updateCheckEnabled: false })
    if (path === '/status' && method === 'GET') return json({ running: true, sync_running: true, timezone: DEMO_TIMEZONE, cpa_request_log_access_enabled: false })
    const keyOnly = role === 'api_key_viewer'
    if (keyOnly && !path.startsWith('/key-')) return error('Forbidden', 403)
    if (!keyOnly && path.startsWith('/key-')) return error('Forbidden', 403)
    const viewerScope = keyOnly ? (viewerKeyId ?? 'key-1') : false
    try {
      if (method === 'GET' && (path === '/usage/overview' || path === '/key-overview')) return json(data.overview(p, viewerScope))
      if (method === 'GET' && (path === '/usage/overview/comparisons' || path === '/key-overview/comparisons')) return json(data.comparisons(p, viewerScope))
      if (method === 'GET' && (path === '/usage/overview/realtime' || path === '/key-overview/realtime')) return json(data.realtime(p, viewerScope))
      if (method === 'GET' && (path === '/usage/activity' || path === '/key-activity')) return json(data.activity(p, viewerScope))
      if (method === 'GET' && (path === '/usage/analysis' || path === '/key-analysis')) return json(data.analysis(p, viewerScope))
      if (method === 'GET' && (path === '/usage/analysis/latency' || path === '/key-analysis/latency')) return json(data.latency(data.query(p, viewerScope)))
      if (method === 'GET' && path === '/usage/events') return json(data.page(p))
      if (method === 'GET' && path === '/usage/events/live') return live(p, signal)
      if (method === 'GET' && path === '/usage/events/filters/models') return json({ models: distinct(data.all().map(e => e.model)).sort() })
      if (method === 'GET' && path === '/usage/events/filters/sources') return json({ sources: [...identities.keys()].map(id => ({ value: id, label: identities.get(id)?.alias || id, displayName: identities.get(id)?.alias || id })) })
      if (method === 'GET' && path === '/usage/events/export') {
        const rows = data.query(p).slice().reverse().map(e => ({ id: e.id, timestamp: e.timestamp, api_key: e.api_key || '', cpa_api_key_id: e.keyId,
          source: e.source, source_type: e.source_type || '', auth_index: e.identityId, is_identity_deleted: identities.get(e.identityId)?.deleted ?? false,
          model: e.model, model_alias: e.model_alias || '', response_model: e.response_model || '', reasoning_effort: e.reasoning_effort || '', service_tier: e.service_tier || '',
          effective_service_tier: e.effective_service_tier || '', response_service_tier: e.response_service_tier || '', executor_type: e.executor_type || '',
          result: e.failed ? 'failed' : 'success', status_code: e.status_code, stream: e.stream, endpoint: e.endpoint || '', ttft_ms: e.ttft_ms, latency_ms: e.latency_ms,
          speed_tps: e.speed_tps, client_ip: e.client_ip ?? null, x_forwarded_for: e.x_forwarded_for ?? null, user_agent: e.user_agent ?? null, ...e.tokens,
          cache_read_rate: e.tokens.input_tokens ? e.tokens.cache_read_tokens / e.tokens.input_tokens * 100 : null, cost_usd: e.cost_usd ?? 0 }))
        const format = p.get('format') === 'csv' ? 'csv' : 'json'
        const columns = ['id', 'timestamp', 'api_key', 'cpa_api_key_id', 'source', 'source_type', 'auth_index', 'is_identity_deleted', 'model', 'model_alias', 'response_model', 'reasoning_effort', 'service_tier', 'effective_service_tier', 'response_service_tier', 'executor_type', 'result', 'status_code', 'stream', 'endpoint', 'ttft_ms', 'latency_ms', 'speed_tps', 'client_ip', 'x_forwarded_for', 'user_agent', 'input_tokens', 'output_tokens', 'reasoning_tokens', 'cache_read_tokens', 'cache_creation_tokens', 'cache_read_rate', 'total_tokens', 'cost_usd'] as const
        const text = format === 'json' ? JSON.stringify({ events: rows, total_count: rows.length }, null, 2) : [columns, ...rows.map(e => columns.map(key => e[key]))].map(line => line.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
        return new Response(text, { headers: { 'Content-Type': format === 'json' ? 'application/json' : 'text/csv', 'Content-Disposition': `attachment; filename="usage-events.${format}"` } })
      }
      if (method === 'GET' && path === '/usage/identities') return json({ identities: [...identities.keys()].map(identity).filter(i => i && !i.is_deleted) })
      if (method === 'GET' && path === '/usage/identities/page') {
        let rows = [...identities.keys()].map(identity).filter((i): i is UsageIdentity => !!i && !i.is_deleted)
        if (p.get('auth_type')) rows = rows.filter(i => String(i.auth_type) === p.get('auth_type'))
        const counts = [...new Set(rows.map(i => i.type))].map(type => ({ type, count: rows.filter(i => i.type === type).length }))
        if (p.get('active_only') === 'true') rows = rows.filter(i => !i.disabled)
        if (p.getAll('type').length) rows = rows.filter(i => p.getAll('type').includes(i.type))
        const sort = p.get('sort'); rows.sort((a, b) => sort === 'total_requests' ? b.total_requests - a.total_requests : sort === 'total_tokens' ? b.total_tokens - a.total_tokens : sort === 'last_used_at' ? (b.last_used_at || '').localeCompare(a.last_used_at || '') : (b.priority || 0) - (a.priority || 0))
        const page = Math.max(1, Number(p.get('page')) || 1), size = Math.max(1, Math.min(200, Number(p.get('page_size')) || 50))
        return json({ identities: rows.slice((page - 1) * size, page * size), total_count: rows.length, page, page_size: size, total_pages: Math.ceil(rows.length / size), type_counts: counts })
      }
      const identityMatch = /^\/usage\/identities\/([^/]+)(?:\/(errors|stats\/reset))?$/.exec(path)
      if (identityMatch) {
        const id = decodeURIComponent(identityMatch[1]), state = identities.get(id)
        if (!state) return error('Identity not found', 404)
        if (identityMatch[2] === 'errors' && method === 'GET') {
          const errors = data.all().filter(e => e.identityId === id && e.failed).slice().reverse()
          const cursor = p.get('cursor'), index = cursor ? errors.findIndex(e => e.id === cursor) : -1
          if (cursor && index < 0) return error('Invalid cursor', 400)
          const size = Math.max(1, Math.min(100, Number(p.get('page_size')) || 50)), offset = index + 1, page = errors.slice(offset, offset + size)
          const has_more = offset + size < errors.length
          return json({ events: page.map(e => ({ id: e.id, timestamp: e.timestamp, model: e.model, status_code: 429, body_summary: 'Simulated rate limit', body_truncated: false, retryable: true })), has_more, ...(has_more ? { next_cursor: page.at(-1)!.id } : {}) })
        }
        if (identityMatch[2] === 'stats/reset' && method === 'POST') { state.resetAt = clock(); return json(identity(id)) }
        if (!identityMatch[2] && method === 'PATCH') { state.alias = typeof body.alias === 'string' ? body.alias : null; data.setIdentityAlias(id, state.alias); return json(identity(id)) }
        if (!identityMatch[2] && method === 'GET') return json(identity(id))
      }
      if (method === 'GET' && path === '/usage/api-keys/options') {
        const rows = p.get('scope') === 'realtime' ? data.all().filter(e => e.time >= clock() - (parseInt(p.get('window') || '15') || 15) * 60000) : data.query(p)
        const ids = new Set(rows.map(e => e.keyId)); return json({ options: [...keyAliases.keys()].filter(id => ids.has(id)).map(id => ({ id, label: keyItem(id).label })) })
      }
      if (method === 'GET' && path === '/usage/api-keys') return json({ items: [...keyAliases.keys()].map(id => keyItem(id)) })
      if (method === 'GET' && path === '/usage/api-keys/settings') return json({ items: [...keyAliases.keys()].map(id => ({ ...keyItem(id), apiKey: apiKeySecret(id) })) })
      const keyMatch = /^\/usage\/api-keys\/([^/]+)$/.exec(path)
      if (keyMatch && method === 'PATCH') { const id = decodeURIComponent(keyMatch[1]); if (!keyAliases.has(id)) return error('Key not found', 404); const alias = String(body.keyAlias || ''); keyAliases.set(id, alias); data.setKeyAlias(id, alias); return json(keyItem(id)) }
      if (path === '/auth/sessions' && method === 'GET') return json({ items: [{ id: 'demo-session', kind: 'admin', role: 'admin', source: 'standard', current: true, alias: sessionAlias, loginAt: iso(clock()), lastSeenAt: iso(clock()), expiresAt: iso(clock() + 86400000) }] })
      if (path === '/auth/sessions/demo-session' && method === 'PATCH') { sessionAlias = String(body.alias || ''); return json({ id: 'demo-session', kind: 'admin', role: 'admin', current: true, alias: sessionAlias }) }
      if (path === '/auth/sessions/demo-session' && method === 'DELETE') { logout(); return json({}) }
      if (path === '/credentials/status' && method === 'PATCH') { const names = Array.isArray(body.names) ? body.names.map(String) : []; for (const name of names) { const state = identities.get(name.replace(/\.json$/, '')); if (state) state.disabled = Boolean(body.disabled) } return json({ names, affected: names.filter(n => identities.has(n.replace(/\.json$/, ''))).length }) }
      if (path === '/credentials' && method === 'DELETE') { const names = Array.isArray(body.names) ? body.names.map(String) : []; for (const name of names) { const id = name.replace(/\.json$/, ''), state = identities.get(id); if (state) { state.deleted = true; data.markIdentityDeleted(id) } } return json({ names, affected: names.filter(n => identities.has(n.replace(/\.json$/, ''))).length }) }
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
          return json({ auth_index: id, disabled: found.state.disabled })
        }
        if (targetKind === 'ai-providers' && !AI_PROVIDER_PRIORITY_SUPPORTED_TYPES.has(found.definition.type.toLowerCase())) {
          return error('credential priority is not supported', 409)
        }
        if (typeof body.priority !== 'number' || !Number.isSafeInteger(body.priority)) return error('priority must be a safe integer', 400)
        found.state.priority = body.priority
        return json({ auth_index: id, priority: found.state.priority })
      }
      if (path === '/quota/cache' && method === 'POST') { const ids = Array.isArray(body.auth_indexes) ? body.auth_indexes.map(String) : []; return json({ items: ids.filter(id => identities.has(id)).map(id => ({ auth_index: id, status: 'completed', quota: quota(id), refreshed_at: iso(clock()), expires_at: iso(clock() + 3600000) })) }) }
      if (path === '/quota/refresh' && method === 'POST') { const ids = Array.isArray(body.auth_indexes) ? body.auth_indexes.map(String).filter(id => identities.has(id)) : []; for (const id of ids) quotaValues.set(id, ((quotaValues.get(id) ?? 25) + 3) % 90); return json({ tasks: ids.map(authIndex => ({ authIndex })), rejected: [], accepted: ids.length, skipped: 0, limit: 100 }) }
      if (path === '/quota/inspection' && method === 'POST') { inspectionComplete = true; return json(inspection()) }
      if (path === '/quota/inspection' && method === 'GET') return json(inspection())
      if (path === '/quota/reset' && method === 'POST') { const id = String(body.auth_index || ''); if (!identities.has(id)) return error('Identity not found', 404); quotaValues.set(id, 0); return json({ authIndex: id, windowsReset: 2 }) }
      const quotaMatch = /^\/quota\/(refresh|history|reset-credits|claude-reset-grants)\/([^/]+)(?:\/cycles\/(\d+))?$/.exec(path)
      if (quotaMatch) {
        const id = decodeURIComponent(quotaMatch[2]); if (!identities.has(id)) return error('Identity not found', 404)
        if (quotaMatch[1] === 'refresh' && method === 'GET') return json({ authIndex: id, status: 'completed', quota: quota(id), refreshed_at: iso(clock()), expiresAt: iso(clock() + 3600000) })
        if (quotaMatch[1] === 'reset-credits' && method === 'GET') return json({ authIndex: id, availableCount: 1, credits: [{ id: 'demo-credit', status: 'available', expiresAt: iso(clock() + 86400000) }] })
        if (quotaMatch[1] === 'claude-reset-grants' && method === 'GET') return json({ authIndex: id, status: { eligible: false, atLimit: false, grants: [], availableCount: 0 } })
        if (quotaMatch[1] === 'history' && method === 'DELETE' && quotaMatch[3]) { deletedCycles.add(`${id}:${quotaMatch[3]}`); return json({}) }
        if (quotaMatch[1] === 'history' && method === 'GET') return json(history(id, p.get('window_role') || 'primary'))
      }
      if (path === '/quota/auto-refresh/settings' && method === 'GET') return json(autoRefresh)
      if (path === '/quota/auto-refresh/settings' && method === 'PUT') {
        const settings = body as unknown as QuotaAutoRefreshSettings, schedule = settings.schedule
        if (typeof settings.enabled !== 'boolean' || (settings.enabled && (!schedule || !['minute', 'hour', 'day', 'week'].includes(schedule.unit) || !Number.isSafeInteger(schedule.value) || schedule.value < 1))) return error('Invalid auto-refresh schedule', 400)
        autoRefresh = settings; autoLast = clock(); return json(autoRefresh)
      }
      if (path === '/update/check' && method === 'GET') return json({ currentVersion: version, latestVersion: version, updateAvailable: false, canCompare: true, message: '' })
      if (path === '/models' && method === 'GET') return json({ object: 'list', data: distinct(original.map(e => e.model)).map(id => ({ id, object: 'model', owned_by: 'demo' })) })
      if (path === '/pricing/models' && method === 'GET') return json({ models: [...prices.values()], config_revision: revision })
      if (path === '/pricing/model-options' && method === 'GET') return json({ models: distinct(original.map(e => e.model)).sort() })
      if (path === '/pricing/models' && method === 'PUT') { const config = body as unknown as ModelPricingConfig; if (!config.model || !validPrices(config.base_prices) || !Array.isArray(config.branches) || !Array.isArray(config.conditional_multipliers)) return error('Invalid pricing model', 400); prices.set(config.model, config); return json({ model: config.model, config_revision: ++revision }) }
      if (path === '/pricing/models' && method === 'DELETE') { const model = p.get('model') || ''; if (!prices.delete(model)) return error('Model not found', 404); return json({ config_revision: ++revision }) }
      if (path === '/pricing/recalculations/options' && method === 'GET') {
        const latest = Math.floor((clock() - 1) / 3600000) * 3600000
        const earliest = latest - 30 * 86400000
        return json({ timezone: DEMO_TIMEZONE, earliest_start: iso(earliest), latest_start: iso(latest), step_seconds: 3600, max_days: 30, config_revision: revision })
      }
      if (path === '/pricing/recalculations/current' && method === 'GET') return json(task)
      if (path === '/pricing/recalculations' && method === 'POST') {
        if (Number(body.config_revision) !== revision) {
          return json({
            error: 'Pricing configuration changed',
            code: 'pricing_changed',
            message: 'Pricing configuration changed',
            fields: [{ path: 'config_revision', code: 'invalid' }],
          }, 409)
        }
        const start = Date.parse(String(body.start_at)); if (!Number.isFinite(start)) return error('Invalid start', 400)
        const rows = data.all().filter(e => e.time >= start)
        for (const row of rows) { const config = prices.get(row.model); if (!config) { row.cost_available = !row.tokens.input_tokens && !row.tokens.output_tokens && !row.tokens.cache_read_tokens && !row.tokens.cache_creation_tokens; row.cost_usd = 0; continue }
          row.cost_usd = priceEvent(row, config)
          row.cost_available = true }
        task = { task_id: `demo-recalculation-${++taskSeq}`, status: 'completed', stage: 'finalizing', start_at: iso(start), end_at: iso(clock()), config_revision: revision, processed_count: rows.length, total_count: rows.length, updated_at: iso(clock()), error: null }
        return json({ started: true, task })
      }
      if (path === '/pricing/sync/fetch' && method === 'GET') {
        // 模拟来源快照与本地配置独立，不进行真实第三方请求。
        const source = p.get('source'); if (source !== 'models-dev' && source !== 'litellm') return error('Invalid source', 400)
        const factor = source === 'models-dev' ? 1.1 : 0.9
        return json({ source, matches: models.map((model, i) => {
          const snapshot = defaultPrice(model, i), multiplier = model === DEEPSEEK_FLASH ? 1 : factor, base = snapshot.base_prices
          return { model, matched_model: model, provider: 'demo', pricing_style: snapshot.pricing_style,
            base_prices: { input: decimal(base.input * multiplier), output: decimal(base.output * multiplier), cache_read: decimal(base.cache_read * multiplier), cache_write: decimal(base.cache_write * multiplier) } }
        }), unmatched_models: [] })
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
        return json({ models: [...prices.values()], config_revision: ++revision })
      }
      return error(`Unsupported demo endpoint: ${method} ${path}`, 501)
    } catch (e) { if (e instanceof Error && e.message === 'invalid range') return error('Invalid range', 400); throw e }
  }
  return { request, data, close: logout }
}

export const demoTransport = createDemoTransport()
