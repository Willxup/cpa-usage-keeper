import { describe, expect, it } from 'vitest'
import { activityBuckets } from '../activity'
import { demoIdentities } from '../catalog'
import { createDemoTransport, DEMO_PASSWORD } from '../transport'
import type { UsageIdentitiesPageResponse, UsageEvent, UsageQuotaCheckResponse, UsageQuotaRow } from '@/lib/types'

const base = '/api/v1'
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })
const open = async (now: number) => {
  const demo = createDemoTransport(() => now)
  await demo.request(base + '/auth/login', post({ password: DEMO_PASSWORD }))
  const get = async (path: string) => (await demo.request(base + path)).json()
  return { demo, get }
}

describe('rich demo scenarios', () => {
  it('keeps plan edits local to one demo account, pool and cycle', async () => {
    const { demo, get } = await open(Date.parse('2026-11-13T12:00:00Z'))
    const path = '/quota/history/antigravity-ultra'
    const original = await get(path)
    const cycle = original.cycles[0]
    const edit = `${base}${path}/cycles/${cycle.id}/subscription-plan`
    const save = (body: unknown) => demo.request(edit, { method: 'PUT', body: JSON.stringify(body) })
    expect(original.subscription_plan_options).toEqual(['free', 'pro', 'ultra-lite', 'ultra'])
    expect((await save({})).status).toBe(400)
    expect((await save({ plan: 'max-20x' })).status).toBe(400)
    expect(await (await save({ plan: 'free' })).json()).toEqual({ plan: 'free', automatic: 'ultra', mixed: false, overridden: true })
    const updated = await get(path)
    expect(updated.cycles[0].subscription_plan.plan).toBe('free')
    expect(updated.cycles[1]).toEqual(original.cycles[1])
    expect((await get(path + '?window_role=claude_gpt_5h')).cycles[0].subscription_plan).toEqual(cycle.subscription_plan)
    expect(await (await save({ plan: null })).json()).toEqual(cycle.subscription_plan)
    await demo.request(edit.replace('/subscription-plan', ''), { method: 'DELETE' })
    expect((await save({ plan: 'ultra' })).status).toBe(404)
    demo.close()
  })

  it('counts enabled identities in every provider type before filtering the page by type', async () => {
    const { demo, get } = await open(Date.parse('2026-11-13T12:00:00Z'))
    for (const [authType, expected] of [
      [1, { codex: 3, claude: 2, antigravity: 2 }],
      [2, { openai: 4, claude: 1, gemini: 1, xai: 1 }],
    ] as const) {
      const page: UsageIdentitiesPageResponse = await get(`/usage/identities/page?auth_type=${authType}&active_only=true&type=claude`)
      expect(Object.fromEntries(page.type_counts!.map(row => [row.type, row.count]))).toEqual(expected)
      expect(page.total_count).toBe(expected.claude)
      expect(page.identities.every(row => row.type === 'claude' && !row.disabled)).toBe(true)
    }
    demo.close()
  })

  it('keeps enabled identities, compatible models, metadata, expired/paused catalog entries and provider capabilities consistent', async () => {
    const now = Date.parse('2026-11-13T12:00:00Z'), { demo, get } = await open(now)
    const identities = (await get('/usage/identities')).identities
    expect(identities).toHaveLength(demoIdentities.length)
    expect(identities.some((item: { id: string }) => item.id === 'openai-paused')).toBe(false)
    expect(identities.some((item: { id: string }) => item.id === 'antigravity-free')).toBe(false)
    expect(identities.find((item: { id: string }) => item.id === 'claude-paused')).toMatchObject({ type: 'claude', provider: 'claude', auth_type: 2, disabled: true })
    const credentialPage = await get('/usage/identities/page?auth_type=1&sort=priority')
    expect(credentialPage.identities.map((item: { id: string }) => item.id)).toEqual([
      'codex-pro20', 'claude-max20', 'codex-plus', 'claude-pro', 'codex-paused', 'codex-expired',
      'antigravity-ultra', 'antigravity-pro',
    ])

    for (const definition of demoIdentities) {
      const identity = identities.find((item: { id: string }) => item.id === definition.id)
      expect(identity).toMatchObject({ type: definition.type, provider: definition.provider, auth_type: definition.authType, disabled: !!definition.disabled })
      if (definition.plan) expect(identity.subscription).toEqual({ provider: definition.provider, plan: definition.plan })
      const rows = demo.data.all().filter(event => event.identityId === definition.id)
      if (definition.disabled) expect(rows).toHaveLength(0)
      else if (definition.quotaErrorStatus) {
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.every(event => event.failed && event.status_code === definition.quotaErrorStatus && event.tokens.total_tokens === 0)).toBe(true)
      } else {
        for (const range of ['today', 'yesterday']) expect(demo.data.query(new URLSearchParams({ range, source: definition.id })).length).toBeGreaterThan(0)
        expect(rows.some(event => event.time >= now - 15 * 60000)).toBe(true)
        expect(rows.every(event => definition.models.includes(event.model))).toBe(true)
      }
    }
    expect(new Set(identities.filter((item: { disabled: boolean }) => !item.disabled).map((item: { total_requests: number }) => item.total_requests)).size).toBeGreaterThan(3)
    expect(identities.find((item: { id: string }) => item.id === 'codex-pro20').subscription.plan).toBe('pro-20x')
    expect(identities.find((item: { id: string }) => item.id === 'claude-max20').subscription.plan).toBe('max-20x')
    expect(identities.find((item: { id: string }) => item.id === 'antigravity-ultra').subscription.plan).toBe('ultra')

    // 校验按厂商/模型精准生成的元数据（Speed Mode、Endpoint、Reasoning Effort）。
    const allEvents = demo.data.query(new URLSearchParams('range=today'))
    const openaiEvent = allEvents.find(row => row.model.startsWith('gpt-') && !row.failed)!
    for (const field of ['reasoning_effort', 'service_tier', 'effective_service_tier', 'response_service_tier', 'executor_type', 'endpoint', 'response_model', 'client_ip', 'x_forwarded_for', 'user_agent'] as const) {
      expect(openaiEvent[field], field).toBeTruthy()
    }
    expect(openaiEvent.client_ip).toMatch(/^192\.0\.2\./)
    expect(openaiEvent.x_forwarded_for).toMatch(/^198\.51\.100\.\d+, 203\.0\.113\.\d+$/)

    const nonOpenAI = allEvents.filter(row => !row.model.startsWith('gpt-'))
    expect(nonOpenAI.length).toBeGreaterThan(0)
    for (const row of nonOpenAI) {
      expect(row.service_tier).toBe('')
      expect(row.effective_service_tier).toBe('')
      expect(row.response_service_tier).toBe('')
    }

    const geminiEvents = allEvents.filter(row => row.model.startsWith('gemini-'))
    expect(geminiEvents.length).toBeGreaterThan(0)
    for (const row of geminiEvents) {
      expect(row.stream).toBe(true)
      expect(row.endpoint).toBe(`POST /v1beta/models/${row.model}:streamGenerateContent`)
      expect(['low', 'medium', 'high']).toContain(row.reasoning_effort)
    }

    const fable = allEvents.find(row => row.model === 'claude-fable-5-2')!
    expect(['low', 'medium', 'high', 'xhigh', 'max']).toContain(fable.reasoning_effort)
    const sonnet = allEvents.find(row => row.model === 'claude-sonnet-5-5')!
    expect(['low', 'medium', 'high']).toContain(sonnet.reasoning_effort)
    const grok = allEvents.find(row => row.model === 'grok-4.7')!
    expect(['low', 'medium', 'high', 'xhigh']).toContain(grok.reasoning_effort)
    const qwen = allEvents.find(row => row.model === 'qwen4-max-preview')!
    expect(qwen.response_model).toBe('qwen4-max-preview')
    expect(['low', 'medium', 'xhigh']).toContain(qwen.reasoning_effort)
    const kimi = allEvents.find(row => row.model === 'kimi-k3.1-pro')!
    expect(['low', 'high', 'max']).toContain(kimi.reasoning_effort)

    expect(allEvents.some(row => row.model === 'gpt-6.1-sol' && row.effective_service_tier === 'ultrafast')).toBe(true)

    const todayPage = (await get('/usage/events?range=today&page_size=20')).events as UsageEvent[]
    for (const event of todayPage) expect(event.source_type).toBe(demoIdentities.find(item => item.id === event.auth_index)!.type)
    const sampleEvent = todayPage[0]
    const generated = allEvents.find(row => row.id === sampleEvent.id)!
    for (const field of ['source_type', 'client_ip', 'x_forwarded_for', 'user_agent', 'reasoning_effort', 'service_tier', 'executor_type', 'response_model', 'endpoint'] as const) {
      expect(sampleEvent[field]).toBe(generated[field])
    }
    expect((await get('/status')).cpa_request_log_access_enabled).toBe(false)
    demo.close()
  })

  it.each([
    [2026, 2, 8, 0, 0], [2026, 2, 8, 0, 1], [2026, 2, 8, 12, 0],
    [2026, 10, 1, 1, 30], [2026, 10, 13, 23, 59],
  ])('derives both daily totals from events without future rows at UTC %i-%i-%i %i:%i', async (year, month, day, hour, minute) => {
    const now = Date.UTC(year, month, day, hour, minute), { demo, get } = await open(now)
    expect(demo.data.all().every(event => event.time <= now)).toBe(true)
    for (const range of ['today', 'yesterday']) {
      const overview = await get('/usage/overview?range=' + range)
      const events = demo.data.query(new URLSearchParams({ range }))
      const sum = events.reduce((total, row) => total + row.tokens.total_tokens, 0)
      expect(sum).toBeGreaterThan(500000000)
      expect(overview.usage.total_tokens).toBe(sum)
      expect(overview.usage.total_requests).toBe(events.length)
      expect(events.every(({ tokens }) => tokens.total_tokens === tokens.input_tokens + tokens.output_tokens && tokens.cache_read_tokens + tokens.cache_creation_tokens <= tokens.input_tokens && tokens.reasoning_tokens <= tokens.output_tokens)).toBe(true)
    }
    demo.close()
  })

  it('returns canonical 364-block activity with aligned UTC boundaries and block totals', async () => {
    const now = Date.UTC(2026, 2, 8, 12, 34, 17), { demo, get } = await open(now)
    for (const [window, grain] of [['day', 'short'], ['week', 'medium'], ['month', 'long'], ['year', 'daily'], ['today', 'short'], ['yesterday', 'short']]) {
      const activity = await get('/usage/activity?window=' + window), blocks = activity.blocks
      expect(activity).toMatchObject({ rows: 7, columns: 52, grain, timezone: 'UTC' })
      expect(blocks).toHaveLength(364)
      expect(activity.window_start).toBe(blocks[0].start_time)
      expect(activity.window_end).toBe(blocks.at(-1).end_time)
      for (let i = 0; i < blocks.length; i++) {
        if (i) expect(blocks[i].start_time).toBe(blocks[i - 1].end_time)
        expect(blocks[i].rate).toBe(blocks[i].success + blocks[i].failure ? blocks[i].success / (blocks[i].success + blocks[i].failure) : -1)
      }
      expect(activity.bucket_seconds).toBe(Math.max(...blocks.map((b: { start_time: string; end_time: string }) => (Date.parse(b.end_time) - Date.parse(b.start_time)) / 1000)))
      if (window === 'week' || window === 'month') expect(Date.parse(activity.window_end) - Date.parse(activity.window_start)).toBe((window === 'week' ? 7 : 30) * 86400000)
      expect(blocks.reduce((n: number, b: { total_tokens: number }) => n + b.total_tokens, 0)).toBe(activity.total_tokens)
      expect(blocks.reduce((n: number, b: { success: number; failure: number }) => n + b.success + b.failure, 0)).toBe(activity.total_success + activity.total_failure)
    }
    const yesterday = await get('/usage/activity?window=yesterday')
    expect(yesterday.total_tokens).toBe((await get('/usage/overview?range=yesterday')).usage.total_tokens)
    expect(activityBuckets('day', Date.parse('2026-03-08T00:00:00Z'))[0].start).toBe(Date.parse('2026-03-07T00:00:00Z'))
    demo.close()
  })

  it('normalizes provider quotas, window usage stats, paused zero usage and Codex/Claude quota history', async () => {
    const { demo, get } = await open(Date.parse('2026-11-13T12:00:00Z'))
    const quotas = await (await demo.request(base + '/quota/cache', post({
      auth_indexes: ['codex-pro20', 'claude-max20', 'codex-plus', 'claude-pro', 'antigravity-ultra', 'antigravity-pro', 'antigravity-free', 'codex-paused', 'codex-expired'],
    }))).json()
    const byId = new Map<string, { status: string; http_status_code?: number; quota?: UsageQuotaCheckResponse }>(
      quotas.items.map((item: { auth_index: string; status: string; http_status_code?: number; quota?: UsageQuotaCheckResponse }) => [item.auth_index, item]),
    )
    expect(byId.has('antigravity-free')).toBe(false)

    // Codex Pro (pro-20x / pro-5x) 与 Claude Max 20x 仅返回周限额（无 5h）；Plus / Pro 保留 5h + Weekly
    const codexPro = byId.get('codex-pro20')!.quota!
    expect(codexPro.rateLimitResetCreditsAvailableCount).toBe(2)
    expect(codexPro.quota.map((row: UsageQuotaRow) => [row.key, row.label])).toEqual([
      ['rate_limit.primary_window', 'Weekly'],
    ])
    expect(codexPro.quota[0].window?.seconds).toBe(604800)
    expect(codexPro.quota[0].window_usage_tokens).toBeGreaterThan(0)
    expect(codexPro.quota[0].window_usage_cost).toBeGreaterThan(0)

    const codexPlus = byId.get('codex-plus')!.quota!
    expect(codexPlus.quota.map((row: UsageQuotaRow) => [row.key, row.label])).toEqual([
      ['rate_limit.primary_window', '5h'],
      ['rate_limit.secondary_window', 'Weekly'],
    ])

    const claudeMax = byId.get('claude-max20')!.quota!
    expect(claudeMax.quota.map((row: UsageQuotaRow) => [row.key, row.label])).toEqual([
      ['seven_day', 'Weekly'],
    ])
    expect(claudeMax.quota[0].window?.seconds).toBe(604800)
    expect(claudeMax.quota[0].window_usage_tokens).toBeGreaterThan(0)
    expect(claudeMax.quota[0].window_usage_cost).toBeGreaterThan(0)

    const claudePro = byId.get('claude-pro')!.quota!
    expect(claudePro.quota.map((row: UsageQuotaRow) => [row.key, row.label])).toEqual([
      ['five_hour', '5h'],
      ['seven_day', 'Weekly'],
    ])

    // Antigravity：对齐 main（6eeb0462），Ultra 与 Pro 均仅返回 Gemini Models 与 Claude and GPT models 两个规范分组
    for (const id of ['antigravity-ultra', 'antigravity-pro']) {
      const ag = byId.get(id)!.quota!
      expect(ag.quota.every((row: UsageQuotaRow) => row.scope === 'quota_group' && typeof row.groupKey === 'string' && typeof row.groupLabel === 'string' && typeof row.remainingFraction === 'number' && row.usedPercent === undefined)).toBe(true)
      expect(ag.quota.some((row: UsageQuotaRow) => row.groupKey === 'antigravity-gemini-models')).toBe(true)
      expect(ag.quota.some((row: UsageQuotaRow) => row.groupKey === 'antigravity-gemini-4-argon')).toBe(false)
      expect(ag.quota.some((row: UsageQuotaRow) => row.groupKey === 'antigravity-claude-and-gpt-models')).toBe(true)
      expect(ag.quota).toHaveLength(4)
      expect(ag.quota.find((row: UsageQuotaRow) => row.key === 'bucket.antigravity-gemini-models.gemini-5h')!.window_usage_tokens).toBeGreaterThan(0)
      expect(ag.quota.find((row: UsageQuotaRow) => row.key === 'bucket.antigravity-gemini-models.gemini-weekly')!.window_usage_cost).toBeGreaterThan(0)
    }

    // 禁用凭据 codex-paused (pro-5x) 同样无 5h 限额、零消耗自洽，Quota History 无虚假扣点
    const paused = byId.get('codex-paused')!.quota!
    expect(paused.quota.map((row: UsageQuotaRow) => [row.key, row.label])).toEqual([
      ['rate_limit.primary_window', 'Weekly'],
    ])
    expect(paused.quota.every((row: UsageQuotaRow) => row.usedPercent === 0 && row.window_usage_tokens === 0 && row.window_usage_cost === 0)).toBe(true)
    const pausedHistory = await get('/quota/history/codex-paused')
    expect(pausedHistory.windows).toHaveLength(1)
    expect(pausedHistory.windows[0]).toMatchObject({ window_role: 'primary', window_kind: 'weekly', window_seconds: 604800 })
    expect(pausedHistory.cycles[0].last_remaining_percent).toBe(100)
    expect(pausedHistory.cycles[0].transitions).toEqual([])
    expect(pausedHistory.cycles[1].last_remaining_percent).toBe(100)
    expect(pausedHistory.cycles[1].transitions).toEqual([])

    // 失效演示凭据在 cache 返回 failed 401
    expect(byId.get('codex-expired')).toMatchObject({ status: 'failed', http_status_code: 401 })

    // Codex、Claude 与 Antigravity Quota History 区间统计校验，不支持的窗口角色返回 400
    expect((await demo.request(base + '/quota/history/antigravity-ultra?window_role=primary')).status).toBe(400)
    const agHistory = await get('/quota/history/antigravity-ultra')
    expect(agHistory.range_start).toBe('2026-08-15T00:00:00.000Z')
    expect(agHistory.windows.map((w: { window_role: string; group_label?: string }) => [w.window_role, w.group_label])).toEqual([
      ['gemini_5h', 'Gemini'],
      ['gemini_weekly', 'Gemini'],
      ['claude_gpt_5h', 'Claude & GPT'],
      ['claude_gpt_weekly', 'Claude & GPT'],
    ])
    expect(agHistory.selected_window).toMatchObject({ window_role: 'gemini_5h', group_key: 'antigravity-gemini-models' })
    expect(agHistory.cycles[0].usage_ready).toBe(true)
    expect(agHistory.cycles[0].usage.total_tokens).toBeGreaterThan(0)
    expect(agHistory.cycles[0].last_remaining_percent).toBe(Math.round(byId.get('antigravity-ultra')!.quota!.quota[0].remainingFraction! * 100))
    const agClaudePoolHistory = await get('/quota/history/antigravity-ultra?window_role=claude_gpt_5h')
    expect(agClaudePoolHistory.cycles[0].last_remaining_percent).toBe(100)
    expect(agClaudePoolHistory.cycles[0].transitions).toEqual([])
    expect((await demo.request(base + '/quota/history/codex-pro20?window_role=invalid')).status).toBe(400)
    expect((await get('/quota/history/codex-pro20?window_role=secondary')).selected_window).toBeNull()
    expect((await get('/quota/history/claude-max20?window_role=primary')).selected_window).toBeNull()
    expect(new Set(['codex-pro20', 'claude-max20', 'codex-plus'].map(id => byId.get(id)!.quota!.quota[0].usedPercent)).size).toBe(3)
    for (const id of ['codex-pro20', 'claude-max20', 'codex-plus']) {
      const q = byId.get(id)!.quota!.quota[0]
      const history = await get(`/quota/history/${id}`), cycle = history.cycles[0]
      expect(cycle.last_remaining_percent).toBe(100 - q.usedPercent!)
      expect(cycle.reset_at).toBe(q.resetAt)
      expect(cycle.observation_count).toBe(cycle.transitions.length + 1)
      expect(cycle.transitions.some((t: { is_direct: boolean }) => t.is_direct)).toBe(true)
      expect(cycle.transitions.some((t: { is_direct: boolean }) => !t.is_direct)).toBe(true)
      let previous = 100
      for (const [index, transition] of cycle.transitions.entries()) {
        expect(transition.from_remaining_percent).toBe(previous)
        expect(transition.percentage_points).toBe(transition.from_remaining_percent - transition.to_remaining_percent)
        expect(transition.is_direct).toBe(transition.percentage_points === 1)
        const from = Date.parse(transition.interval_started_at), to = Date.parse(transition.interval_ended_at)
        const rows = demo.data.all().filter(event => event.identityId === id && event.time >= from && (index === cycle.transitions.length - 1 ? event.time <= to : event.time < to))
        const tokens = rows.reduce((n, event) => n + event.tokens.total_tokens, 0)
        expect(transition.usage.total_tokens).toBe(tokens)
        expect(tokens).toBeGreaterThan(0)
        expect(transition.tokens_per_point).toBe(tokens / transition.percentage_points)
        expect(transition.cost_per_point).toBeCloseTo(transition.usage.total_cost_usd / transition.percentage_points, 8)
        previous = transition.to_remaining_percent
      }
      expect(previous).toBe(cycle.last_remaining_percent)
      expect(cycle.transitions.reduce((n: number, t: { usage: { total_tokens: number } }) => n + t.usage.total_tokens, 0)).toBe(cycle.usage.total_tokens)
      expect(new Set(cycle.transitions.map((t: { tokens_per_point: number }) => t.tokens_per_point)).size).toBeGreaterThan(2)
    }
    demo.close()
  })
})
