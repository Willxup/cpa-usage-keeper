import type { UsageEventsResponse } from '@/lib/types';

export const DEFAULT_REQUEST_EVENTS_BOUNDS = {
  range_start: '1900-01-01T00:00:00Z',
  range_end: '2100-01-01T00:00:00Z',
  end_exclusive: false,
} as const;

// HTTP 首屏基线响应夹具：附加实时续传水位与窗口边界，匹配 include_live=1 后端契约。
export function requestEventsBaselinePage(
  page: UsageEventsResponse,
  liveCursor = 'v1-live-cursor',
): UsageEventsResponse {
  return {
    ...page,
    ...DEFAULT_REQUEST_EVENTS_BOUNDS,
    live_cursor: liveCursor,
    snapshot_at: '2026-09-20T00:00:00Z',
  };
}

// 增量 SSE 夹具：先发送 ready 握手帧并保持连接开启，测试结束或切换筛选时由 AbortSignal 关闭。
export function requestEventsLiveReady(
  signal: AbortSignal,
  bounds: { range_start: string; range_end: string; end_exclusive: boolean } = DEFAULT_REQUEST_EVENTS_BOUNDS,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`event: ready\ndata: ${JSON.stringify(bounds)}\n\n`));
      const abort = () => controller.error(new DOMException('Aborted', 'AbortError'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}
