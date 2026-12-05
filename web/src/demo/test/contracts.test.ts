import { describe, expect, it } from 'vitest'
import { createDemoTransport, DEMO_PASSWORD } from '../transport'
import { priceEvent } from '../pricing'
import type { ModelPricingConfig } from '@/lib/types'

const base = '/api/v1'
const write = (method: string, value: unknown): RequestInit => ({ method, body: JSON.stringify(value) })

describe('demo endpoint contracts', () => {
  it('covers the dashboard reads and makes simulated writes observable', async () => {
    const d = createDemoTransport(() => Date.parse('2026-11-13T12:00:00Z'))
    const req = (path: string, init?: RequestInit) => d.request(base + path, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const ids = await (await req('/usage/identities')).json()
    const id = ids.identities.find((i: { auth_type: number }) => i.auth_type === 1).id
    const provider = ids.identities.find((i: { auth_type: number; type: string }) => i.auth_type === 2 && i.type !== 'openai').id
    const health = ids.identities.find((i: { id: string }) => i.id === id).credential_health
    expect(health.buckets).toHaveLength(30)
    expect(health.buckets.reduce((n: number, b: { success: number; failure: number }) => n + b.success + b.failure, 0)).toBe(health.total_success + health.total_failure)
    const errorId = d.data.all().find(e => e.failed)!.identityId
    const errorPage = await (await req(`/usage/identities/${errorId}/errors?page_size=1`)).json()
    if (errorPage.has_more) {
      const next = await (await req(`/usage/identities/${errorId}/errors?page_size=1&cursor=${errorPage.next_cursor}`)).json()
      expect(next.events[0].id).not.toBe(errorPage.events[0].id)
    }
    const event = (await (await req('/usage/events?range=7d&page_size=1')).json()).events[0]
    const reads = [
      '/startup/status', '/auth/session', '/auth/sessions', '/usage/overview?range=7d', '/usage/overview/comparisons?range=7d',
      '/usage/overview/realtime?window=30m', '/usage/activity?window=week', '/usage/analysis?range=7d', '/usage/analysis/latency?range=7d',
      '/usage/events?range=7d', '/usage/events/filters/models', '/usage/events/filters/sources',
      '/usage/identities', '/usage/identities/page?auth_type=1&sort=priority', `/usage/identities/${id}`, `/usage/identities/${id}/errors`,
      '/usage/api-keys', '/usage/api-keys/options?scope=overview&range=7d', '/usage/api-keys/options?scope=realtime&window=60m', '/usage/api-keys/settings',
      `/quota/refresh/${id}`, `/quota/history/${id}?window_role=primary`, `/quota/reset-credits/${id}`, `/quota/claude-reset-grants/claude-max20`,
      '/quota/inspection', '/quota/auto-refresh/settings', '/status', '/version', '/update/check', '/models', '/pricing/models', '/pricing/model-options',
      '/pricing/recalculations/options', '/pricing/recalculations/current', '/pricing/sync/fetch?source=models-dev', '/pricing/sync/fetch?source=litellm',
    ]
    for (const path of reads) expect((await req(path)).status, path).toBe(200)
    const calls: Array<[string, RequestInit]> = [
      ['/quota/cache', write('POST', { auth_indexes: [id] })], ['/quota/refresh', write('POST', { auth_indexes: [id] })],
      ['/quota/inspection', { method: 'POST' }], ['/quota/reset', write('POST', { auth_index: id })],
      ['/quota/auto-refresh/settings', write('PUT', { enabled: true, schedule: { unit: 'hour', value: 1 } })],
      [`/credentials/${id}/status`, write('PATCH', { disabled: true })], [`/ai-providers/${provider}/priority`, write('PATCH', { priority: 8 })],
      [`/usage/api-keys/key-1`, write('PATCH', { keyAlias: 'Named key' })], ['/auth/sessions/demo-session', write('PATCH', { alias: 'Browser' })],
    ]
    for (const [path, init] of calls) expect((await req(path, init)).status, `${init.method} ${path}`).toBe(200)
    expect(await (await req('/quota/auto-refresh/settings')).json()).toMatchObject({ enabled: true, schedule: { unit: 'hour', value: 1 } })
    const inspection = await (await req('/quota/inspection')).json()
    expect(inspection.unauthorized_401_402).toBe(1)
    const invalid = inspection.results.find((item: { status: string }) => item.status === 'unauthorized_401')
    expect(invalid.auth_index).toBe('codex-expired')
    expect((await req('/credentials/status', write('PATCH', { names: [invalid.file_name], disabled: true }))).status).toBe(200)
    expect(await (await req(`/usage/identities/${invalid.auth_index}`)).json()).toMatchObject({ disabled: true })
    expect(await (await req(`/usage/identities/${id}`)).json()).toMatchObject({ disabled: true })
    expect(await (await req(`/usage/identities/${provider}`)).json()).toMatchObject({ priority: 8 })
    const download = await req('/usage/events/export?range=7d&format=csv')
    expect(download.headers.get('content-disposition')).toContain('usage-events.csv')
    expect(await download.text()).toContain('total_tokens')
    expect((await (await req('/status')).json()).cpa_request_log_access_enabled).toBe(false)
    expect((await req(`/usage/events/${event.id}/request-log`)).status).toBe(501)
    expect((await req(`/usage/events/${event.id}/request-log/download-token`, { method: 'POST' })).status).toBe(501)
    const pricing = await (await req('/pricing/models')).json()
    const task = await req('/pricing/recalculations', write('POST', { start_at: '2026-11-13T00:00:00Z', config_revision: pricing.config_revision }))
    expect(task.status).toBe(200)
    expect(await (await req('/pricing/recalculations/current')).json()).toMatchObject({ status: 'completed' })
    const modelName = pricing.models[0].model
    expect((await req('/pricing/models?model=' + encodeURIComponent(modelName), { method: 'DELETE' })).status).toBe(200)
    expect((await (await req('/models')).json()).data.some((item: { id: string }) => item.id === modelName)).toBe(true)
    const snapshot = await (await req('/pricing/sync/fetch?source=models-dev')).json()
    const candidate = snapshot.matches.find((item: { model: string }) => item.model === modelName)
    expect(candidate).toBeTruthy()
    expect((await req('/pricing/sync/apply', write('POST', { source: snapshot.source, items: [candidate] }))).status).toBe(200)
    expect((await (await req('/pricing/models')).json()).models.find((m: { model: string }) => m.model === candidate.model).base_prices).toEqual(candidate.base_prices)
    expect((await req('/credentials', write('DELETE', { names: [invalid.file_name] }))).status).toBe(200)
    expect((await (await req('/usage/identities')).json()).identities.some((i: { id: string }) => i.id === invalid.auth_index)).toBe(false)
    expect((await req(`/usage/identities/${invalid.auth_index}`)).status).toBe(404)
    d.close()
  })

  it('advances configured quota refresh only for active enabled credentials on the in-memory clock', async () => {
    let now = Date.parse('2026-11-13T12:00:00Z')
    const d = createDemoTransport(() => now), req = (path: string, init?: RequestInit) => d.request(base + path, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const cached = async (id: string) => (await (await req('/quota/cache', write('POST', { auth_indexes: [id] }))).json()).items[0]
    const before = (await cached('codex-pro20')).quota.quota[0].usedPercent
    await req('/quota/auto-refresh/settings', write('PUT', { enabled: true, schedule: { unit: 'minute', value: 1 } }))
    now += 60000
    expect((await cached('codex-pro20')).quota.quota[0].usedPercent).toBe(before + 3)
    expect((await cached('codex-paused')).quota.quota[0].usedPercent).toBe(0)
    expect((await cached('codex-expired')).status).toBe('failed')
    d.close()
  })

  it('calculates price branches and matching multipliers from the same event', () => {
    const d = createDemoTransport(), original = d.data.all()[0]
    const time = Date.parse('2026-11-10T02:00:00Z') // 周二 UTC 02:00
    const event = { ...original, time, keyId: 'key-1', tokens: { ...original.tokens, input_tokens: 1000, output_tokens: 200, cache_read_tokens: 100, cache_creation_tokens: 50 } }
    const config: ModelPricingConfig = { model: event.model, pricing_style: 'openai', model_multiplier: 2,
      base_prices: { input: 1, output: 1, cache_read: 1, cache_write: 1 },
      conditional_multipliers: [{ key: 'api_group_key', value: 'key-1', multiplier: 3 }],
      branches: [{ id: 'branch', name: 'work', days: 'weekday', context: { type: 'gt', threshold: 999 }, period: { type: 'window', start: '01:00', end: '04:00' }, prices: { input: 2, output: 3, cache_read: 0.5, cache_write: 4 } }] }
    expect(priceEvent(event, config)).toBeCloseTo((850 * 2 + 200 * 3 + 100 * 0.5 + 50 * 4) * 6 / 1000000, 10)
    d.close()
  })
})
