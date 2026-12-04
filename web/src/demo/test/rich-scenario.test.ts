import { describe, expect, it } from 'vitest'
import { activityBuckets } from '../activity'
import { demoIdentities } from '../catalog'
import { createDemoTransport, DEMO_PASSWORD } from '../transport'

const base = '/api/v1'
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })
const open = async (now: number) => {
  const demo = createDemoTransport(() => now)
  await demo.request(base + '/auth/login', post({ password: DEMO_PASSWORD }))
  const get = async (path: string) => (await demo.request(base + path)).json()
  return { demo, get }
}

describe('rich demo scenarios', () => {
  it('keeps enabled identities, compatible models, metadata and disabled catalog entries consistent', async () => {
    const now = new Date(2026, 10, 13, 12).getTime(), { demo, get } = await open(now)
    const identities = (await get('/usage/identities')).identities
    expect(identities).toHaveLength(demoIdentities.length)
    for (const definition of demoIdentities) {
      const identity = identities.find((item: { id: string }) => item.id === definition.id)
      expect(identity).toMatchObject({ type: definition.type, provider: definition.provider, auth_type: definition.authType, disabled: !!definition.disabled })
      if (definition.plan) expect(identity.subscription).toEqual({ provider: definition.provider, plan: definition.plan })
      const rows = demo.data.all().filter(event => event.identityId === definition.id)
      if (definition.disabled) expect(rows).toHaveLength(0)
      else {
        for (const range of ['today', 'yesterday']) expect(demo.data.query(new URLSearchParams({ range, source: definition.id })).length).toBeGreaterThan(0)
        expect(rows.some(event => event.time >= now - 15 * 60000)).toBe(true)
        expect(rows.every(event => definition.models.includes(event.model))).toBe(true)
      }
    }
    expect(new Set(identities.filter((item: { disabled: boolean }) => !item.disabled).map((item: { total_requests: number }) => item.total_requests)).size).toBeGreaterThan(3)
    expect(identities.find((item: { id: string }) => item.id === 'codex-pro20').subscription.plan).toBe('pro-20x')
    expect(identities.find((item: { id: string }) => item.id === 'claude-max20').subscription.plan).toBe('max-20x')
    expect(identities.find((item: { id: string }) => item.id === 'antigravity-ultra').subscription.plan).toBe('ultra')
    const event = (await get('/usage/events?range=today&page_size=1')).events[0]
    for (const field of ['reasoning_effort', 'service_tier', 'effective_service_tier', 'response_service_tier', 'executor_type', 'endpoint', 'response_model', 'client_ip', 'x_forwarded_for', 'user_agent']) expect(event[field], field).toBeTruthy()
    expect(event.client_ip).toMatch(/^192\.0\.2\./)
    expect(event.x_forwarded_for).toMatch(/^198\.51\.100\.\d+, 203\.0\.113\.\d+$/)
    const qwen = demo.data.all().find(row => row.model === 'qwen4-max-preview')!
    expect(qwen.response_model).toBe('qwen4-max-preview')
    expect(['low', 'medium', 'xhigh']).toContain(qwen.reasoning_effort)
    expect(demo.data.all().some(row => row.model === 'gpt-6.1-sol' && row.effective_service_tier === 'ultrafast')).toBe(true)
    const exported = (await get('/usage/events/export?range=today&format=json')).events.find((row: { id: string }) => row.id === event.id)
    for (const field of ['client_ip', 'x_forwarded_for', 'user_agent', 'reasoning_effort', 'service_tier', 'executor_type', 'response_model']) expect(exported[field]).toBe(event[field])
    expect((await get('/status')).cpa_request_log_access_enabled).toBe(false)
    demo.close()
  })

  it.each([
    [2026, 2, 8, 0, 0], [2026, 2, 8, 0, 1], [2026, 2, 8, 12, 0],
    [2026, 10, 1, 1, 30], [2026, 10, 13, 23, 59],
  ])('derives both daily totals from events without future rows at local %i-%i-%i %i:%i', async (year, month, day, hour, minute) => {
    const now = new Date(year, month, day, hour, minute).getTime(), { demo, get } = await open(now)
    expect(demo.data.all().every(event => event.time <= now)).toBe(true)
    for (const range of ['today', 'yesterday']) {
      const overview = await get('/usage/overview?range=' + range)
      const exported = await get(`/usage/events/export?range=${range}&format=json`)
      const sum = exported.events.reduce((total: number, row: { total_tokens: number }) => total + row.total_tokens, 0)
      expect(sum).toBeGreaterThan(500000000)
      expect(overview.usage.total_tokens).toBe(sum)
      expect(overview.usage.total_requests).toBe(exported.total_count)
      expect(exported.events.every((row: { input_tokens: number; output_tokens: number; total_tokens: number; cache_read_tokens: number; cache_creation_tokens: number; reasoning_tokens: number }) => row.total_tokens === row.input_tokens + row.output_tokens && row.cache_read_tokens + row.cache_creation_tokens <= row.input_tokens && row.reasoning_tokens <= row.output_tokens)).toBe(true)
    }
    demo.close()
  })

  it('returns canonical 364-block activity with aligned boundaries and block totals', async () => {
    const now = new Date(2026, 2, 8, 12, 34, 17).getTime(), { demo, get } = await open(now)
    for (const [window, grain] of [['day', 'short'], ['week', 'medium'], ['month', 'long'], ['year', 'daily'], ['today', 'short'], ['yesterday', 'short']]) {
      const activity = await get('/usage/activity?window=' + window), blocks = activity.blocks
      expect(activity).toMatchObject({ rows: 7, columns: 52, grain })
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
    expect(activityBuckets('day', Date.parse('2026-03-08T16:00:00Z'))[0].start).toBe(Date.parse('2026-03-07T16:00:00Z'))
    demo.close()
  })

  it('derives nonuniform direct and multi-point quota transitions from actual interval events', async () => {
    const { demo, get } = await open(new Date(2026, 10, 13, 12).getTime())
    const quotas = await (await demo.request(base + '/quota/cache', post({ auth_indexes: ['codex-pro20', 'claude-max20', 'antigravity-ultra'] }))).json()
    expect(new Set(quotas.items.map((item: { quota: { quota: Array<{ usedPercent: number }> } }) => item.quota.quota[0].usedPercent)).size).toBe(3)
    for (const item of quotas.items) {
      const history = await get(`/quota/history/${item.auth_index}?window_role=primary`), cycle = history.cycles[0]
      expect(cycle.last_remaining_percent).toBe(100 - item.quota.quota[0].usedPercent)
      expect(cycle.reset_at).toBe(item.quota.quota[0].resetAt)
      expect(cycle.observation_count).toBe(cycle.transitions.length + 1)
      expect(cycle.transitions.some((t: { is_direct: boolean }) => t.is_direct)).toBe(true)
      expect(cycle.transitions.some((t: { is_direct: boolean }) => !t.is_direct)).toBe(true)
      let previous = 100
      for (const [index, transition] of cycle.transitions.entries()) {
        expect(transition.from_remaining_percent).toBe(previous)
        expect(transition.percentage_points).toBe(transition.from_remaining_percent - transition.to_remaining_percent)
        expect(transition.is_direct).toBe(transition.percentage_points === 1)
        const from = Date.parse(transition.interval_started_at), to = Date.parse(transition.interval_ended_at)
        const rows = demo.data.all().filter(event => event.identityId === item.auth_index && event.time >= from && (index === cycle.transitions.length - 1 ? event.time <= to : event.time < to))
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
