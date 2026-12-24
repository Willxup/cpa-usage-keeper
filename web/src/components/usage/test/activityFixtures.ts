import type { UsageActivityWindow } from '@/lib/types';
import type { ReceivedActivity } from '../hooks/useUsageActivityData';

const samples: Record<number, [number, number, number, number]> = {
  // 在 4 合 1 和 7 合 1 的分界两侧放置不同样本，避免两种分组算错却得到相同的读数。
  0: [9, 1, 1234, 111],
  3: [1, 3, 222, 22],
  4: [2, 0, 10, 3],
  6: [8, 2, 334, 44],
  7: [90, 10, 500, 50],
};

export function buildUsageActivityFixture(
  window: UsageActivityWindow = 'day', start = '2026-07-01T00:00:00Z', timezone = 'UTC',
): ReceivedActivity {
  const duration = { day: 1, week: 7, month: 30, year: 364 }[window] * 86_400;
  const boundary = (index: number) => new Date(Date.parse(start) + Math.floor(index * duration / 364) * 1000).toISOString();
  const blocks = Array.from({ length: 364 }, (_, index) => {
    const [success, failure, tokens, read] = samples[index] ?? [0, 0, 0, 0];
    return {
      start_time: boundary(index), end_time: boundary(index + 1), success, failure,
      rate: success + failure ? success / (success + failure) : -1,
      input_tokens: tokens, output_tokens: 0, reasoning_tokens: 0,
      cache_read_tokens: read, cache_creation_tokens: 0, total_tokens: tokens,
    };
  });
  return {
    window, timezone, grain: ({ day: 'short', week: 'medium', month: 'long', year: 'daily' } as const)[window],
    total_success: 110, total_failure: 16, success_rate: 110 / 126 * 100,
    input_tokens: 2300, output_tokens: 0, reasoning_tokens: 0,
    cache_read_tokens: 230, cache_creation_tokens: 0, total_tokens: 2300,
    rows: 7, columns: 52, bucket_seconds: Math.ceil(duration / 364),
    window_start: boundary(0), window_end: boundary(364), receivedAt: Date.parse(boundary(364)), blocks,
  };
}
