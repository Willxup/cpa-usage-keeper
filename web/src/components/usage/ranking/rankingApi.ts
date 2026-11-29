import { ApiError, apiFetch, apiPath } from '@/lib/api';

export const boards = ['overall', 'usage', 'cache', 'success', 'ttft'] as const;
export const periods = ['today', 'yesterday', 'week', 'month'] as const;
export type Board = typeof boards[number];
export type Period = typeof periods[number];
export type Participation = 'unregistered' | 'withdrawn' | 'pending_oauth' | 'active' | 'disabled';
export interface RankingStatus {
  status: Participation;
  client_id: string;
  display_name: string;
  avatar_id: string;
  pending_authorize_url: string;
  today_synced_at: string | null;
  yesterday_synced_at: string | null;
}
export interface Entry {
  rank: number;
  client_id: string;
  display_name: string;
  avatar_id: string;
  metric: string;
  details?: {
    total_tokens: string;
    request_count: string;
    success_rate: string;
    cache_read_rate: string | null;
    ttft_mean_ms: string | null;
    latency_mean_ms: string | null;
  };
}
export interface Leaderboard {
  board: Board;
  period: Period;
  start: string;
  end: string;
  generated_at: string;
  entries: Entry[];
}
export interface AvatarCatalog {
  default_avatar_id: number;
  avatars: { avatar_id: number; path: string }[];
}

async function request(path: string, init?: RequestInit) {
  const res = await apiFetch(apiPath(`/ranking/${path}`), init);
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new ApiError('Ranking request failed', res.status, payload?.error?.code);
  }
  return res;
}
function post(path: string, body?: object, signal?: AbortSignal) {
  return request(path, { method: 'POST', signal, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
}
export async function fetchLeaderboard(board: Board, period: Period, signal: AbortSignal, refresh: boolean): Promise<Leaderboard> {
  const data = await (await request(`leaderboards/${board}/${period}${refresh ? '?refresh=1' : ''}`, { signal })).json();
  // 代理原样透传快照；错误榜单或缺行数组都不能被当成空榜展示。
  if (data?.board !== board || data.period !== period || !Array.isArray(data.entries)) throw new Error('Invalid leaderboard snapshot');
  return data;
}
export async function fetchCatalog(signal: AbortSignal): Promise<AvatarCatalog> {
  const data = await (await request('avatars/catalog', { signal })).json();
  if (!Array.isArray(data?.avatars)) throw new Error('Invalid avatar catalog');
  return data;
}
export const fetchRankingStatus = async (signal: AbortSignal): Promise<RankingStatus> => (await request('status', { signal })).json();
export const startRegistration = async (avatar_id: string | undefined, return_to: string): Promise<{ authorize_url: string }> =>
  (await post('register/start', { avatar_id, return_to })).json();
export const completeRegistration = async (signal: AbortSignal): Promise<{ status: 'active' | 'pending_oauth'; retry_after_seconds?: number }> =>
  (await post('register/complete', undefined, signal)).json();
export const cancelRegistration = () => post('register/cancel');
export const syncRanking = () => post('sync');
export const withdrawRanking = () => post('withdraw', { confirm: true });
