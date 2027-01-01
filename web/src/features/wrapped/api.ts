import { ApiError, apiFetch, apiPath } from '@/lib/api';

/** 全年汇总，字段含义见 internal/wrapped/summary.go。 */
export interface ReviewSummary {
  year: number;
  first_used: string;
  from: string;
  to: string;
  days: number;
  active_days: number;
  streak_days: number;
  totals: {
    requests: number;
    total_tokens: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cost_usd: number | null;
    unpriced_requests: number;
  };
  models: Array<{ id: string; total_tokens: number; cost_usd: number; first_day: string }>;
  months: Array<{ month: string; cost_usd: number }>;
  /** 为 null 时，activity 只精确到日，钟点由亮点接口补充。 */
  hourly_requests: number[] | null;
  weekend_requests: number;
  top_effort_tokens: number;
  cache_saving_usd: number;
  quota: { empty_cycles: number; fastest_empty_minutes: number | null } | null;
  /** 距 from 的小时数、模型下标、Token。 */
  activity: Array<[hour: number, model: number, tokens: number]>;
}

/** 来自原始请求的亮点，字段含义见 internal/wrapped/highlights.go。 */
export interface ReviewHighlights {
  since: string;
  /** 非整小时时区。按原始模型名和年内小时（元旦零点为 0）记录 Token。 */
  local_hours?: { requests: number[]; tokens: Record<string, Record<number, number>> };
  concurrency: { peak: number; peak_at: string } | null;
  longest: { seconds: number; at: string; model: string; output_tokens: number } | null;
  session: { requests: number; daily_requests: number[] } | null;
  clients: { since: string; items: Array<{ id: string; requests: number }> } | null;
}

async function load<T>(path: string, year: number, signal: AbortSignal): Promise<T> {
  const response = await apiFetch(apiPath(`${path}?year=${year}`), { signal });
  if (!response.ok) throw new ApiError(`Failed to load the yearly review: ${response.status}`, response.status);
  return await response.json() as T;
}

export const fetchReviewSummary = (year: number, signal: AbortSignal) => load<ReviewSummary>('/usage/wrapped', year, signal);
export const fetchReviewHighlights = (year: number, signal: AbortSignal) => load<ReviewHighlights>('/usage/wrapped/highlights', year, signal);
