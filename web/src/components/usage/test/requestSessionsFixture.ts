import type { UsageSession, UsageSessionsResponse } from '@/lib/types';

export function sessionFixture(overrides: Partial<UsageSession> = {}): UsageSession {
  return {
    id: 'opaque-session-1', root_session_id: 'root-session-0123456789-abcdefgh',
    first_activity: '2026-11-10T16:05:12+08:00', last_activity: '2026-11-10T16:30:00+08:00',
    api_key: 'Development', client: { id: 'pi', name: 'Pi' }, subagent_count: 2, total_count: 3, success_count: 2, failed_count: 1,
    health_buckets: Array.from({ length: 16 }, (_, i) => (i < 11 ? { success: 1, failure: 0 } : { success: 0, failure: 1 })),
    latency_avg_ms: 100, ttft_avg_ms: 20, cache_read_rate: 25,
    tokens: { input_tokens: 400, output_tokens: 100, reasoning_tokens: 20, cache_read_tokens: 100, cache_creation_tokens: 50, total_tokens: 500 },
    known_cost_usd: 0.125, unpriced_count: 1,
    sources: [
      { id: 'source-1', source: 'Primary credential', source_type: 'claude', total_tokens: 300, record_count: 2 },
      { id: 'source-2', source: 'Retired credential', source_type: 'codex', total_tokens: 200, record_count: 1 },
    ],
    models: [
      { model: 'claude-sonnet', total_tokens: 300, record_count: 2 },
      { model: 'gpt-5', model_alias: 'coding', total_tokens: 200, record_count: 1 },
    ],
    ...overrides,
  };
}

export function sessionsResponseFixture(start = 0, length = 10, total = 23): UsageSessionsResponse {
  return {
    sessions: Array.from({ length }, (_, index) => sessionFixture({ id: `session-${start + index}`, root_session_id: `root-session-${start + index}` })),
    total_count: total, has_more: start + length < total, next_cursor: start + length < total ? `cursor-${start + length}` : undefined,
    data_time: '2026-11-10T16:40:00+08:00',
  };
}
