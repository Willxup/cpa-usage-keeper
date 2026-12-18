import { ApiError, apiFetch, apiPath } from '@/lib/api';

import { parseInsights, type Granularity } from './insights';

export const boards = ['usage', 'cost', 'cache', 'success', 'ttft'] as const;
export const periods = ['today', 'yesterday', 'week', 'month'] as const;
export type Board = typeof boards[number];
export type Period = typeof periods[number];
export type Participation = 'unregistered' | 'withdrawn' | 'pending_oauth' | 'active' | 'disabled';
export interface RankingStatus {
  status: Participation;
  client_id: string;
  display_name: string;
  avatar_id: string;
  avatar_url?: string | null;
  pending_authorize_url: string;
  today_synced_at: string | null;
  yesterday_synced_at: string | null;
}
export interface Entry {
  rank: number;
  client_id: string;
  display_name: string;
  avatar_id: string;
  avatar_url?: string | null;
  reporting_clients?: string[];
  metric: string;
}

const GITHUB_AVATAR_ORIGIN = 'https://avatars.githubusercontent.com';
const MAX_GITHUB_AVATAR_URL_BYTES = 512;
const SAFE_AVATAR_SEGMENT = /^[A-Za-z0-9_.-]+$/;
const SAFE_AVATAR_QUERY = /^[A-Za-z0-9_.~=&%+-]*$/;

// 仅接受 https://avatars.githubusercontent.com/<path>[?<query>]；非法或不可信地址返回 undefined 以回退备用头像库。
export function normalizeGitHubAvatarURL(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_GITHUB_AVATAR_URL_BYTES || /[ \\#]/.test(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (
    parsed.origin !== GITHUB_AVATAR_ORIGIN
    || parsed.protocol !== 'https:'
    || parsed.hostname !== 'avatars.githubusercontent.com'
    || parsed.port !== ''
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.hash !== ''
  ) {
    return undefined;
  }
  const afterScheme = trimmed.slice('https://'.length);
  const authorityEnd = afterScheme.search(/[/?]/);
  if (authorityEnd === -1 || afterScheme.slice(0, authorityEnd).toLowerCase() !== 'avatars.githubusercontent.com') {
    return undefined;
  }
  const pathAndQuery = afterScheme.slice(authorityEnd);
  const queryStart = pathAndQuery.indexOf('?');
  const rawPath = queryStart === -1 ? pathAndQuery : pathAndQuery.slice(0, queryStart);
  const rawQuery = queryStart === -1 ? '' : pathAndQuery.slice(queryStart + 1);
  if (!rawPath.startsWith('/') || rawPath.length <= 1 || rawPath !== parsed.pathname) return undefined;
  const segments = rawPath.slice(1).split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || !SAFE_AVATAR_SEGMENT.test(seg))) return undefined;
  if (!SAFE_AVATAR_QUERY.test(rawQuery)) return undefined;
  const normalized = `${GITHUB_AVATAR_ORIGIN}${rawPath}${rawQuery ? `?${rawQuery}` : ''}`;
  return normalized.length <= MAX_GITHUB_AVATAR_URL_BYTES ? normalized : undefined;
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
function loadInsights(granularity: Granularity) {
  return async (signal: AbortSignal, refresh: boolean) => {
    const response = await request(`insights/models?granularity=${granularity}${refresh ? '&refresh=1' : ''}`, { signal });
    return parseInsights(await response.json(), granularity);
  };
}
export const fetchDailyInsights = loadInsights('day');
export const fetchWeeklyInsights = loadInsights('week');

export async function fetchCatalog(signal: AbortSignal): Promise<AvatarCatalog> {
  const data = await (await request('avatars/catalog', { signal })).json();
  if (!Array.isArray(data?.avatars)) throw new Error('Invalid avatar catalog');
  return data;
}
export const fetchRankingStatus = async (signal: AbortSignal): Promise<RankingStatus> => (await request('status', { signal })).json();
export const startRegistration = async (avatar_id?: string): Promise<{ authorize_url: string }> =>
  (await post('register/start', { avatar_id })).json();
export const completeRegistration = async (signal: AbortSignal): Promise<{ status: 'active' | 'pending_oauth'; retry_after_seconds?: number }> =>
  (await post('register/complete', undefined, signal)).json();
export const cancelRegistration = () => post('register/cancel');
export const syncRanking = () => post('sync');
export const withdrawRanking = () => post('withdraw', { confirm: true });
