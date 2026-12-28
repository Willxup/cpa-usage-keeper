import { useEffect } from 'react';
import { ApiError } from '@/lib/api';
import { completeRegistration } from './rankingApi';

export function useRegistrationPolling(pending: boolean, refresh: (force?: boolean) => Promise<void>, onError: (err: unknown, finished: boolean) => void) {
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let busy = false, finished = false;
    let timer: ReturnType<typeof setTimeout>;
    // 挂起授权期间保持单个在途确认请求，切回页面时跳过剩余等待时间立即检查。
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
        finished = err instanceof ApiError && ([401, 403, 409, 410].includes(err.status) || (err.status === 503 && err.code === 'registration_closed'));
        onError(err, finished);
        if (finished) await refresh(false);
      } finally {
        busy = false;
        if (!controller.signal.aborted && !finished) {
          timer = setTimeout(() => void check(), Math.max(1, delay) * 1000);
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
  }, [pending, refresh, onError]);
}
