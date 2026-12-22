import { afterEach, describe, expect, it, vi } from 'vitest'
import { DemoData } from '../data'
import { defaultPrice } from '../pricing'
import type { Sample } from '../scenario'

const now = Date.parse('2026-11-13T04:00:00Z')
const sample = (age: number, index: number): Sample => ({
  age_seconds: age, model: index % 2 ? 'gpt-6-astra' : 'claude-sonnet-5-5',
  identity: index % 2 ? 'codex-pro20' : 'claude-max20', key: `key-${1 + (index % 3)}`,
  auth_type: index % 2 ? 1 : 2, failed: index % 5 === 0,
  ttft_ms: 500 + (index % 7) * 50, latency_ms: 1500 + (index % 11) * 100, input_tokens: 1000 + index, output_tokens: 100,
  reasoning_tokens: 20, cache_read_tokens: 900, cache_creation_tokens: 10, total_tokens: 1100 + index,
})
const makeData = () => new DemoData(() => now, undefined,
  [0, 1, 14400, 14401, 43200, 43201, 86400, 172800, 604800, 2592000, 31536000]
    .map(sample))
afterEach(() => vi.restoreAllMocks())

describe('demo aggregation', () => {
  it.each(['today', 'yesterday', '7d', '30d', '365d', 'custom&unit=day&start=2026-11-12&end=2026-11-13'])('preserves query, bucket and dimension totals for %s', range => {
    const data = makeData(), params = new URLSearchParams('range=' + range)
    const rows = data.query(params), response = data.comparisons(params), overview = data.overview(params)
    const keys = response.buckets.map(Date.parse)
    expect(overview.timezone).toBe('UTC')
    expect(response.timezone).toBe('UTC')
    const dimensions = [
      [response.models, rows, (e: typeof rows[number]) => e.model],
      [response.api_keys, rows, (e: typeof rows[number]) => e.keyId],
      [response.credentials, rows.filter(e => e.authType === 1), (e: typeof rows[number]) => e.identityId],
      [response.ai_providers, rows.filter(e => e.authType === 2), (e: typeof rows[number]) => e.identityId],
    ] as const
    for (const [items, events, identify] of dimensions) {
      for (const item of items) {
        const members = events.filter(e => identify(e) === item.key)
        expect(item.requests).toBe(members.length)
        expect(item.total_tokens).toBe(members.reduce((n, e) => n + e.tokens.total_tokens, 0))
        // UTC 无 DST；独立按 API 返回的桶边界核对，不调用聚合实现。
        const width = response.granularity === 'daily' ? 86400000 : 3600000
        expect(item.token_series).toEqual(keys.map((start, i) => members.filter(e => e.time >= start && e.time < (keys[i + 1] ?? start + width)).reduce((n, e) => n + e.tokens.total_tokens, 0)))
      }
    }
    expect(overview.series?.tokens).toEqual(keys.map((_, index) => response.models.reduce((n, model) => n + (model.token_series?.[index] ?? 0), 0)))
    expect(overview.usage.total_tokens).toBe(rows.reduce((n, e) => n + e.tokens.total_tokens, 0))
  })

  it('truncates in-progress today boundaries for RPM/TPM and buckets, and computes daily_average_* over >1440m ranges', () => {
    const data = makeData()
    const today = data.overview(new URLSearchParams('range=today'))
    expect(today.series?.buckets).toEqual([
      '2026-11-13T00:00:00.000Z', '2026-11-13T01:00:00.000Z', '2026-11-13T02:00:00.000Z',
      '2026-11-13T03:00:00.000Z', '2026-11-13T04:00:00.000Z',
    ])
    // 00:00Z 至 04:00Z 共 240 分钟，不应被全天 1440 分钟拉低。
    expect(today.summary?.rpm).toBeCloseTo(today.usage.total_requests / 240, 10)
    expect(today.summary?.tpm).toBeCloseTo(today.usage.total_tokens / 240, 10)
    expect(today.summary?.daily_average_requests).toBeUndefined()
    expect(today.summary?.daily_average_range_days).toBeUndefined()

    const yesterday = data.overview(new URLSearchParams('range=yesterday'))
    expect(yesterday.series?.buckets).toHaveLength(24)
    expect(yesterday.summary?.daily_average_requests).toBeUndefined()

    const week = data.overview(new URLSearchParams('range=7d'))
    expect(week.series?.buckets[0]).toBe('2026-11-06')
    expect(week.series?.buckets.at(-1)).toBe('2026-11-13')
    expect(week.summary?.daily_average_range_days).toBe(7)
    expect(week.summary?.daily_average_requests).toBeCloseTo(week.usage.total_requests / 7, 10)
    expect(week.summary?.daily_average_tokens).toBeCloseTo(week.usage.total_tokens / 7, 10)
    expect(week.summary?.daily_average_cost).toBeCloseTo((week.summary?.total_cost ?? 0) / 7, 10)

    const customMultiDay = data.overview(new URLSearchParams('range=custom&unit=day&start=2026-11-12&end=2026-11-13'))
    // 2026-11-12T00:00Z -> 2026-11-13T04:00Z = 28 小时 = 1680 分钟 (> 1440)
    expect(customMultiDay.summary?.daily_average_range_days).toBeCloseTo(1680 / 1440, 10)
  })

  it('counts only the first hour bucket at exact UTC midnight', () => {
    const midnight = Date.parse('2026-11-13T00:00:00Z')
    const overview = new DemoData(() => midnight, undefined, [sample(0, 1)]).overview(new URLSearchParams('range=today'))
    expect(overview.series?.buckets).toEqual([new Date(midnight).toISOString()])
    expect(overview.summary?.rpm).toBe(1)
  })
  it('does not repeat calendar conversions for every event in every chart bucket', () => {
    const rows = Array.from({ length: 200 }, (_, i) => sample(i * 36000, i))
    const data = new DemoData(() => now, undefined, rows)
    const calendar = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    data.comparisons(new URLSearchParams('range=90d'))
    // 宽松的操作预算保护主线程：允许日期边界转换，不允许事件×日期×维度重算。
    expect(calendar.mock.calls.length).toBeLessThan(2000)
  })

  it('reads current aliases, filters and key-viewer api_keys isolation without a stale result cache', () => {
    const data = makeData(), params = new URLSearchParams('range=30d&api_key_id=key-1')
    const before = data.comparisons(params)
    data.setKeyAlias('key-1', 'Renamed key')
    const after = data.comparisons(params)
    expect(after.api_keys).toHaveLength(1)
    expect(after.api_keys?.[0].label).toBe('Renamed key')
    expect(after.api_keys?.[0].token_series).toEqual(before.api_keys?.[0].token_series)

    // Key Viewer 模式保留当前登录 Key 自身序列，仅隐藏 credentials/ai_providers 且不泄漏其他 Key。
    const viewer1 = data.comparisons(new URLSearchParams('range=30d&api_key_id=key-2'), 'key-1')
    expect(viewer1.api_keys?.map(item => item.key)).toEqual(['key-1'])
    expect(viewer1.api_keys?.[0].label).toBe('Renamed key')
    expect(viewer1.credentials).toEqual([])
    expect(viewer1.ai_providers).toEqual([])

    const viewer2 = data.comparisons(new URLSearchParams('range=30d'), 'key-2')
    expect(viewer2.api_keys?.map(item => item.key)).toEqual(['key-2'])
    expect(viewer2.credentials).toEqual([])
    expect(viewer2.ai_providers).toEqual([])

    expect(data.comparisons(new URLSearchParams('range=30d&model=absent')).models).toEqual([])
  })

  it('samples latency scatter evenly across the entire range without stack overflow on large inputs', () => {
    const largeSamples = Array.from({ length: 2000 }, (_, i) => ({ ...sample(i * 10000, i), failed: false }))
    const data = new DemoData(() => now, undefined, largeSamples)
    const rows = data.query(new URLSearchParams('range=365d'))
    const diagnostics = data.latency(rows)
    expect(diagnostics.total_points).toBe(2000)
    expect(diagnostics.sampled).toBe(true)
    expect(diagnostics.points).toHaveLength(500)
    // 均匀步长抽样覆盖首尾全周期，而不是只取最后 500 条。
    expect(diagnostics.points[0]).toEqual({ ttft_ms: rows[0].ttft_ms, latency_ms: rows[0].latency_ms })
    expect(diagnostics.points.at(-1)).toEqual({ ttft_ms: rows.at(-1)!.ttft_ms, latency_ms: rows.at(-1)!.latency_ms })
    expect(diagnostics.max_ttft_ms).toBe(800)
    expect(diagnostics.max_latency_ms).toBe(2500)
  })

  it('counts all realtime requests but uses eligible rows for tokens and paired latency', () => {
    const ok = sample(4, 1)
    const data = new DemoData(() => now, model => defaultPrice(model, 0), [
      ok, { ...ok, failed: true, ttft_ms: 9000 }, { ...ok, total_tokens: 0, latency_ms: 0 },
    ])
    const cost = data.all().find(e => !e.failed && e.tokens.total_tokens > 0)!.cost_usd
    const realtime = data.realtime(new URLSearchParams('window=15m'))
    expect(realtime.insights.summary).toEqual({
      requests: 3, failures: 1, token_requests: 1, cached_requests: 1,
      total_tokens: ok.total_tokens, input_tokens: ok.input_tokens, output_tokens: ok.output_tokens,
      reasoning_tokens: ok.reasoning_tokens, cache_read_tokens: ok.cache_read_tokens,
      cache_creation_tokens: ok.cache_creation_tokens, cost,
    })
    expect(realtime.insights.outcomes.at(-1)).toMatchObject({ requests: 3, failures: 1 })
    expect(realtime.request_level.at(-1)?.requests).toBe(3)
    expect(realtime.token_velocity.at(-1)).toMatchObject({ tokens: ok.total_tokens, tokens_per_minute: ok.total_tokens / 3, cost })
    expect(realtime.cache_level.at(-1)).toMatchObject({ input_tokens: ok.input_tokens, cache_read_tokens: ok.cache_read_tokens, cache_read_rate: ok.cache_read_tokens / ok.input_tokens * 100 })
    expect(realtime.current_usage.models[0]).toMatchObject({ requests: 3, tokens: ok.total_tokens, share: 100, cost })
    expect(realtime.latency_scatter?.points).toEqual([{ ttft_ms: ok.ttft_ms, latency_ms: ok.latency_ms }])
    expect(realtime.model_speed?.series[0]).toMatchObject({ total_tokens: ok.total_tokens, speed_sample_count: 2 })
  })

  it.each([[15, 3, 30], [30, 5, 60], [60, 10, 120]])('uses warmup buckets only in the %im rolling curves', (window, minutes, span) => {
    const visible = { ...sample(window * 60, 1), input_tokens: 200, cache_read_tokens: 20, total_tokens: 300 }
    const warmup = { ...visible, age_seconds: visible.age_seconds + minutes * 60 - span, input_tokens: 800, cache_read_tokens: 480, total_tokens: 900 }
    const data = new DemoData(() => now, undefined, [
      visible, warmup, { ...warmup, age_seconds: warmup.age_seconds + 1 }, { ...warmup, key: 'another-key' },
    ])
    const realtime = data.realtime(new URLSearchParams(`window=${window}m`), visible.key)
    expect(realtime.insights.summary).toMatchObject({ requests: 1, total_tokens: 300 })
    expect(realtime.insights.outcomes[0].requests).toBe(1)
    expect(realtime.request_level[0]).toMatchObject({ requests: 2, requests_per_minute: 2 / minutes })
    expect(realtime.token_velocity[0]).toMatchObject({ tokens: 1200, tokens_per_minute: 1200 / minutes })
    expect(realtime.cache_level[0]).toMatchObject({ input_tokens: 1000, cache_read_tokens: 500, cache_creation_tokens: 20, cache_read_rate: 50 })
    expect(realtime.token_velocity[1].tokens).toBe(300)
    expect(realtime.request_level[minutes * 60 / span].requests).toBe(0)
  })

  it.each([true, false])('normalizes each dimension and combines realtime rows after the fifth (priced: %s)', priced => {
    const models = ['g', 'f', 'e', 'd', 'c', 'b', 'a']
    const samples = models.map((model, i) => ({
      ...sample(1, 1), model, total_tokens: i < 2 ? 50 : 100,
      identity: i < 2 ? 'deepseek-api' : 'codex-pro20', auth_type: i < 2 ? 2 : 1,
    }))
    const data = new DemoData(() => now, model => priced || model !== 'g' ? defaultPrice(model, 0) : undefined,
      [...samples, { ...samples[0], failed: true }, { ...samples[0], model: 'empty', total_tokens: 0 }])
    const params = new URLSearchParams('range=today')
    const comparisons = data.comparisons(params)
    expect(comparisons.credentials).toMatchObject([{ key: 'codex-pro20', source_type: 'codex' }])
    expect(comparisons.ai_providers).toMatchObject([{ key: 'deepseek-api', source_type: 'openai' }])
    for (const item of [...comparisons.models, ...comparisons.api_keys!]) expect(item).not.toHaveProperty('source_type')

    const analysis = data.analysis(params)
    expect(analysis.credentials_composition?.[0].percent).toBe(100)
    expect(analysis.ai_provider_composition?.[0].percent).toBe(100)

    const usage = data.realtime(new URLSearchParams()).current_usage
    expect(usage.credentials[0].share).toBe(100)
    expect(usage.ai_providers[0].share).toBe(100)
    expect(usage.models.map(item => item.key)).toEqual(['a', 'b', 'c', 'd', 'e', '__realtime_others__'])
    const other = usage.models[5]
    expect(other).toMatchObject({ label: 'Other', tokens: 100, input_tokens: 2002, cache_read_tokens: 1800, requests: 3 })
    expect(other.share).toBeCloseTo(100 / 6)
    if (priced) {
      const otherCost = data.all().filter(e => !e.failed && ['f', 'g'].includes(e.model)).reduce((n, e) => n + e.cost_usd!, 0)
      expect(other.cost).toBeCloseTo(otherCost, 12)
    } else expect(other.cost).toBeNull()
  })

  it('includes raw input_tokens and cache_read_tokens in realtime usage rankings', () => {
    const data = makeData()
    const realtime = data.realtime(new URLSearchParams('window=15m'))
    const models = realtime.current_usage.models
    expect(models.length).toBeGreaterThan(0)
    expect(models.reduce((sum, item) => sum + (item.input_tokens ?? 0), 0)).toBe(realtime.insights.summary.input_tokens)
    expect(models.reduce((sum, item) => sum + (item.cache_read_tokens ?? 0), 0)).toBe(realtime.insights.summary.cache_read_tokens)
  })
})
