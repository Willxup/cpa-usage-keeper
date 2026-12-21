import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDemoTransport, DEMO_API_KEY, DEMO_PASSWORD } from '../transport'
import { demoIdentityById } from '../catalog'
import { zonedParts } from '../timezone'
import { fakeRankingService } from './rankingFake'

const api = '/repo/api/v1'
const payload = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) })
const date = (ms: number) => { const d = zonedParts(ms); return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}` }
const login = async (d: ReturnType<typeof createDemoTransport>) => expect((await d.request(api + '/auth/login', payload('POST', { password: DEMO_PASSWORD }))).status).toBe(200)

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

describe('in-memory demo transport', () => {
  it('requests all public model series once per granularity without forwarding arbitrary filters', async () => {
    const urls: string[] = []
    const demo = createDemoTransport(Date.now, { rankingFetch: async url => {
      urls.push(url)
      return Response.json({ series: [] })
    } })
    await login(demo)
    const path = api + '/ranking/insights/models'
    for (const query of ['', '?granularity=day', '?granularity=week&top=1']) {
      expect((await demo.request(path + query)).status).toBe(200)
    }
    expect((await demo.request(path + '?granularity=all')).status).toBe(400)
    expect(urls).toEqual(['day', 'week'].map(g => `https://ranking.router-for.ai/v1/insights/models?granularity=${g}&top=all`))
  })

  it('proxies public ranking reads to the real ranking service with Keeper cache and error semantics', async () => {
    let now = Date.parse('2026-12-04T12:00:00Z')
    const service = fakeRankingService()
    let failure: 'none' | 'unavailable' | 'unauthorized' | 'html' | 'network' | 'abort' = 'none'
    const inFlight = new AbortController()
    const d = createDemoTransport(() => now, {
      rankingFetch: async (input, init) => {
        if (failure === 'abort') { inFlight.abort(); throw new DOMException('Aborted', 'AbortError') }
        if (failure === 'network') throw new TypeError('Failed to fetch')
        if (failure === 'unavailable') return Response.json({ error: { code: 'leaderboard_unavailable' } }, { status: 503, headers: { 'Retry-After': '30' } })
        if (failure === 'unauthorized') return Response.json({ error: { code: 'invalid_token' } }, { status: 401 })
        if (failure === 'html') return new Response('<html>Bad gateway</html>', { status: 502 })
        return service.fetch(input, init)
      },
    })
    await login(d)
    const get = (path: string) => d.request(api + path)

    // 上游响应原样透传，上周区间由真实服务决定。
    const week = await (await get('/ranking/leaderboards/usage/week')).json()
    expect(week).toMatchObject({ board: 'usage', period: 'week', start: '2026-11-23', end: '2026-11-30' })
    expect(service.calls).toEqual(['https://ranking.router-for.ai/v1/leaderboards/usage/week'])

    // 30 秒内复用缓存，refresh=1 与过期后重新请求。
    await get('/ranking/leaderboards/usage/week')
    expect(service.calls).toHaveLength(1)
    await get('/ranking/leaderboards/usage/week?refresh=1')
    expect(service.calls).toHaveLength(2)
    now += 31_000
    await get('/ranking/leaderboards/usage/week')
    expect(service.calls).toHaveLength(3)
    expect((await (await get('/ranking/avatars/catalog')).json()).avatars).toHaveLength(1)
    expect(service.calls.at(-1)).toBe('https://ranking.router-for.ai/avatars/catalog.json')

    // 参数校验与错误映射对齐 internal/api/ranking.go。
    expect(await (await get('/ranking/leaderboards/unknown/week')).json()).toEqual({ error: { code: 'invalid_request' } })
    const errorOf = async (mode: typeof failure) => {
      failure = mode
      const response = await get('/ranking/leaderboards/cost/today?refresh=1')
      return { status: response.status, body: await response.json(), retryAfter: response.headers.get('Retry-After') }
    }
    expect(await errorOf('unavailable')).toEqual({ status: 503, body: { error: { code: 'leaderboard_unavailable' } }, retryAfter: '30' })
    expect(await errorOf('unauthorized')).toMatchObject({ status: 502, body: { error: { code: 'invalid_token' } } })
    expect(await errorOf('html')).toMatchObject({ status: 502, body: { error: { code: 'ranking_unavailable' } } })
    expect(await errorOf('network')).toMatchObject({ status: 502, body: { error: { code: 'ranking_unavailable' } } })

    // 请求中途取消时向上抛出 AbortError，交给前端忽略，而不是转成 502。
    failure = 'abort'
    await expect(d.request(api + '/ranking/leaderboards/usage/yesterday', { signal: inFlight.signal })).rejects.toMatchObject({ name: 'AbortError' })
    d.close()
  })
  it.each(['admin', 'key viewer'])('serves only catalog avatar images to the %s', async role => {
    const service = fakeRankingService()
    const d = createDemoTransport(Date.now, { rankingFetch: service.fetch })
    if (role === 'admin') await login(d)
    else await d.request(api + '/auth/api-key-login', payload('POST', { apiKey: DEMO_API_KEY }))
    const avatars = api + '/ranking/avatars/'
    const image = await d.request(avatars + 'images/001.webp')
    expect(image.status).toBe(200)
    expect(image.headers.get('Content-Type')).toBe('image/webp')
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(Uint8Array.of(0, 128, 255))
    const missing = await d.request(avatars + 'images/missing.webp')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: { code: 'avatar_not_found' } })
    expect(service.calls.map(url => new URL(url).pathname)).toEqual(['/avatars/catalog.json', '/avatars/images/001.webp'])
    d.close()
  })

  it('times out a stalled ranking fetch at 20 seconds and propagates caller cancellation', async () => {
    vi.useFakeTimers()
    const d = createDemoTransport(Date.now, {
      rankingFetch: (_, init) => new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      }),
    })
    await login(d)
    const path = api + '/ranking/leaderboards/usage/week'
    const settled = vi.fn()
    const pending = d.request(path).then(res => { settled(); return res })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledOnce()
    const response = await pending
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: { code: 'ranking_unavailable' } })

    const caller = new AbortController()
    const cancelled = d.request(path, { signal: caller.signal })
    caller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(vi.getTimerCount()).toBe(0)
    d.close()
  })

  it('times out a stalled ranking response body at 20 seconds', async () => {
    vi.useFakeTimers()
    const d = createDemoTransport(Date.now, {
      rankingFetch: async (_, init) => new Response(new ReadableStream({
        start(controller) {
          // 已收到响应头和部分正文，只有请求超时才中断剩余数据的读取。
          controller.enqueue(new TextEncoder().encode('{"rows":'))
          init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), { once: true })
        },
      })),
    })
    await login(d)
    const settled = vi.fn()
    const pending = d.request(api + '/ranking/leaderboards/usage/week').then(res => { settled(); return res })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledOnce()
    const response = await pending
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: { code: 'ranking_unavailable' } })
    d.close()
  })

  it('reports the exact deployed version without enabling update checks', async () => {
    vi.stubEnv('VITE_DEMO_VERSION', 'v2.9.3')
    const d = createDemoTransport()
    await login(d)
    expect(await (await d.request(api + '/version')).json()).toEqual({ version: 'v2.9.3', updateCheckEnabled: false })
    expect(await (await d.request(api + '/update/check')).json()).toMatchObject({ currentVersion: 'v2.9.3', latestVersion: 'v2.9.3', updateAvailable: false })
    d.close()
  })

  it('authenticates in memory, binds multi-key API viewers cleanly, closes sessions and rejects unknown endpoints', async () => {
    const d = createDemoTransport(() => Date.parse('2026-11-13T12:00:00Z'), { rankingFetch: fakeRankingService().fetch })
    expect(await (await d.request(api + '/auth/session')).json()).toMatchObject({ authenticated: false })
    expect((await d.request(api + '/usage/overview?range=today')).status).toBe(401)
    expect((await d.request(api + '/auth/login', payload('POST', { password: 'wrong' }))).status).toBe(401)
    await login(d)
    expect((await d.request(api + '/missing')).status).toBe(501)

    for (const [secret, keyId] of [[DEMO_API_KEY, 'key-1'], ['demo-key-2', 'key-2'], ['demo-key-3', 'key-3']] as const) {
      await login(d)
      const admin = await (await d.request(api + `/usage/overview?range=7d&api_key_id=${keyId}`)).json()
      const adminComparisons = await (await d.request(api + `/usage/overview/comparisons?range=7d&api_key_id=${keyId}`)).json()
      const adminAnalysis = await (await d.request(api + `/usage/analysis?range=7d&api_key_id=${keyId}`)).json()
      const adminActivity = await (await d.request(api + `/usage/activity?window=week&api_key_id=${keyId}`)).json()
      await d.request(api + '/auth/logout', { method: 'POST' })

      expect((await d.request(api + '/auth/api-key-login', payload('POST', { apiKey: 'wrong' }))).status).toBe(401)
      expect((await d.request(api + '/auth/api-key-login', payload('POST', { apiKey: secret }))).status).toBe(200)
      expect(await (await d.request(api + '/auth/session')).json()).toMatchObject({
        authenticated: true,
        role: 'api_key_viewer',
        api_key: { id: keyId },
      })

      const otherKey = keyId === 'key-1' ? 'key-2' : 'key-1'
      const viewer = await (await d.request(api + `/key-overview?range=7d&api_key_id=${otherKey}`)).json()
      expect(viewer.usage).toEqual(admin.usage)
      expect(viewer.summary.daily_average_range_days).toBe(7)
      const comparisons = await (await d.request(api + `/key-overview/comparisons?range=7d&api_key_id=${otherKey}`)).json()
      expect(comparisons.api_keys.map((item: { key: string }) => item.key)).toEqual([keyId])
      expect(comparisons.api_keys[0].total_tokens).toBe(adminComparisons.api_keys[0].total_tokens)
      expect(comparisons.credentials).toEqual([])
      expect(comparisons.ai_providers).toEqual([])
      const viewerAnalysis = await (await d.request(api + `/key-analysis?range=7d&api_key_id=${otherKey}`)).json()
      const viewerActivity = await (await d.request(api + `/key-activity?window=week&api_key_id=${otherKey}`)).json()
      expect(viewerAnalysis.token_usage).toEqual(adminAnalysis.token_usage)
      expect(viewerActivity.total_tokens).toBe(adminActivity.total_tokens)
      expect((await d.request(api + '/key-overview/realtime?window=60m')).status).toBe(200)
      expect((await d.request(api + '/key-analysis/latency?range=7d')).status).toBe(200)
      expect((await d.request(api + '/ranking/leaderboards/usage/today')).status).toBe(200)
      expect((await d.request(api + '/ranking/avatars/catalog')).status).toBe(200)
      expect((await d.request(api + '/ranking/status')).status).toBe(403)
      expect((await d.request(api + '/usage/events?range=7d')).status).toBe(403)
      await d.request(api + '/auth/logout', { method: 'POST' })
    }
    expect((await (await createDemoTransport().request(api + '/auth/session')).json()).authenticated).toBe(false)
    d.close()
  })

  it('uses one data pool for calendar, rolling and custom ranges, combinations, pagination and aggregates in UTC', async () => {
    const now = Date.parse('2026-11-13T12:34:00Z'), d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()
    const today = await get('/usage/overview?range=today'), yesterday = await get('/usage/overview?range=yesterday'), week = await get('/usage/overview?range=7d')
    expect(today.timezone).toBe('UTC')
    expect(today.usage.total_requests).toBeGreaterThan(0)
    // today 仅生成到当前所在 UTC 小时（00:00..12:00 共 13 桶），不生成未来空白 0 桶；yesterday 保留完整 24 桶。
    expect(today.series.buckets).toHaveLength(13)
    expect(today.series.buckets.at(-1)).toBe('2026-11-13T12:00:00.000Z')
    expect(today.summary.daily_average_range_days).toBeUndefined()
    expect(yesterday.series.buckets).toHaveLength(24)
    expect(week.summary.daily_average_range_days).toBe(7)
    expect(week.summary.daily_average_tokens).toBeCloseTo(week.usage.total_tokens / 7, 8)
    expect(yesterday.usage.total_requests).toBeGreaterThan(0)
    expect(week.usage.total_requests).toBeGreaterThan(today.usage.total_requests)

    const custom = await get(`/usage/overview?range=custom&unit=day&start=${date(now)}&end=${date(now)}`)
    expect(custom.usage).toEqual(today.usage)
    const empty = await get('/usage/overview?range=custom&unit=day&start=2000-01-01&end=2000-01-02')
    expect(empty.usage.total_requests).toBe(0)
    const events = d.data.query(new URLSearchParams({ range: '7d' }))
    expect(events.length).toBe(week.usage.total_requests)
    expect(events.reduce((n, e) => n + e.tokens.total_tokens, 0)).toBe(week.usage.total_tokens)
    const analysis = await get('/usage/analysis?range=7d')
    expect(analysis.token_usage.reduce((n: number, e: { requests: number }) => n + e.requests, 0)).toBe(events.length)
    const one = events.at(-1)!
    const query = new URLSearchParams({ range: '7d', model: one.model, source: one.identityId, api_key_id: one.keyId, result: one.failed ? 'failed' : 'success', page_size: '1' })
    const first = await get('/usage/events?' + query)
    expect(first.total_count).toBe(events.filter(e => e.model === one.model && e.identityId === one.identityId && e.keyId === one.keyId && e.failed === one.failed).length)
    expect(first.events).toHaveLength(1)
    query.set('page', '2')
    const second = await get('/usage/events?' + query)
    if (first.total_count > 1) expect(second.events[0].id).not.toBe(first.events[0].id)
    expect(first.events[0].timestamp >= (second.events[0]?.timestamp ?? '')).toBe(true)
    d.close()
  })

  it('uses UTC calendar boundaries independently of browser DST and rejects invalid dates', async () => {
    const now = Date.parse('2026-03-08T04:00:00Z'), d = createDemoTransport(() => now)
    await login(d)
    const response = await d.request(api + '/usage/overview?range=custom&unit=day&start=2026-03-08&end=2026-03-08')
    const body = await response.json()
    expect(body.timezone).toBe('UTC')
    const bounds = d.data.bounds(new URLSearchParams('range=custom&unit=day&start=2026-03-08&end=2026-03-08'))
    expect(bounds.start).toBe(Date.parse('2026-03-08T00:00:00Z'))
    expect(bounds.end).toBe(Date.parse('2026-03-09T00:00:00Z'))
    expect((await d.request(api + '/usage/overview?range=custom&unit=day&start=2026-02-30&end=2026-03-01')).status).toBe(400)
    d.close()
  })

  it('replays a shared bounded timeline, chunks SSE append frames, resets on replay limit/UTC midnight, and cleans up aborted SSE', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-11-13T23:59:50Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const overview = async (window: string) => (await d.request(api + `/usage/overview/realtime?window=${window}`)).json()
    const r15 = await overview('15m'), r30 = await overview('30m'), r60 = await overview('60m')
    expect([r15.bucket_seconds, r30.bucket_seconds, r60.bucket_seconds]).toEqual([30, 60, 120])
    expect(r60.insights.summary.requests).toBeGreaterThanOrEqual(r30.insights.summary.requests)
    expect(r30.insights.summary.requests).toBeGreaterThanOrEqual(r15.insights.summary.requests)

    // 验证单轮超过 50 条（<= 250）拆成多帧 append 且每帧远低于 1MB
    const controller = new AbortController()
    const response = await d.request(api + '/usage/events/live?range=today&page_size=10', { signal: controller.signal })
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body!.getReader(), decoder = new TextDecoder()
    expect(decoder.decode((await reader.read()).value)).toContain('event: snapshot')
    // 前进 8 秒先推进到 23:59:58Z（同日产生 1 条 append）
    now += 8000
    await vi.advanceTimersByTimeAsync(5000)
    expect(decoder.decode((await reader.read()).value)).toContain('event: append')
    // 跨过 UTC 午夜到 2026-11-14T00:00:05Z -> 触发 event: reset (range_changed) 并关闭流
    now += 7000
    await vi.advanceTimersByTimeAsync(5000)
    const midnightChunk = decoder.decode((await reader.read()).value)
    expect(midnightChunk).toContain('event: reset')
    expect(midnightChunk).toContain('range_changed')
    expect((await reader.read()).done).toBe(true)
    controller.abort()
    expect(vi.getTimerCount()).toBe(0)

    // 验证 >50 条分批 append（120 * 8s = 960s -> 120 条新增，拆成 50 + 50 + 20 三帧）
    const chunkedController = new AbortController()
    const chunkedStream = await d.request(api + '/usage/events/live?range=today&page_size=10', { signal: chunkedController.signal })
    const chunkedReader = chunkedStream.body!.getReader()
    await chunkedReader.read()
    now += 120 * 8000
    await vi.advanceTimersByTimeAsync(5000)
    const frames: string[] = []
    for (let i = 0; i < 3; i++) frames.push(decoder.decode((await chunkedReader.read()).value))
    expect(frames.every(f => f.startsWith('event: append\n') && f.length < 1024 * 1024)).toBe(true)
    const frameCounts = frames.map(f => JSON.parse(f.split('data: ')[1].trim()).events.length)
    expect(frameCounts).toEqual([50, 50, 20])
    chunkedController.abort()
    expect((await chunkedReader.read()).done).toBe(true)

    // 验证单轮超过 250 条 -> 直接发送 event: reset (replay_limit) 并关闭流
    const limitController = new AbortController()
    const limitStream = await d.request(api + '/usage/events/live?range=today&page_size=10', { signal: limitController.signal })
    const limitReader = limitStream.body!.getReader()
    await limitReader.read()
    now += 300 * 8000
    await vi.advanceTimersByTimeAsync(5000)
    const limitChunk = decoder.decode((await limitReader.read()).value)
    expect(limitChunk).toContain('event: reset')
    expect(limitChunk).toContain('replay_limit')
    expect((await limitReader.read()).done).toBe(true)
    limitController.abort()

    const before = d.data.all().at(-1)!.id
    await overview('60m'); await overview('15m')
    expect(d.data.all().at(-1)!.id).toBe(before)

    const logoutStream = await d.request(api + '/usage/events/live?range=today', {})
    const logoutReader = logoutStream.body!.getReader()
    await logoutReader.read()
    await d.request(api + '/auth/logout', { method: 'POST' })
    expect((await logoutReader.read()).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const oldestSampleId = d.data.all()[0].id
    now += 8 * 1000 * 50000
    expect(d.data.all().length).toBeLessThanOrEqual(20000)
    expect(d.data.all().some(e => e.id === oldestSampleId)).toBe(true)
    expect(new Set(d.data.all().map(e => e.id)).size).toBe(d.data.all().length)
    d.close()
  })

  it('supports HTTP baseline include_live cursors and incremental ready/append/checkpoint/reset SSE handshake', async () => {
    vi.useFakeTimers()
    let now = Date.parse('2026-11-13T12:00:00Z')
    const d = createDemoTransport(() => now)
    await login(d)

    // include_live=1 校验：必须配合 cursor_mode=true 且不能带 cursor 或 page>1
    expect((await d.request(api + '/usage/events?range=today&include_live=1')).status).toBe(400)
    expect((await d.request(api + '/usage/events?range=today&cursor_mode=true&page=2&include_live=1')).status).toBe(400)
    expect((await d.request(api + '/usage/events?range=today&cursor_mode=true&include_live=maybe')).status).toBe(400)

    const baseline = await (await d.request(api + '/usage/events?range=today&page_size=10&cursor_mode=true&include_live=1')).json()
    expect(typeof baseline.live_cursor).toBe('string')
    expect(baseline.range_start).toBe('2026-11-13T00:00:00.000Z')
    expect(baseline.range_end).toBe('2026-11-14T00:00:00.000Z')
    expect(baseline.end_exclusive).toBe(true)
    expect(baseline.snapshot_at).toBe('2026-11-13T12:00:00.000Z')

    // 非法或作用域不匹配的 live_cursor 返回 400
    expect((await d.request(api + '/usage/events/live?range=today&live_cursor=bad-cursor')).status).toBe(400)
    expect((await d.request(api + `/usage/events/live?range=7d&live_cursor=${encodeURIComponent(baseline.live_cursor)}`)).status).toBe(400)

    // 增量建流先发 ready，再按 8s 回放发带 live_cursor 的 append 与 busy:false 的 heartbeat
    const decoder = new TextDecoder()
    const controller = new AbortController()
    const stream = await d.request(api + `/usage/events/live?range=today&page_size=10&cursor_mode=true&live_cursor=${encodeURIComponent(baseline.live_cursor)}`, { signal: controller.signal })
    expect(stream.status).toBe(200)
    const reader = stream.body!.getReader()
    expect(decoder.decode((await reader.read()).value)).toContain('event: ready')

    await vi.advanceTimersByTimeAsync(5000)
    const hbFrame = decoder.decode((await reader.read()).value)
    expect(hbFrame).toContain('event: heartbeat')
    expect(JSON.parse(hbFrame.split('data: ')[1].trim())).toMatchObject({ busy: false })

    now += 8000
    await vi.advanceTimersByTimeAsync(5000)
    const appendFrame = decoder.decode((await reader.read()).value)
    expect(appendFrame).toContain('event: append')
    const appendPayload = JSON.parse(appendFrame.split('data: ')[1].trim())
    expect(appendPayload.events).toHaveLength(1)
    const appended = appendPayload.events[0]
    expect(appended.source_type).toBe(demoIdentityById.get(appended.auth_index)!.type)
    expect(typeof appendPayload.live_cursor).toBe('string')
    expect(appendPayload.live_cursor).not.toBe(baseline.live_cursor)
    controller.abort()
    expect((await reader.read()).done).toBe(true)

    // 过滤未命中的新事件推进水位时发送 checkpoint
    const filteredBase = await (await d.request(api + '/usage/events?range=today&model=absent-model&cursor_mode=true&include_live=1')).json()
    const cpController = new AbortController()
    const cpStream = await d.request(api + `/usage/events/live?range=today&model=absent-model&cursor_mode=true&live_cursor=${encodeURIComponent(filteredBase.live_cursor)}`, { signal: cpController.signal })
    const cpReader = cpStream.body!.getReader()
    await cpReader.read() // ready
    now += 8000
    await vi.advanceTimersByTimeAsync(5000)
    const cpFrame = decoder.decode((await cpReader.read()).value)
    expect(cpFrame).toContain('event: checkpoint')
    expect(typeof JSON.parse(cpFrame.split('data: ')[1].trim()).live_cursor).toBe('string')
    cpController.abort()
    expect((await cpReader.read()).done).toBe(true)

    // 超过 5 分钟的过期游标发送 reset (stale_cursor) 并关闭流
    now += 6 * 60 * 1000
    const staleStream = await d.request(api + `/usage/events/live?range=today&live_cursor=${encodeURIComponent(baseline.live_cursor)}`)
    const staleReader = staleStream.body!.getReader()
    const staleFrame = decoder.decode((await staleReader.read()).value)
    expect(staleFrame).toContain('event: reset')
    expect(staleFrame).toContain('stale_cursor')
    expect((await staleReader.read()).done).toBe(true)
    d.close()
  })

  it('aligns recalculation options, detects stale revisions and preserves pricing styles', async () => {
    const now = Date.parse('2026-11-13T12:34:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()

    // 1. 重算选项小时分钟恒为 :00，latest_start < clock()，连续重算生成唯一 task_id，过期修订返回 409 pricing_changed
    const recalcOpts = await get('/pricing/recalculations/options')
    expect(recalcOpts.timezone).toBe('UTC')
    expect(recalcOpts.latest_start).toBe('2026-11-13T12:00:00.000Z')
    expect(Date.parse(recalcOpts.latest_start)).toBeLessThan(now)
    expect(recalcOpts.earliest_start).toBe('2026-10-14T13:00:00.000Z')
    expect(new Date(recalcOpts.latest_start).getUTCMinutes()).toBe(0)

    const start = (start_at: string) => d.request(api + '/pricing/recalculations', payload('POST', { start_at, config_revision: recalcOpts.config_revision }))
    for (const invalid of ['2026-10-14T12:00:00Z', '2026-11-13T11:59:59Z', '2026-11-13T12:00:00.000001Z', '2026-11-13T13:00:00Z']) {
      const response = await start(invalid)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ code: 'invalid_request', message: 'Invalid pricing recalculation start', fields: [{ path: 'start_at', code: 'invalid' }] })
    }
    expect(await get('/pricing/recalculations/current')).toBeNull()
    expect((await (await start(recalcOpts.earliest_start)).json()).started).toBe(true)

    const staleResp = await d.request(api + '/pricing/recalculations', payload('POST', { start_at: recalcOpts.latest_start, config_revision: recalcOpts.config_revision + 99 }))
    expect(staleResp.status).toBe(409)
    expect(await staleResp.json()).toMatchObject({ code: 'pricing_changed', fields: [{ path: 'config_revision', code: 'invalid' }] })

    const run1 = await (await d.request(api + '/pricing/recalculations', payload('POST', { start_at: recalcOpts.latest_start, config_revision: recalcOpts.config_revision }))).json()
    const run2 = await (await d.request(api + '/pricing/recalculations', payload('POST', { start_at: recalcOpts.latest_start, config_revision: recalcOpts.config_revision }))).json()
    expect(run1.task.task_id).not.toBe(run2.task.task_id)

    // 2. sync/apply 更新已有模型时保留旧 pricing_style
    const pricingBefore = await get('/pricing/models')
    const claudeModel = pricingBefore.models.find((m: { model: string }) => m.model === 'claude-sonnet-5-5')
    expect(claudeModel.pricing_style).toBe('claude')
    await d.request(api + '/pricing/sync/apply', payload('POST', {
      source: 'models-dev',
      items: [{ model: claudeModel.model, base_prices: claudeModel.base_prices, pricing_style: 'openai' }],
    }))
    const claudeAfter = (await get('/pricing/models')).models.find((m: { model: string }) => m.model === 'claude-sonnet-5-5')
    expect(claudeAfter.pricing_style).toBe('claude')
    d.close()
  })

  it('only toggles AI providers with native status support', async () => {
    const now = Date.parse('2026-11-13T12:34:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()

    // 3. AI Provider 能力校验：openai-api 返回 409，claude-paused 支持启停
    expect((await d.request(api + '/ai-providers/openai-api/status', payload('PATCH', { disabled: true }))).status).toBe(409)
    expect((await d.request(api + '/ai-providers/claude-paused/status', payload('PATCH', { disabled: false }))).status).toBe(200)
    expect(await get('/usage/identities/claude-paused')).toMatchObject({ disabled: false })
    await d.request(api + '/ai-providers/claude-paused/status', payload('PATCH', { disabled: true }))
    d.close()
  })

  it('reports expired credentials without misclassifying healthy accounts', async () => {
    const now = Date.parse('2026-11-13T12:34:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()

    // 4. 巡检自洽性：排除 codex-paused，主力账号为 normal，仅 codex-expired 为 unauthorized_401
    const inspection = await (await d.request(api + '/quota/inspection', { method: 'POST' })).json()
    expect(inspection.results.some((r: { auth_index: string }) => r.auth_index === 'codex-paused')).toBe(false)
    expect(inspection.results.find((r: { auth_index: string }) => r.auth_index === 'codex-pro20').status).toBe('normal')
    expect(inspection.results.find((r: { auth_index: string }) => r.auth_index === 'claude-max20').status).toBe('normal')
    const invalidResults = inspection.results.filter((r: { status: string }) => r.status !== 'normal')
    expect(invalidResults).toHaveLength(1)
    expect(invalidResults[0]).toMatchObject({ auth_index: 'codex-expired', status: 'unauthorized_401', http_status_code: 401 })
    const expiredRefresh = await get('/quota/refresh/codex-expired')
    expect(expiredRefresh).toMatchObject({ authIndex: 'codex-expired', status: 'failed', http_status_code: 401 })
    d.close()
  })

  it('redeems the selected Codex reset credit and rejects exhausted balances', async () => {
    const now = Date.parse('2026-11-13T12:34:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()

    const creditsBefore = await get('/quota/reset-credits/codex-pro20')
    expect(creditsBefore.availableCount).toBe(2)
    expect(creditsBefore.credits).toHaveLength(2)
    const selectedCard = { auth_index: 'codex-pro20', credit_id: creditsBefore.credits[1].id }
    expect((await d.request(api + '/quota/reset', payload('POST', selectedCard))).status).toBe(200)
    const repeat = await d.request(api + '/quota/reset', payload('POST', selectedCard))
    expect(await repeat.json()).toEqual({ authIndex: 'codex-pro20', code: 'no_credit' })
    const creditsAfter = await get('/quota/reset-credits/codex-pro20')
    expect(creditsAfter.availableCount).toBe(1)
    expect(creditsAfter.credits).toEqual([creditsBefore.credits[0]])
    expect((await d.request(api + '/quota/reset', payload('POST', { auth_index: 'codex-pro20' }))).status).toBe(200)
    expect((await d.request(api + '/quota/reset', payload('POST', { auth_index: 'codex-pro20' }))).status).toBe(400)
    d.close()
  })

  it('stops replay and preserves marked history after credential mutations', async () => {
    let now = Date.parse('2026-11-13T12:34:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()

    // 6. 禁用和删除真正阻断实时回放，并同步筛选器、404 与历史记录
    const initialSources = (await get('/usage/events/filters/sources')).sources.map((s: { value: string }) => s.value)
    expect(initialSources).not.toContain('codex-paused')
    expect(initialSources).toContain('codex-pro20')
    expect(initialSources).toContain('codex-expired')

    await d.request(api + '/credentials/codex-pro20/status', payload('PATCH', { disabled: true }))
    const countBeforeReplay = d.data.all().filter(e => e.identityId === 'codex-pro20').length
    now += 200 * 8000
    expect(d.data.all().filter(e => e.identityId === 'codex-pro20').length).toBe(countBeforeReplay)

    await d.request(api + '/credentials', payload('DELETE', { names: ['codex-expired.json', 'codex-plus.json'] }))
    const afterDeleteSources = (await get('/usage/events/filters/sources')).sources.map((s: { value: string }) => s.value)
    expect(afterDeleteSources).not.toContain('codex-expired')
    expect(afterDeleteSources).not.toContain('codex-plus')

    const plusCountBefore = d.data.all().filter(e => e.identityId === 'codex-plus').length
    now += 100 * 8000
    expect(d.data.all().filter(e => e.identityId === 'codex-plus').length).toBe(plusCountBefore)

    // 已删除身份的单条路由全部返回 404
    expect((await d.request(api + '/usage/identities/codex-plus')).status).toBe(404)
    expect((await d.request(api + '/usage/identities/codex-plus', payload('PATCH', { alias: 'Nope' }))).status).toBe(404)
    expect((await d.request(api + '/usage/identities/codex-plus/errors')).status).toBe(404)
    expect((await d.request(api + '/usage/identities/codex-plus/stats/reset', { method: 'POST' })).status).toBe(404)
    expect((await d.request(api + '/credentials/codex-plus/status', payload('PATCH', { disabled: false }))).status).toBe(404)
    expect((await d.request(api + '/credentials/codex-plus/priority', payload('PATCH', { priority: 1 }))).status).toBe(404)
    expect((await d.request(api + '/quota/refresh/codex-plus')).status).toBe(404)
    expect((await d.request(api + '/quota/reset', payload('POST', { auth_index: 'codex-plus' }))).status).toBe(404)
    expect((await d.request(api + '/quota/reset-credits/codex-plus')).status).toBe(404)
    expect((await d.request(api + '/quota/history/codex-plus')).status).toBe(404)

    const cacheAfterDelete = await (await d.request(api + '/quota/cache', payload('POST', { auth_indexes: ['codex-plus', 'claude-max20'] }))).json()
    expect(cacheAfterDelete.items.map((item: { auth_index: string }) => item.auth_index)).toEqual(['claude-max20'])
    const refreshAfterDelete = await (await d.request(api + '/quota/refresh', payload('POST', { auth_indexes: ['codex-plus', 'claude-max20'] }))).json()
    expect(refreshAfterDelete.tasks.map((t: { authIndex: string }) => t.authIndex)).toEqual(['claude-max20'])
    expect(refreshAfterDelete.rejected).toEqual([{ authIndex: 'codex-plus', error: 'not_found' }])

    const deletedEventRow = (await get('/usage/events?range=today&source=codex-plus&page_size=1')).events[0]
    expect(deletedEventRow.isDelete).toBe(true)
    expect(deletedEventRow).not.toHaveProperty('source_type')
    d.close()
  })

  it('keeps quota cycle identities and deletions across a reset', async () => {
    let now = Date.parse('2026-12-04T12:00:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const path = api + '/quota/history/antigravity-ultra'
    const read = async (role: string) => (await d.request(path + '?window_role=' + role)).json()
    const before = (await read('gemini_5h')).cycles[0]
    const sibling = (await read('claude_gpt_5h')).cycles[0]
    expect((await d.request(path + '/cycles/' + before.id, { method: 'DELETE' })).status).toBe(200)
    expect((await read('gemini_5h')).selected_window.has_current_cycle).toBe(false)

    now = Date.parse(before.reset_at) + 1000
    const after = await read('gemini_5h')
    expect(after.selected_window.has_current_cycle).toBe(true)
    expect(after.cycles).toHaveLength(1)
    expect(after.cycles[0]).toMatchObject({ status: 'current', window_started_at: before.reset_at })
    expect(after.cycles[0].id).not.toBe(before.id)
    expect((await read('claude_gpt_5h')).cycles[1]).toMatchObject({ status: 'completed', id: sibling.id, reset_at: sibling.reset_at })
    d.close()
  })

  it('starts a fresh admin session after logging out and back in', async () => {
    let now = Date.parse('2026-11-13T12:00:00Z')
    const d = createDemoTransport(() => now)
    const session = async () => (await (await d.request(api + '/auth/sessions')).json()).items[0]
    await login(d)
    expect((await d.request(api + '/auth/sessions/demo-session', payload('PATCH', { alias: 'First visit' }))).status).toBe(200)
    expect(await session()).toMatchObject({ alias: 'First visit', loginAt: '2026-11-13T12:00:00.000Z' })
    await d.request(api + '/auth/logout', { method: 'POST' })
    now += 60_000
    await login(d)
    expect(await session()).toMatchObject({ alias: '', loginAt: '2026-11-13T12:01:00.000Z' })
    d.close()
  })

  it('persists edits and simulated tasks only until refresh, and returns local downloads', async () => {
    let now = Date.parse('2026-11-13T12:00:00Z')
    const d = createDemoTransport(() => now)
    await login(d)
    const get = async (path: string) => (await d.request(api + path)).json()
    const identities = await get('/usage/identities/page?auth_type=1&page=1&page_size=10')
    const id = identities.identities[0].id
    await d.request(api + `/usage/identities/${id}`, payload('PATCH', { alias: 'Example alias' }))
    await d.request(api + `/credentials/${id}/priority`, payload('PATCH', { priority: 7 }))
    await d.request(api + `/credentials/${id}/status`, payload('PATCH', { disabled: true }))
    expect(await get(`/usage/identities/${id}`)).toMatchObject({ alias: 'Example alias', priority: 7, disabled: true })
    await d.request(api + '/usage/api-keys/key-1', payload('PATCH', { keyAlias: 'Example key' }))
    expect((await get('/usage/api-keys/settings')).items.find((k: { id: string }) => k.id === 'key-1').keyAlias).toBe('Example key')
    const before = (await get('/quota/history/' + id)).cycles
    await d.request(api + `/quota/history/${id}/cycles/${before[1].id}`, { method: 'DELETE' })
    expect((await get('/quota/history/' + id)).cycles.length).toBe(before.length - 1)
    await d.request(api + '/quota/refresh', payload('POST', { auth_indexes: [id] }))
    expect(await get('/quota/refresh/' + id)).toMatchObject({ status: 'completed' })
    const prices = await get('/pricing/models'), model = prices.models[0]
    model.base_prices.input += 10
    await d.request(api + '/pricing/models', payload('PUT', model))
    expect((await get('/pricing/models')).models[0].base_prices.input).toBe(model.base_prices.input)
    const events = await get('/usage/events?range=today&page_size=1'), eventId = events.events[0].id
    expect((await d.request(api + `/usage/events/${eventId}/request-log`)).status).toBe(501)
    expect(JSON.stringify(events)).not.toContain('raw_message')
    now += 1000
    const reset = await d.request(api + `/usage/identities/${id}/stats/reset`, { method: 'POST' })
    expect((await reset.json()).total_requests).toBe(0)
    const fresh = createDemoTransport(() => now)
    await login(fresh)
    expect(await (await fresh.request(api + `/usage/identities/${id}`)).json()).toMatchObject({ alias: null, priority: 0, disabled: false })
    d.close(); fresh.close()
  })
})
