import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { completeRegistration } from './rankingApi';

export function useRegistrationPolling(pending: boolean, refresh: (force?: boolean) => Promise<void>, onError: (err: unknown) => void) {
  const [callback, setCallback] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('ranking_oauth') === '1');
  useEffect(() => {
    if (!callback) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('ranking_oauth');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, [callback]);
  const enabled = callback || pending;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let busy = false, finished = false;
    let timer: ReturnType<typeof setTimeout>;
    // 回跳页和原页都可确认；每页只保留一个在途请求，重新聚焦时跳过剩余等待时间。
    const check = async () => {
      if (busy || finished || controller.signal.aborted) return;
      clearTimeout(timer);
      busy = true;
      let delay = 3;
      try {
        const result = await completeRegistration(controller.signal);
        if (controller.signal.aborted) return;
        finished = result.status === 'active';
        if (finished) await refresh(true);
        else delay = result.retry_after_seconds || 3;
      } catch (err) {
        if (controller.signal.aborted) return;
        onError(err);
        if (err instanceof ApiError && ([401, 403, 409, 410].includes(err.status) || (err.status === 503 && err.code === 'registration_closed'))) {
          finished = true;
          await refresh(false);
        }
      } finally {
        busy = false;
        if (!controller.signal.aborted) {
          if (finished) setCallback(false);
          else timer = setTimeout(() => void check(), Math.max(1, delay) * 1000);
        }
      }
    };
    const visible = () => { if (document.visibilityState === 'visible') void check(); };
    void check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', visible);
    return () => {
      controller.abort(); clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [enabled, refresh, onError]);
}
