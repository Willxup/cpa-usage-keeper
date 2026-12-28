import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchCpaApiKeyOptions, type CpaApiKeyOptionsRequest } from '@/lib/api';
import type { CpaApiKeyOption } from '@/lib/types';

interface OptionsState {
  options: CpaApiKeyOption[];
  hasResult: boolean;
  loading: boolean;
  failure?: { request: CpaApiKeyOptionsRequest; source: 'menu' | 'page' };
}

// 候选与身份名册独立；过期只标记，不清空上次成功结果。
export function useScopedAPIKeyOptions(
  request: CpaApiKeyOptionsRequest | null,
  onOptions: (options: CpaApiKeyOption[]) => void,
  onAuthRequired?: () => void,
  onRangeBoundsConflict?: (error: unknown) => boolean,
) {
  const controllerRef = useRef<AbortController | null>(null);
  const revisionRef = useRef(0);
  const loadedRevisionRef = useRef(-1);
  const [state, setState] = useState<OptionsState>({ options: [], hasResult: false, loading: false });
  const invalidate = useCallback(() => { revisionRef.current += 1; }, []);
  // 手动刷新强制请求；打开菜单则由 ensureFresh 判断是否需要更新。
  const refresh = useCallback(async (source: 'menu' | 'page' = 'page') => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (!request) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const revision = revisionRef.current;
    loadedRevisionRef.current = -1;
    setState((current) => ({ ...current, loading: !current.hasResult, failure: undefined }));
    try {
      const response = await fetchCpaApiKeyOptions(controller.signal, request);
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      const options = response.options ?? [];
      onOptions(options);
      loadedRevisionRef.current = revision;
      setState({ options, hasResult: true, loading: false });
    } catch (error) {
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      const unauthorized = error instanceof ApiError && error.status === 401;
      const handled = unauthorized || onRangeBoundsConflict?.(error);
      if (unauthorized) onAuthRequired?.();
      setState((current) => ({ ...current, loading: false, failure: handled ? undefined : { request, source } }));
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [request, onOptions, onAuthRequired, onRangeBoundsConflict]);
  useEffect(() => {
    invalidate();
    return () => { controllerRef.current?.abort(); controllerRef.current = null; };
  }, [invalidate, refresh]);
  const ensureFresh = useCallback(async () => {
    if (controllerRef.current || loadedRevisionRef.current === revisionRef.current) return;
    await refresh('menu');
  }, [refresh]);
  // 复用已有选项，但旧页面、旧时间范围的失败不能跟随导航。
  const failure = state.failure?.request === request ? state.failure : undefined;
  const status = failure ? 'error' : request && state.loading ? 'loading' : 'ready';
  return { options: state.options, status, failure, refresh, ensureFresh, invalidate };
}
