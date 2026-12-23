import type { AvatarCatalog, RankingStatus } from '@/components/usage/ranking/rankingApi'
import { RANKING_SERVICE_URL } from '@/utils/constants'

export type RankingFetch = (input: string, init?: RequestInit) => Promise<Response>

const BOARDS = new Set(['usage', 'cost', 'cache', 'success', 'ttft'])
const PERIODS = new Set(['today', 'yesterday', 'week', 'month'])
// 缓存时长与 Keeper 服务端代理（internal/ranking/public.go）一致，减少公开 Demo 对排行服务的请求。
const LEADERBOARD_TTL_MS = 30_000
const CATALOG_TTL_MS = 3_600_000

const jsonResponse = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } })
const rankingError = (status: number, code: string, retryAfter?: string | null) => Response.json(
  { error: { code } },
  { status, headers: retryAfter ? { 'Retry-After': retryAfter } : undefined },
)

// 榜单、洞察与头像目录直接读取真实排行服务的公开只读接口（允许跨域），错误语义对齐 internal/api/ranking.go。
export function createRankingProxy(fetcher: RankingFetch, clock: () => number) {
  const cache = new Map<string, { at: number; body: string }>()
  const request = async (upstreamPath: string, accept: string, signal: AbortSignal | null | undefined, read: (res: Response) => Promise<Response>) => {
    // 限时覆盖连接和响应体读取；调用方主动取消时保留 AbortError。
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), 20_000)
    const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    try {
      const upstream = await fetcher(RANKING_SERVICE_URL + upstreamPath, { signal: requestSignal, headers: { Accept: accept } })
      if (upstream.status === 200) return await read(upstream)
      const body = await upstream.text()
      let code = ''
      try { code = String((JSON.parse(body) as { error?: { code?: unknown } })?.error?.code ?? '') } catch { /* 网关 HTML 等非 JSON 错误体 */ }
      // 仅透传带业务错误码的上游状态；401 不能被前端误当作 Keeper 会话失效。
      const passthrough = code && upstream.status >= 400 && upstream.status <= 599
      return rankingError(passthrough && upstream.status !== 401 ? upstream.status : 502, passthrough ? code : 'ranking_unavailable', upstream.headers.get('Retry-After'))
    } catch {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      return rankingError(502, 'ranking_unavailable')
    } finally {
      clearTimeout(timer)
    }
  }
  const load = async (key: string, upstreamPath: string, ttl: number, refresh: boolean, signal?: AbortSignal | null) => {
    const hit = cache.get(key)
    if (hit && !refresh && clock() - hit.at < ttl) return jsonResponse(hit.body)
    return request(upstreamPath, 'application/json', signal, async upstream => {
      const body = await upstream.text()
      JSON.parse(body)
      cache.set(key, { at: clock(), body })
      return jsonResponse(body)
    })
  }
  const catalog = (signal?: AbortSignal | null) => load('avatars', '/avatars/catalog.json', CATALOG_TTL_MS, false, signal)
  return {
    leaderboard(board: string, period: string, refresh: boolean, signal?: AbortSignal | null) {
      if (!BOARDS.has(board) || !PERIODS.has(period)) return Promise.resolve(rankingError(400, 'invalid_request'))
      return load(`leaderboard:${board}/${period}`, `/v1/leaderboards/${board}/${period}`, LEADERBOARD_TTL_MS, refresh, signal)
    },
    insights(granularity: string, refresh: boolean, signal?: AbortSignal | null) {
      if (granularity !== 'day' && granularity !== 'week') return Promise.resolve(rankingError(400, 'invalid_request'))
      return load(`insights:${granularity}`, `/v1/insights/models?granularity=${granularity}&top=all`, LEADERBOARD_TTL_MS, refresh, signal)
    },
    catalog,
    async image(encodedPath: string, signal?: AbortSignal | null) {
      let path: string
      try { path = decodeURIComponent(encodedPath) } catch { return rankingError(404, 'avatar_not_found') }
      if (/[\\%?#]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) return rankingError(404, 'avatar_not_found')
      // 目录和图片共用公开读取权限，只向上游请求目录列出的相对路径。
      const response = await catalog(signal)
      if (!response.ok) return response
      const avatars = (await response.json() as AvatarCatalog | null)?.avatars ?? []
      if (!Array.isArray(avatars)) return rankingError(502, 'ranking_unavailable')
      if (!avatars.some(avatar => avatar?.path === path)) return rankingError(404, 'avatar_not_found')
      return request('/avatars/' + path, 'image/*', signal, async upstream => {
        const contentType = upstream.headers.get('Content-Type')
        return new Response(await upstream.arrayBuffer(), { headers: contentType ? { 'Content-Type': contentType } : undefined })
      })
    },
  }
}

// Demo 不接入真实参榜：管理员始终看到未参榜状态，Join 按钮由页面禁用。
export function demoRankingStatus(): RankingStatus {
  return {
    status: 'unregistered',
    client_id: '',
    display_name: '',
    avatar_id: '',
    avatar_url: null,
    pending_authorize_url: '',
    today_synced_at: null,
    yesterday_synced_at: null,
  }
}
