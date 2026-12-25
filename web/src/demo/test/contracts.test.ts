// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDemoTransport, DEMO_API_KEY, DEMO_PASSWORD } from '../transport'
import { priceEvent } from '../pricing'
import { getStartupStatus } from '@/lib/startup'
import * as apiClient from '@/lib/api'
import * as rankingApi from '@/components/usage/ranking/rankingApi'
import { fakeRankingService } from './rankingFake'
import type { ModelPricingConfig, UsageQuotaRow, UsageSubscriptionBillingInput } from '@/lib/types'

const base = '/api/v1'
const repoRoot = path.resolve(import.meta.dirname, '../../../..')
const write = (method: string, value: unknown): RequestInit => ({ method, body: JSON.stringify(value) })
const subscriptionPath = '/usage/identities/codex-pro20/subscription-billing'
const monthlySubscription = { auto_renew: false, interval: 'month', interval_count: 1, current_period_end: '2027-01-31 12:00:00' } satisfies UsageSubscriptionBillingInput
const januaryExpiry = '2027-01-31T12:00:00.000Z'
const februaryExpiry = '2027-02-28T12:00:00.000Z'

type ExtractedEndpoint = { method: string; template: string }

function normalizeApiPathExpression(node: ts.Expression, sourceFile: ts.SourceFile): string[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [node.text]
  }
  if (ts.isConditionalExpression(node)) {
    return [...normalizeApiPathExpression(node.whenTrue, sourceFile), ...normalizeApiPathExpression(node.whenFalse, sourceFile)]
  }
  if (ts.isTemplateExpression(node)) {
    let variants = [node.head.text]
    for (const span of node.templateSpans) {
      const exprText = span.expression.getText(sourceFile)
      if (exprText.includes('credentialStatusPathByKind')) {
        variants = variants.flatMap(prefix => [`${prefix}/credentials`, `${prefix}/ai-providers`])
      } else {
        variants = variants.map(prefix => `${prefix}:param`)
      }
      variants = variants.map(prefix => `${prefix}${span.literal.text}`)
    }
    return variants
  }
  if (ts.isIdentifier(node) && node.text === 'path') {
    // fetchUsageOverviewComparisons 依据 options.keyViewer 选择两个比较端点。
    return ['/key-overview/comparisons', '/usage/overview/comparisons']
  }
  throw new Error(`Unhandled apiPath expression in AST extractor: ${node.getText(sourceFile)}`)
}

function extractApiEndpointsFromSource(relPath: string): ExtractedEndpoint[] {
  const fullPath = path.join(repoRoot, relPath)
  const content = readFileSync(fullPath, 'utf8')
  const sourceFile = ts.createSourceFile(fullPath, content, ts.ScriptTarget.Latest, true)
  const endpoints: ExtractedEndpoint[] = []

  const extractMethod = (initExpr: ts.Expression | undefined): string => {
    if (!initExpr || !ts.isObjectLiteralExpression(initExpr)) return 'GET'
    for (const prop of initExpr.properties) {
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'method' && ts.isStringLiteral(prop.initializer)) {
        return prop.initializer.text.toUpperCase()
      }
    }
    return 'GET'
  }

  const findApiPathCall = (node: ts.Node): ts.CallExpression | null => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'apiPath') return node
    let found: ts.CallExpression | null = null
    ts.forEachChild(node, child => {
      if (!found) found = findApiPathCall(child)
    })
    return found
  }

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'apiFetch' && node.arguments.length >= 1) {
      const apiPathCall = findApiPathCall(node.arguments[0])
      if (apiPathCall && apiPathCall.arguments.length >= 1) {
        const method = extractMethod(node.arguments[1])
        for (const template of normalizeApiPathExpression(apiPathCall.arguments[0], sourceFile)) {
          endpoints.push({ method, template: template.split('?')[0] })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return endpoints
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('demo endpoint contracts', () => {
  it.each([[false, false], [true, false], [false, true], [true, true]])('isolates shared files with details=%s refresh=%s', async (canViewDetail, canRefreshQuota) => {
    const demo = createDemoTransport(() => Date.parse('2026-11-13T12:00:00Z'))
    const req = (path: string, init?: RequestInit) => demo.request(base + path, init)
    const config = '/usage/api-keys/key-1/credential-access'
    const file = '/key-credentials/codex-pro20'
    const batch = (ids: string[]) => write('POST', { auth_indexes: ids })
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const { access: expected } = await (await req(config)).json()
    const access = { identityIds: ['codex-pro20', 'codex-paused'], canViewDetail, canRefreshQuota }
    const expectedAccounts = Object.fromEntries(access.identityIds.map(name => [name, { name }]))
    expect((await req(config, write('PUT', { expected, access, expectedAccounts }))).status).toBe(204)
    await req('/auth/logout', { method: 'POST' })
    await req('/auth/api-key-login', write('POST', { apiKey: DEMO_API_KEY }))
    expect((await (await req('/auth/session')).json()).api_key.has_credentials).toBe(true)
    const page = await (await req('/key-credentials/page?api_key_id=key-2&sort=total_requests')).json()
    expect(page).toMatchObject({ total_count: 2, canViewDetail, canRefreshQuota })
    expect(page.identities[0]).toMatchObject({ id: 'codex-paused', quota_refresh_supported: true })
    expect(page.identities[0]).not.toHaveProperty('file_name')
    expect((await req(config)).status).toBe(403)
    expect((await req('/usage/identities/codex-pro20')).status).toBe(403)
    expect((await req('/key-credentials/quota/cache', batch(['codex-pro20', 'claude-pro']))).status).toBe(404)
    const detail = await req(file)
    expect(detail.status).toBe(canViewDetail ? 200 : 403)
    if (canViewDetail) {
      const fields = await detail.json()
      expect(fields.file_name).toBe('codex-pro20.json')
      for (const key of ['file_path', 'note', 'last_aggregated_usage_event_id']) expect(fields).not.toHaveProperty(key)
    }
    const requests = await req(`${file}/requests?source=claude-pro`)
    expect(requests.status).toBe(canViewDetail ? 200 : 403)
    if (canViewDetail) {
      const { events } = await requests.json()
      expect(events.length).toBeGreaterThan(0)
      expect(new Set(events.map((event: { auth_index: string }) => event.auth_index))).toEqual(new Set(['codex-pro20']))
    }
    expect((await req('/key-credentials/quota/cache', batch(access.identityIds))).status).toBe(200)
    expect((await req('/key-credentials/quota/refresh', batch(access.identityIds))).status).toBe(canRefreshQuota ? 400 : 403)
    expect((await req('/key-credentials/quota/refresh', batch(['codex-pro20']))).status).toBe(canRefreshQuota ? 200 : 403)
    expect((await req('/key-credentials/quota/refresh/codex-pro20')).status).toBe(canRefreshQuota ? 200 : 403)
  })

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

  it('guards against missing endpoints across api.ts and startup.ts and verifies real client parsers', async () => {
    const discovered = [
      ...extractApiEndpointsFromSource('web/src/lib/startup.ts'),
      ...extractApiEndpointsFromSource('web/src/lib/api.ts'),
    ]
    const uniqueEndpoints = Array.from(new Map(discovered.map(e => [`${e.method} ${e.template}`, e])).values())
    expect(uniqueEndpoints.length).toBeGreaterThanOrEqual(60)

    const controlledUnsupported = new Map<string, () => [string, RequestInit?]>([
      ['POST /auth/oidc/login', () => ['/auth/oidc/login', write('POST', { return_to: '/' })]],
      ['POST /usage/events/import', () => ['/usage/events/import', { method: 'POST' }]],
      ['GET /usage/events/export', () => ['/usage/events/export?range=7d&format=json']],
      ['GET /usage/events/:param/request-log', () => ['/usage/events/1/request-log']],
      ['POST /usage/events/:param/request-log/download-token', () => ['/usage/events/1/request-log/download-token', { method: 'POST' }]],
    ])

    const adminProbes = new Map<string, (ctx: { eventId: string; cycleId: number; model: string; revision: number; recalcStart: string }) => [string, RequestInit?]>([
      ['GET /startup/status', () => ['/startup/status']],
      ['GET /auth/session', () => ['/auth/session']],
      ['POST /auth/login', () => ['/auth/login', write('POST', { password: DEMO_PASSWORD })]],
      ['GET /auth/sessions', () => ['/auth/sessions']],
      ['PATCH /auth/sessions/:param', () => ['/auth/sessions/demo-session', write('PATCH', { alias: 'Ops' })]],
      ['GET /usage/overview', () => ['/usage/overview?range=7d']],
      ['GET /usage/overview/comparisons', () => ['/usage/overview/comparisons?range=7d']],
      ['GET /usage/overview/realtime', () => ['/usage/overview/realtime?window=15m']],
      ['GET /usage/activity', () => ['/usage/activity?window=week']],
      ['GET /usage/events/filters/models', () => ['/usage/events/filters/models']],
      ['GET /usage/events/filters/sources', () => ['/usage/events/filters/sources']],
      ['GET /usage/events/live', () => ['/usage/events/live?range=today&page_size=10']],
      ['GET /usage/events', () => ['/usage/events?range=7d&page_size=10']],
      ['GET /usage/sessions', () => ['/usage/sessions?range=7d']],
      ['GET /usage/identities/:param/errors', () => ['/usage/identities/codex-expired/errors?page_size=10']],
      ['GET /usage/identities', () => ['/usage/identities']],
      ['GET /usage/identities/:param', () => ['/usage/identities/codex-pro20']],
      ['GET /usage/identities/:param/models', () => ['/usage/identities/codex-pro20/models?range=7d']],
      ['GET /usage/identities/page', () => ['/usage/identities/page?auth_type=1&page=1&page_size=10']],
      ['PATCH /usage/identities/:param', () => ['/usage/identities/codex-pro20', write('PATCH', { alias: 'Main Codex' })]],
      ['PUT /usage/identities/:param/subscription-billing', () => [subscriptionPath, write('PUT', { ...monthlySubscription, expected_period_end: null })]],
      ['POST /usage/identities/:param/subscription-billing/renew', () => [subscriptionPath + '/renew', write('POST', { expected_period_end: januaryExpiry })]],
      ['POST /usage/identities/:param/subscription-billing/undo', () => [subscriptionPath + '/undo', write('POST', {
        expected_period_end: februaryExpiry,
        previous: { current_period_end: januaryExpiry, anchor_day: 31, last_renewed_at: null, last_renewed_by: null },
      })]],
      ['DELETE /usage/identities/:param/subscription-billing', () => [subscriptionPath, { method: 'DELETE' }]],
      ['POST /usage/identities/:param/stats/reset', () => ['/usage/identities/codex-plus/stats/reset', { method: 'POST' }]],
      ['POST /quota/cache', () => ['/quota/cache', write('POST', { auth_indexes: ['codex-pro20'] })]],
      ['GET /quota/history/:param', () => ['/quota/history/codex-pro20?window_role=primary']],
      ['PUT /quota/history/:param/cycles/:param/subscription-plan', ctx => [`/quota/history/codex-pro20/cycles/${ctx.cycleId}/subscription-plan`, write('PUT', { plan: 'plus' })]],
      ['DELETE /quota/history/:param/cycles/:param', ctx => [`/quota/history/codex-pro20/cycles/${ctx.cycleId}`, { method: 'DELETE' }]],
      ['POST /quota/refresh', () => ['/quota/refresh', write('POST', { auth_indexes: ['codex-pro20'] })]],
      ['GET /quota/inspection', () => ['/quota/inspection']],
      ['POST /quota/inspection', () => ['/quota/inspection', { method: 'POST' }]],
      ['POST /quota/reset', () => ['/quota/reset', write('POST', { auth_index: 'codex-pro20' })]],
      ['GET /quota/reset-credits/:param', () => ['/quota/reset-credits/codex-pro20']],
      ['GET /quota/claude-reset-grants/:param', () => ['/quota/claude-reset-grants/claude-max20']],
      ['GET /quota/refresh/:param', () => ['/quota/refresh/codex-pro20']],
      ['PATCH /credentials/status', () => ['/credentials/status', write('PATCH', { names: ['claude-pro.json'], disabled: true })]],
      ['PATCH /credentials/:param/status', () => ['/credentials/claude-pro/status', write('PATCH', { disabled: false })]],
      ['PATCH /ai-providers/:param/status', () => ['/ai-providers/claude-paused/status', write('PATCH', { disabled: true })]],
      ['PATCH /credentials/:param/priority', () => ['/credentials/codex-pro20/priority', write('PATCH', { priority: 5 })]],
      ['PATCH /ai-providers/:param/priority', () => ['/ai-providers/xai-api/priority', write('PATCH', { priority: 3 })]],
      ['DELETE /credentials', () => ['/credentials', write('DELETE', { names: ['codex-expired.json'] })]],
      ['GET /usage/analysis', () => ['/usage/analysis?range=7d']],
      ['GET /usage/analysis/latency', () => ['/usage/analysis/latency?range=7d']],
      ['GET /usage/analysis/subscription-quotas', () => ['/usage/analysis/subscription-quotas']],
      ['GET /usage/api-keys/options', () => ['/usage/api-keys/options?scope=overview&range=7d']],
      ['GET /usage/api-keys', () => ['/usage/api-keys']],
      ['GET /usage/api-keys/settings', () => ['/usage/api-keys/settings']],
      ['GET /usage/api-keys/:param/credential-access', () => ['/usage/api-keys/key-1/credential-access']],
      ['PUT /usage/api-keys/:param/credential-access', () => ['/usage/api-keys/key-1/credential-access', write('PUT', { expected: { identityIds: [], canViewDetail: false, canRefreshQuota: false }, access: { identityIds: ['codex-pro20'], canViewDetail: true, canRefreshQuota: true }, expectedAccounts: { 'codex-pro20': { name: 'codex-pro20' } } })]],
      ['PATCH /usage/api-keys/:param', () => ['/usage/api-keys/key-1', write('PATCH', { keyAlias: 'Primary Key' })]],
      ['GET /status', () => ['/status']],
      ['GET /version', () => ['/version']],
      ['GET /quota/auto-refresh/settings', () => ['/quota/auto-refresh/settings']],
      ['PUT /quota/auto-refresh/settings', () => ['/quota/auto-refresh/settings', write('PUT', { enabled: false, schedule: null })]],
      ['GET /update/check', () => ['/update/check']],
      ['GET /models', () => ['/models']],
      ['GET /pricing/models', () => ['/pricing/models']],
      ['GET /pricing/model-options', () => ['/pricing/model-options']],
      ['PUT /pricing/models', ({ model }) => ['/pricing/models', write('PUT', { model, pricing_style: 'openai', base_prices: { input: 1, output: 2, cache_read: 0.1, cache_write: 1.25 }, model_multiplier: 1, conditional_multipliers: [], branches: [] })]],
      ['DELETE /pricing/models', ({ model }) => [`/pricing/models?model=${encodeURIComponent(model)}`, { method: 'DELETE' }]],
      ['GET /pricing/recalculations/options', () => ['/pricing/recalculations/options']],
      ['POST /pricing/recalculations', ({ revision, recalcStart }) => ['/pricing/recalculations', write('POST', { start_at: recalcStart, config_revision: revision })]],
      ['GET /pricing/recalculations/current', () => ['/pricing/recalculations/current']],
      ['GET /pricing/sync/fetch', () => ['/pricing/sync/fetch?source=models-dev']],
      ['POST /pricing/sync/apply', ({ model }) => ['/pricing/sync/apply', write('POST', { source: 'models-dev', items: [{ model, base_prices: { input: 1.1, output: 2.2, cache_read: 0.11, cache_write: 1.3 }, pricing_style: 'openai' }] })]],
      // 会话销毁端点放于末尾阶段单独校验
      ['DELETE /auth/sessions/:param', () => ['/auth/sessions/demo-session', { method: 'DELETE' }]],
      ['POST /auth/logout', () => ['/auth/logout', { method: 'POST' }]],
    ])

    const keyViewerProbes = new Map<string, () => [string, RequestInit?]>([
      ['POST /auth/api-key-login', () => ['/auth/api-key-login', write('POST', { apiKey: DEMO_API_KEY })]],
      ['GET /key-credentials/page', () => ['/key-credentials/page']],
      ['GET /key-credentials/:param', () => ['/key-credentials/codex-pro20']],
      ['GET /key-credentials/:param/errors', () => ['/key-credentials/codex-pro20/errors']],
      ['GET /key-credentials/:param/models', () => ['/key-credentials/codex-pro20/models?range=7d']],
      ['GET /key-credentials/:param/quota-history', () => ['/key-credentials/codex-pro20/quota-history']],
      ['GET /key-credentials/:param/requests', () => ['/key-credentials/codex-pro20/requests']],
      ['POST /key-credentials/quota/refresh', () => ['/key-credentials/quota/refresh', write('POST', { auth_indexes: ['codex-pro20'] })]],
      ['GET /key-credentials/quota/refresh/:param', () => ['/key-credentials/quota/refresh/codex-pro20']],
      ['POST /key-credentials/quota/cache', () => ['/key-credentials/quota/cache', write('POST', { auth_indexes: ['codex-pro20'] })]],
      ['GET /key-overview', () => ['/key-overview?range=7d']],
      ['GET /key-overview/comparisons', () => ['/key-overview/comparisons?range=7d']],
      ['GET /key-overview/realtime', () => ['/key-overview/realtime?window=15m']],
      ['GET /key-analysis', () => ['/key-analysis?range=7d']],
      ['GET /key-analysis/latency', () => ['/key-analysis/latency?range=7d']],
      ['GET /key-activity', () => ['/key-activity?window=week']],
    ])

    // 静态守卫：api.ts / startup.ts 新增的任何 apiPath 模板都必须在本守卫中被覆盖，否则立即失败。
    for (const endpoint of uniqueEndpoints) {
      const signature = `${endpoint.method} ${endpoint.template}`
      const covered = controlledUnsupported.has(signature) || adminProbes.has(signature) || keyViewerProbes.has(signature)
      expect(covered, `Uncovered endpoint in api.ts/startup.ts: ${signature}`).toBe(true)
    }

    // 动态守卫 1：逐个探测全部端点（受控不支持返回 501，其余必须 2xx 且绝不返回 501）。
    const d = createDemoTransport(() => Date.parse('2026-11-13T12:00:00Z'))
    const req = (p: string, init?: RequestInit) => d.request(base + p, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const eventId = (await (await req('/usage/events?range=7d&page_size=1')).json()).events[0].id
    const pricing = await (await req('/pricing/models')).json()
    const recalcOpts = await (await req('/pricing/recalculations/options')).json()
    const history = await (await req('/quota/history/codex-pro20')).json()
    const ctx = { eventId, cycleId: history.cycles[1].id, model: pricing.models[0].model as string, revision: pricing.config_revision as number, recalcStart: recalcOpts.latest_start as string }

    for (const [signature, build] of controlledUnsupported) {
      const [urlPath, init] = build()
      const resp = await req(urlPath, init)
      expect(resp.status, signature).toBe(501)
    }

    const sessionDestructive = new Set(['DELETE /auth/sessions/:param', 'POST /auth/logout'])
    for (const [signature, build] of adminProbes) {
      if (sessionDestructive.has(signature)) continue
      const [urlPath, init] = build(ctx)
      const controller = signature === 'GET /usage/events/live' ? new AbortController() : undefined
      const resp = await req(urlPath, controller ? { ...init, signal: controller.signal } : init)
      expect(resp.status, signature).toBeGreaterThanOrEqual(200)
      expect(resp.status, signature).toBeLessThan(300)
      expect(resp.status, signature).not.toBe(501)
      if (signature === 'PUT /pricing/models') ctx.revision += 1
      if (signature === 'DELETE /pricing/models') ctx.revision += 1
      if (signature === 'POST /pricing/sync/apply') ctx.revision += 1
      controller?.abort()
    }
    for (const signature of ['DELETE /auth/sessions/:param', 'POST /auth/logout'] as const) {
      await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
      const [urlPath, init] = adminProbes.get(signature)!(ctx)
      const resp = await req(urlPath, init)
      expect(resp.status, signature).toBeGreaterThanOrEqual(200)
      expect(resp.status, signature).toBeLessThan(300)
    }

    for (const [signature, build] of keyViewerProbes) {
      const [urlPath, init] = build()
      const resp = await req(urlPath, init)
      expect(resp.status, signature).toBeGreaterThanOrEqual(200)
      expect(resp.status, signature).toBeLessThan(300)
      expect(resp.status, signature).not.toBe(501)
    }
    d.close()

    // 动态守卫 2：通过真实 api.ts / startup.ts 导出函数走完关键流程，验证客户端解析逻辑。
    const rankingService = fakeRankingService()
    const clientDemo = createDemoTransport(() => Date.parse('2026-11-13T12:00:00Z'), { rankingFetch: rankingService.fetch })
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => clientDemo.request(input, init))

    expect((await getStartupStatus()).phase).toBe('ready')
    await apiClient.login(DEMO_PASSWORD)
    expect(await apiClient.getSession()).toMatchObject({ authenticated: true, role: 'admin', ranking_enabled: true })
    const rankingController = new AbortController()
    expect((await rankingApi.fetchRankingStatus(rankingController.signal)).status).toBe('unregistered')
    expect((await rankingApi.fetchCatalog(rankingController.signal)).avatars.length).toBeGreaterThan(0)
    for (const board of rankingApi.boards) {
      expect((await rankingApi.fetchLeaderboard(board, 'week', rankingController.signal, false)).board).toBe(board)
    }
    expect(rankingService.calls.every(url => url.startsWith('https://ranking.router-for.ai/'))).toBe(true)
    expect((await clientDemo.request(base + '/ranking/leaderboards/unknown/today')).status).toBe(400)
    expect((await apiClient.fetchStatus()).timezone).toBe('UTC')
    expect((await apiClient.fetchVersion()).updateCheckEnabled).toBe(false)
    expect((await apiClient.fetchUpdateCheck()).updateAvailable).toBe(false)
    expect((await apiClient.fetchAuthSessions()).items.length).toBeGreaterThan(0)
    expect((await apiClient.fetchUsageOverview({ range: '7d' })).summary?.daily_average_range_days).toBe(7)
    expect((await apiClient.fetchUsageOverviewComparisons({ range: '7d' })).timezone).toBe('UTC')
    expect((await apiClient.fetchUsageOverviewRealtime({ window: '30m' })).model_speed?.available).toBe(true)
    expect((await apiClient.fetchUsageActivity({ request: { window: 'week' } })).blocks).toHaveLength(364)
    expect((await apiClient.fetchAnalysis({ range: '7d' })).timezone).toBe('UTC')
    expect((await apiClient.fetchAnalysisLatency({ range: '7d' })).points.length).toBeGreaterThan(0)
    expect(await apiClient.fetchAnalysisSubscriptionQuotas()).toEqual({
      generated_at: '2026-11-13T12:00:00.000Z', timezone: 'UTC', items: [],
    })
    expect((await apiClient.fetchUsageEvents({ range: '7d' }, undefined, { pageSize: 20 })).events.length).toBeGreaterThan(0)
    expect(await apiClient.fetchUsageSessions({ range: '7d' })).toEqual({
      sessions: [], total_count: 0, has_more: false, data_time: '2026-11-13T12:00:00.000Z',
    })
    expect((await apiClient.fetchUsageEventModelFilterOptions()).models.length).toBeGreaterThan(0)
    expect((await apiClient.fetchUsageEventSourceFilterOptions()).sources.length).toBeGreaterThan(0)
    expect((await apiClient.fetchUsageIdentities()).identities.length).toBeGreaterThan(0)
    expect((await apiClient.fetchUsageIdentitiesPage(undefined, { authType: 1 })).identities.length).toBeGreaterThan(0)
    expect((await apiClient.fetchUsageIdentity('codex-pro20')).id).toBe('codex-pro20')
    // 固定时钟为 11 月 13 日，直接从原始事件按 UTC 七个自然日独立核对。
    const start = Date.parse('2026-11-07T00:00:00Z'), end = Date.parse('2026-11-14T00:00:00Z')
    const modelSets = []
    for (const id of ['codex-pro20', 'claude-max20']) {
      const rows = clientDemo.data.all().filter(e => e.identityId === id && e.time >= start && e.time < end)
      const names = [...new Set(rows.map(e => e.model))].sort()
      expect(names.length).toBeGreaterThan(0)
      modelSets.push(names)
      const expected = names.map(model => {
        const members = rows.filter(e => e.model === model)
        return { model, request_count: members.length, total_tokens: members.reduce((n, e) => n + e.tokens.total_tokens, 0) }
      })
      const result = await apiClient.fetchUsageIdentityModels(id, '7d')
      expect(result).toMatchObject({ identity_id: id, timezone: 'UTC', models: expected,
        summary: { request_count: rows.length, total_tokens: rows.reduce((n, e) => n + e.tokens.total_tokens, 0) } })
    }
    expect(modelSets[0]).not.toEqual(modelSets[1])
    expect((await clientDemo.request(base + '/usage/identities/codex-pro20/models?range=90d')).status).toBe(400)
    expect((await clientDemo.request(base + '/usage/identities/missing-id/models?range=7d')).status).toBe(404)
    expect(await apiClient.fetchCpaApiKeySettings()).toMatchObject({ hideApiKeyPlaintext: false })
    expect((await apiClient.fetchErrorEvents('codex-expired')).events[0].status_code).toBe(401)
    expect((await apiClient.fetchUsageQuotaCache(['codex-pro20', 'antigravity-ultra', 'claude-max20'])).items).toHaveLength(3)
    expect((await apiClient.startUsageQuotaInspection()).completed).toBe(true)
    expect((await apiClient.fetchUsageQuotaInspectionStatus()).unauthorized_401).toBe(1)
    expect((await apiClient.fetchUsageQuotaResetCredits('codex-pro20')).availableCount).toBe(2)
    expect((await apiClient.resetUsageQuota('codex-pro20')).windowsReset).toBe(1)
    expect((await apiClient.resetUsageQuota('codex-plus')).windowsReset).toBe(2)
    expect((await apiClient.fetchCodexQuotaHistory('codex-pro20')).cycles.length).toBeGreaterThan(0)
    expect((await apiClient.fetchQuotaAutoRefreshSettings()).enabled).toBe(false)
    expect((await apiClient.updateQuotaAutoRefreshSettings({ enabled: true, schedule: { unit: 'hour', value: 1 } })).enabled).toBe(true)
    expect((await apiClient.fetchAvailableModels()).data.length).toBeGreaterThan(0)
    const clientPricing = await apiClient.fetchPricingModels()
    expect((await apiClient.fetchPricingModelOptions()).models.length).toBeGreaterThan(0)
    const sampleRow = clientDemo.data.all()[0]
    clientDemo.data.all().push({ ...sampleRow, id: '999999', request_id: 'demo-request-failed-only', model: 'failed-only-typo-model', failed: true, status_code: 400 })
    expect((await apiClient.fetchPricingModelOptions()).models).not.toContain('failed-only-typo-model')
    expect((await apiClient.fetchUsageEventModelFilterOptions()).models).toContain('failed-only-typo-model')
    clientDemo.data.all().pop()
    const clientRecalcOpts = await apiClient.fetchPricingRecalculationOptions()
    expect((await apiClient.startPricingRecalculation({ start_at: clientRecalcOpts.latest_start!, config_revision: clientPricing.config_revision })).started).toBe(true)
    expect((await apiClient.fetchCurrentPricingRecalculation())?.status).toBe('completed')
    const syncMatches = await apiClient.fetchPricingSync('models-dev')
    expect((await apiClient.applyPricingSync({ source: 'models-dev', items: [syncMatches.matches[0]] })).models.length).toBeGreaterThan(0)
    expect((await apiClient.fetchCpaApiKeys()).items).toHaveLength(3)
    expect((await apiClient.fetchCpaApiKeySettings()).items.some(i => i.apiKey === 'demo-key-2')).toBe(true)
    expect((await apiClient.fetchCpaApiKeyOptions(undefined, { scope: 'overview', range: { range: '7d' } })).options.length).toBeGreaterThan(0)

    await apiClient.logout()
    await apiClient.loginWithCPAAPIKey('demo-key-2')
    expect(await apiClient.getSession()).toMatchObject({ authenticated: true, role: 'api_key_viewer', api_key: { id: 'key-2' } })
    await expect(apiClient.fetchUsageSessions({ range: '7d' })).rejects.toMatchObject({ status: 403 })
    expect((await apiClient.fetchKeyOverview({ range: '7d' })).summary?.daily_average_range_days).toBe(7)
    expect((await apiClient.fetchUsageOverviewComparisons({ range: '7d' }, { keyViewer: true })).api_keys?.map(k => k.key)).toEqual(['key-2'])
    expect((await apiClient.fetchKeyOverviewRealtime({ window: '15m' })).window).toBe('15m')
    expect((await apiClient.fetchKeyActivity({ request: { window: 'week' } })).blocks).toHaveLength(364)
    expect((await apiClient.fetchKeyAnalysis({ range: '7d' })).timezone).toBe('UTC')
    expect((await apiClient.fetchKeyAnalysisLatency({ range: '7d' })).points.length).toBeGreaterThan(0)
    clientDemo.close()
  })

  it('exposes simulated subscription edits, renewal, undo and expiry order through the client', async () => {
    let now = Date.parse('2027-01-30T12:00:00Z')
    const demo = createDemoTransport(() => now)
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => demo.request(input, init))
    await apiClient.login(DEMO_PASSWORD)

    const manual = await apiClient.updateUsageIdentitySubscriptionBilling('codex-pro20', monthlySubscription, null)
    expect(manual.subscription_billing).toMatchObject({
      current_period_start: '2026-12-31T12:00:00.000Z', current_period_end: januaryExpiry,
      remind_at: '2027-01-24T12:00:00.000Z', urgent_at: '2027-01-28T12:00:00.000Z',
    })
    await expect(apiClient.updateUsageIdentitySubscriptionBilling('codex-pro20', monthlySubscription, null))
      .rejects.toMatchObject({ status: 409, code: 'subscription_billing_conflict' })
    await apiClient.updateUsageIdentitySubscriptionBilling('claude-max20', {
      ...monthlySubscription, auto_renew: true, current_period_end: '2026-12-31 12:00:00',
    }, null)

    const renewal = await apiClient.renewUsageIdentitySubscriptionBilling('codex-pro20', januaryExpiry)
    expect(renewal.identity.subscription_billing).toMatchObject({ current_period_end: februaryExpiry, last_renewed_by: 'manual' })
    const page = await apiClient.fetchUsageIdentitiesPage(undefined, { authType: 1, sort: 'subscription_period_end' })
    expect(page.identities.slice(0, 2).map(row => row.id)).toEqual(['codex-pro20', 'claude-max20'])
    expect(page.identities.slice(2).every(row => !row.subscription_billing)).toBe(true)
    const restored = await apiClient.undoUsageIdentitySubscriptionBillingRenewal('codex-pro20', februaryExpiry, renewal.undo)
    expect(restored.subscription_billing).toEqual(manual.subscription_billing)
    await apiClient.clearUsageIdentitySubscriptionBilling('codex-pro20')
    expect((await apiClient.fetchUsageIdentity('codex-pro20')).subscription_billing).toBeUndefined()

    now = Date.parse('2027-03-01T12:00:00Z')
    expect((await apiClient.fetchUsageIdentity('claude-max20')).subscription_billing).toMatchObject({
      current_period_start: februaryExpiry, current_period_end: '2027-03-31T12:00:00.000Z',
      last_renewed_at: februaryExpiry, last_renewed_by: 'auto',
    })
    demo.close()
  })

  it.each(['manual', 'scheduled'])('caps Antigravity Ultra consumption on %s refresh', async mode => {
    let now = Date.parse('2026-12-04T12:00:00Z')
    const d = createDemoTransport(() => now)
    const req = (path: string, init?: RequestInit) => d.request(base + path, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const ids = { auth_indexes: ['antigravity-ultra'] }
    const remaining = async () => {
      const cached = await (await req('/quota/cache', write('POST', ids))).json()
      return cached.items[0].quota.quota[0].remainingFraction
    }
    if (mode === 'scheduled') await req('/quota/auto-refresh/settings', write('PUT', { enabled: true, schedule: { unit: 'minute', value: 1 } }))
    expect(await remaining()).toBeCloseTo(0.09)
    for (const expected of [0.06, 0.03, 0, 0]) {
      if (mode === 'manual') await req('/quota/refresh', write('POST', ids))
      else now += 60000
      expect(await remaining()).toBeCloseTo(expected)
    }
    d.close()
  })

  it.each([
    ['antigravity-ultra', 'gemini_5h', 0], ['codex-plus', 'primary', 74], ['claude-pro', 'primary', 42],
  ] as const)('keeps %s card and history usage in the same five-hour cycle', async (id, role, finalRemaining) => {
    let now = Date.parse('2026-12-04T12:00:00Z')
    const d = createDemoTransport(() => now)
    const req = (path: string, init?: RequestInit) => d.request(base + path, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const ids = { auth_indexes: [id] }
    const refresh = () => req('/quota/refresh', write('POST', ids))
    const card = async () => (await (await req('/quota/cache', write('POST', ids))).json()).items[0].quota.quota
    const remaining = (row: UsageQuotaRow) => row.usedPercent === undefined ? Math.round(row.remainingFraction! * 100) : 100 - row.usedPercent
    const history = async () => (await (await req(`/quota/history/${id}?window_role=${role}`)).json()).cycles
    await refresh()
    await refresh()
    await refresh()
    const [fiveHour, weekly] = await card()
    const [previous] = await history()
    expect(remaining(fiveHour)).toBe(finalRemaining)
    expect(previous.last_remaining_percent).toBe(finalRemaining)

    now = Date.parse(fiveHour.resetAt)
    const [newFiveHour, sameWeek] = await card()
    expect(remaining(newFiveHour)).toBe(100)
    expect(remaining(sameWeek)).toBe(remaining(weekly))
    expect(await history()).toMatchObject([
      { status: 'current', last_remaining_percent: 100 },
      { id: previous.id, status: 'completed', last_remaining_percent: finalRemaining },
    ])
    await refresh()
    expect(remaining((await card())[0])).toBe(97)
    expect((await history())[0].last_remaining_percent).toBe(97)
    d.close()
  })

  it.each([
    ['day', 1, '2026-12-05', 1], ['day', 3, '2026-12-05', 3],
    ['week', 6, '2026-12-05', 7], ['week', 7, '2026-12-06', 7],
  ] as const)('schedules %s %i at UTC midnight and counts each later due date', async (unit, value, firstDay, intervalDays) => {
    let now = Date.parse('2026-12-04T23:58:00Z')
    const d = createDemoTransport(() => now), req = (path: string, init?: RequestInit) => d.request(base + path, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    const used = async () => (await (await req('/quota/refresh/codex-pro20')).json()).quota.quota[0].usedPercent
    const initial = await used()
    await req('/quota/auto-refresh/settings', write('PUT', { enabled: true, schedule: { unit, value } }))
    expect(await used()).toBe(initial)
    now = Date.parse(firstDay + 'T00:00:00Z') - 1
    expect(await used()).toBe(initial)
    now++
    expect(await used()).toBe(initial + 3)
    now += intervalDays * 86400000 - 1
    expect(await used()).toBe(initial + 3)
    now += intervalDays * 86400000 + 1
    expect(await used()).toBe(initial + 9)
    d.close()
  })

  it('assigns overdue minute refreshes to the cycles in which they fell', async () => {
    let now = Date.parse('2026-12-04T12:00:00Z')
    const d = createDemoTransport(() => now), req = (path: string, init?: RequestInit) => d.request(base + path, init)
    await req('/auth/login', write('POST', { password: DEMO_PASSWORD }))
    await req('/quota/auto-refresh/settings', write('PUT', { enabled: true, schedule: { unit: 'minute', value: 3 } }))
    // 12:03 和 12:06 属于旧窗口，12:09 属于 12:08 重置后的新窗口。
    now += 10 * 60000
    const history = await (await req('/quota/history/antigravity-ultra?window_role=gemini_5h')).json()
    expect(history.cycles.map((cycle: { last_remaining_percent: number }) => cycle.last_remaining_percent)).toEqual([97, 3])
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
