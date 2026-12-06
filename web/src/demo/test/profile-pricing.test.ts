import { describe, expect, it } from 'vitest'
import { demoIdentities } from '../catalog'
import profile from '../latency-profile.json'
import { DEEPSEEK_FLASH, priceEvent } from '../pricing'
import { generateSamples } from '../scenario'
import { createDemoTransport, DEMO_PASSWORD } from '../transport'
import type { DemoEvent } from '../data'
import type { ModelPricingConfig } from '@/lib/types'

const base = '/api/v1'
const nowAtNoon = Date.parse('2026-11-13T04:00:00Z')
const write = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) })
const quantile = (values: number[], p: number) => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]
const correlation = (x: number[], y: number[]) => {
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
  const mx = mean(x), my = mean(y)
  const covariance = x.reduce((n, v, i) => n + (v - mx) * (y[i] - my), 0)
  const variance = (v: number[], m: number) => v.reduce((n, item) => n + (item - m) ** 2, 0)
  return covariance / Math.sqrt(variance(x, mx) * variance(y, my))
}
const open = async (clock: () => number) => {
  const demo = createDemoTransport(clock), req = (path: string, init?: RequestInit) => demo.request(base + path, init)
  await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
  const get = async (path: string) => (await req(path)).json()
  return { demo, req, get }
}

describe('demo joint profile and pricing', () => {
  it('replays a bounded numeric aggregate with realistic correlated latency and decode output', () => {
    expect(profile.cells.length).toBeGreaterThan(100)
    expect(profile.cells.every(cell => cell.length === 4 && cell[0] >= 20 && cell.slice(1).every(n => Number.isInteger(n) && n > 0))).toBe(true)
    const samples = generateSamples(nowAtNoon)
    expect(samples).toEqual(generateSamples(nowAtNoon))
    const rows = samples.filter(row => !row.failed), ttft = rows.map(row => row.ttft_ms), latency = rows.map(row => row.latency_ms)
    const gap = rows.map(row => row.latency_ms - row.ttft_ms), output = rows.map(row => row.output_tokens)
    expect(gap.every(value => value > 0)).toBe(true)
    expect(quantile(ttft, 0.5)).toBeGreaterThan(1800)
    expect(quantile(ttft, 0.5)).toBeLessThan(5000)
    expect(quantile(ttft, 0.95)).toBeGreaterThan(12000)
    expect(quantile(ttft, 0.95)).toBeLessThan(30000)
    expect(quantile(latency, 0.5)).toBeGreaterThan(4500)
    expect(quantile(latency, 0.5)).toBeLessThan(11000)
    expect(quantile(latency, 0.95)).toBeGreaterThan(25000)
    expect(quantile(latency, 0.95)).toBeLessThan(70000)
    expect(quantile(latency, 0.99)).toBeGreaterThan(60000)
    expect(correlation(ttft, latency)).toBeGreaterThan(0.35)
    expect(correlation(ttft, latency)).toBeLessThan(0.85)
    expect(correlation(gap, output)).toBeGreaterThan(0.4)
    const decodeSpeed = rows.map(row => row.output_tokens * 1000 / (row.latency_ms - row.ttft_ms))
    expect(quantile(decodeSpeed, 0.5)).toBeGreaterThan(45)
    expect(quantile(decodeSpeed, 0.5)).toBeLessThan(120)
  })

  it('returns correlated, bounded points through the latency diagnostics API', async () => {
    const { demo, get } = await open(() => nowAtNoon)
    const diagnostics = await get('/usage/analysis/latency?range=today')
    const valid = demo.data.query(new URLSearchParams('range=today')).filter(e => !e.failed && (e.ttft_ms ?? 0) > 0 && e.latency_ms > 0)
    expect(diagnostics.total_points).toBe(valid.length)
    expect(diagnostics.sampled).toBe(true)
    expect(diagnostics.points).toHaveLength(500)
    const points: Array<{ ttft_ms: number; latency_ms: number }> = diagnostics.points
    expect(points.every(point => point.ttft_ms > 0 && point.latency_ms >= point.ttft_ms)).toBe(true)
    const r = correlation(points.map(point => point.ttft_ms), points.map(point => point.latency_ms))
    expect(r).toBeGreaterThan(0.25)
    expect(r).toBeLessThan(0.9)
    expect(diagnostics.p95_latency_ms).toBeGreaterThan(25000)
    demo.close()
  })

  it('keeps high but varying cache rates representative for each model and enabled normal identity', async () => {
    const { demo } = await open(() => nowAtNoon)
    const rows = demo.data.query(new URLSearchParams('range=7d'))
    const rate = (events: DemoEvent[]) => events.reduce((sum, e) => sum + e.tokens.cache_read_tokens, 0) / events.reduce((sum, e) => sum + e.tokens.input_tokens, 0)
    for (const identity of demoIdentities.filter(item => !item.disabled && !item.quotaErrorStatus)) {
      const events = rows.filter(row => row.identityId === identity.id)
      expect(events.length, identity.id).toBeGreaterThan(0)
      expect(rate(events), identity.id).toBeGreaterThan(0.9)
      expect(rate(events), identity.id).toBeLessThan(0.95)
    }
    for (const model of new Set(rows.filter(r => !r.failed || r.tokens.input_tokens > 0).map(row => row.model))) {
      const events = rows.filter(row => row.model === model && row.tokens.input_tokens > 0)
      expect(rate(events), model).toBeGreaterThan(0.9)
      expect(rate(events), model).toBeLessThan(0.95)
    }
    const rates = rows.filter(row => row.tokens.input_tokens > 0).map(row => row.tokens.cache_read_tokens / row.tokens.input_tokens)
    expect(Math.min(...rates)).toBeGreaterThan(0.85)
    expect(Math.min(...rates)).toBeLessThan(0.9)
    expect(Math.max(...rates)).toBeGreaterThan(0.95)
    demo.close()
  })

  it('returns Antigravity credentials without a Kimi credential, UTC timezone and the exact DeepSeek model across APIs', async () => {
    const { demo, get } = await open(() => nowAtNoon)
    const identities = (await get('/usage/identities')).identities
    expect(identities.some((item: { type: string; provider: string }) => item.type.startsWith('kimi') || item.provider.startsWith('kimi'))).toBe(false)
    expect(identities.find((item: { id: string }) => item.id === 'kimi-api')).toMatchObject({ type: 'openai', auth_type: 2 })
    expect(identities.every((item: { id: string; type: string; provider: string }) => ![item.id, item.type, item.provider].includes('gemini-cli'))).toBe(true)
    expect(identities.find((item: { id: string }) => item.id === 'antigravity-ultra')).toMatchObject({ type: 'antigravity', provider: 'antigravity', subscription: { plan: 'ultra' } })
    expect(identities.find((item: { id: string }) => item.id === 'antigravity-pro')).toMatchObject({ type: 'antigravity', provider: 'antigravity', subscription: { plan: 'pro' } })
    expect(identities.some((item: { id: string }) => item.id === 'antigravity-free')).toBe(false)
    const events = (await get('/usage/events/export?range=7d&format=json')).events
    expect(events.some((event: { model: string }) => event.model === DEEPSEEK_FLASH)).toBe(true)
    expect(events.every((event: { model: string; response_model: string }) => event.model !== 'deepseek-flash' && event.response_model !== 'deepseek-flash')).toBe(true)
    expect((await get('/models')).data.map((item: { id: string }) => item.id)).toContain(DEEPSEEK_FLASH)
    expect((await get('/pricing/model-options')).models).toContain(DEEPSEEK_FLASH)
    for (const path of ['/status', '/usage/overview?range=today', '/usage/overview/comparisons?range=today', '/usage/overview/realtime?window=15m', '/usage/activity?window=week', '/usage/analysis?range=7d', '/pricing/recalculations/options']) {
      expect((await get(path)).timezone, path).toBe('UTC')
    }
    demo.close()
  })

  it('matches both UTC weekday windows at inclusive starts and exclusive ends regardless of host timezone', async () => {
    const { demo, get } = await open(() => nowAtNoon)
    const config: ModelPricingConfig = (await get('/pricing/models')).models.find((item: ModelPricingConfig) => item.model === DEEPSEEK_FLASH)
    expect(config.base_prices).toEqual({ input: 0.3, output: 1.2, cache_read: 0.006, cache_write: 0 })
    expect(config.branches.map(b => ({ days: b.days, context: b.context, period: b.period, prices: b.prices }))).toEqual([
      { days: 'weekday', context: { type: 'all' }, period: { type: 'window', start: '01:00', end: '04:00' }, prices: { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 } },
      { days: 'weekday', context: { type: 'all' }, period: { type: 'window', start: '06:00', end: '10:00' }, prices: { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 } },
    ])
    const event = { ...demo.data.all()[0], model: DEEPSEEK_FLASH, tokens: { input_tokens: 1000000, output_tokens: 100000, reasoning_tokens: 0, cache_read_tokens: 900000, cache_creation_tokens: 0, total_tokens: 1100000 } }
    const cases: Array<[string, number]> = [
      ['2026-11-09T00:00:00Z', 0.1554], // 周一 UTC 00:00
      ['2026-11-09T00:59:59Z', 0.1554], ['2026-11-09T01:00:00Z', 0.0777],
      ['2026-11-09T03:59:59Z', 0.0777], ['2026-11-09T04:00:00Z', 0.1554],
      ['2026-11-09T05:59:59Z', 0.1554], ['2026-11-09T06:00:00Z', 0.0777],
      ['2026-11-09T09:59:59Z', 0.0777], ['2026-11-09T10:00:00Z', 0.1554],
      ['2026-11-13T15:59:59Z', 0.1554], ['2026-11-14T01:00:00Z', 0.1554],
      ['2026-11-15T06:00:00Z', 0.1554],
    ]
    for (const [time, expected] of cases) expect(priceEvent({ ...event, time: Date.parse(time) }, config), time).toBeCloseTo(expected, 10)
    demo.close()
  })

  it('normalizes supported multiplier rules and rejects invalid fields before saving', async () => {
    const { demo, req, get } = await open(() => nowAtNoon)
    const initial = await get('/pricing/models'), model = initial.models[0]
    const save = (rules: unknown[]) => req('/pricing/models', write('PUT', { ...model, conditional_multipliers: rules }))
    const rule = { key: ' SERVICE_TIER ', value: ' Priority ', multiplier: 0 }
    for (const [invalid, field, code] of [
      [{ ...rule, key: 'effective_service_tier' }, 'key', 'invalid'],
      [{ ...rule, value: '  ' }, 'value', 'required'],
      [{ ...rule, multiplier: -1 }, 'multiplier', 'invalid'],
      [{ ...rule, multiplier: null }, 'multiplier', 'required'],
    ] as const) {
      const response = await save([rule, invalid])
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ code: 'invalid_pricing', message: 'Invalid model pricing',
        fields: [{ path: `conditional_multipliers[1].${field}`, code }] })
    }
    expect(await get('/pricing/models')).toEqual(initial)
    expect((await save([rule])).status).toBe(200)
    expect((await get('/pricing/models')).models[0].conditional_multipliers).toEqual([{ key: 'service_tier', value: 'Priority', multiplier: 0 }])
    demo.close()
  })

  it('prices historical and replay events from configurations and only recalculates old events explicitly', async () => {
    let now = nowAtNoon
    const { demo, req, get } = await open(() => now)
    const pricing = await get('/pricing/models'), configs = new Map<string, ModelPricingConfig>(pricing.models.map((model: ModelPricingConfig) => [model.model, model]))
    const original = demo.data.all().slice()
    for (const event of original) {
      expect(event.cost_available).toBe(true)
      expect(event.cost_usd).toBe(priceEvent(event, configs.get(event.model)!))
    }
    const deepseekRows = original.filter(event => event.model === DEEPSEEK_FLASH)
    const baseRow = deepseekRows.find(event => event.time >= Date.parse('2026-11-13T00:00:00Z') && event.time < Date.parse('2026-11-13T01:00:00Z'))!
    const offPeakRow = deepseekRows.find(event => event.time >= Date.parse('2026-11-13T01:00:00Z') && event.time < Date.parse('2026-11-13T04:00:00Z'))!
    expect(baseRow).toBeTruthy(); expect(offPeakRow).toBeTruthy()
    // 独立的四段费用公式核对真实历史事件，不依赖 priceEvent 自身作为唯一断言。
    const expected = (event: DemoEvent, input: number, output: number, cache: number) =>
      ((event.tokens.input_tokens - event.tokens.cache_read_tokens - event.tokens.cache_creation_tokens) * input + event.tokens.output_tokens * output + event.tokens.cache_read_tokens * cache) / 1000000
    expect(baseRow.cost_usd).toBeCloseTo(expected(baseRow, 0.3, 1.2, 0.006), 10)
    expect(offPeakRow.cost_usd).toBeCloseTo(expected(offPeakRow, 0.15, 0.6, 0.003), 10)
    const historical = offPeakRow, oldCost = historical.cost_usd
    const config = structuredClone(configs.get(DEEPSEEK_FLASH)!)
    config.base_prices.input *= 2
    for (const branch of config.branches) branch.prices.input *= 2
    const saved = await (await req('/pricing/models', write('PUT', config))).json()
    expect(historical.cost_usd).toBe(oldCost)
    now += 150 * 8000
    const replay = demo.data.all().slice(original.length).filter(event => event.model === DEEPSEEK_FLASH)
    expect(replay.length).toBeGreaterThan(0)
    for (const event of replay) expect(event.cost_usd).toBe(priceEvent(event, config))
    expect(historical.cost_usd).toBe(oldCost)
    expect((await req('/pricing/recalculations', write('POST', { start_at: '2026-11-13T01:00:00Z', config_revision: saved.config_revision }))).status).toBe(200)
    expect(historical.cost_usd).toBe(priceEvent(historical, config))
    expect(historical.cost_usd).toBeCloseTo(expected(historical, 0.3, 0.6, 0.003), 10)
    expect(historical.cost_usd).not.toBe(oldCost)
    demo.close()
  })

  it('emits precise numeric default and sync prices without changing the DeepSeek reference', async () => {
    const { demo, req, get } = await open(() => nowAtNoon)
    const check = (prices: Record<string, number>) => {
      for (const value of Object.values(prices)) {
        expect(typeof value).toBe('number')
        expect(value).toBe(Number(value.toFixed(8)))
      }
    }
    const initial = await get('/pricing/models'), defaults: ModelPricingConfig[] = initial.models
    for (const config of defaults) { check(config.base_prices); for (const branch of config.branches) check(branch.prices) }
    const invalid = { ...defaults[0], base_prices: { ...defaults[0].base_prices, input: 'not-a-number' } }
    expect((await req('/pricing/sync/apply', write('POST', { items: [defaults[0], invalid] }))).status).toBe(400)
    expect((await get('/pricing/models')).config_revision).toBe(initial.config_revision)
    const edited = structuredClone(defaults.find(config => config.model === DEEPSEEK_FLASH)!)
    edited.branches[0].prices.cache_read = 0.004
    await req('/pricing/models', write('PUT', edited))
    for (const source of ['models-dev', 'litellm']) {
      // 删除后同步应恢复演示分时规则；已有用户编辑则不能被静默覆盖。
      if (source === 'litellm') expect((await req('/pricing/models?model=' + encodeURIComponent(DEEPSEEK_FLASH), { method: 'DELETE' })).status).toBe(200)
      const snapshot = await get('/pricing/sync/fetch?source=' + source)
      for (const candidate of snapshot.matches) check(candidate.base_prices)
      const deepseek = snapshot.matches.find((candidate: { model: string }) => candidate.model === DEEPSEEK_FLASH)
      expect(deepseek.base_prices).toEqual({ input: 0.3, output: 1.2, cache_read: 0.006, cache_write: 0 })
      expect((await req('/pricing/sync/apply', write('POST', { source, items: [deepseek] }))).status).toBe(200)
      const applied = (await get('/pricing/models')).models.find((item: ModelPricingConfig) => item.model === DEEPSEEK_FLASH)
      expect(applied.base_prices).toEqual(deepseek.base_prices)
      expect(applied.branches).toHaveLength(2)
      expect(applied.branches[0].prices.cache_read).toBe(source === 'models-dev' ? 0.004 : 0.003)
    }
    demo.close()
  })
})
