import type { RankingFetch } from '../ranking'

// 测试替身：模拟排行服务公开只读接口，避免单测访问真实网络。
export function fakeRankingService() {
  const calls: string[] = []
  const fetch: RankingFetch = async (input) => {
    calls.push(input)
    const url = new URL(input)
    const leaderboard = /^\/v1\/leaderboards\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (leaderboard) {
      return Response.json({
        board: leaderboard[1], period: leaderboard[2], start: '2026-11-23', end: '2026-11-30', generated_at: '2026-12-04T00:00:00Z',
        entries: [{ rank: 1, client_id: '42', display_name: 'Alice', avatar_id: '1', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4', reporting_clients: ['keeper'], metric: '1000' }],
      })
    }
    if (url.pathname === '/avatars/catalog.json') return Response.json({ default_avatar_id: 1, avatars: [{ avatar_id: 1, path: 'images/001.webp' }] })
    if (url.pathname === '/avatars/images/001.webp') return new Response(Uint8Array.of(0, 128, 255), { headers: { 'Content-Type': 'image/webp' } })
    return Response.json({ error: { code: 'not_found' } }, { status: 404 })
  }
  return { fetch, calls }
}
