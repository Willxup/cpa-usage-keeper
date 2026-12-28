import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { fetchCatalog } from './rankingApi';

/** 切换维度时保留已完成的数据快照；被替代的请求不能再修改内容、错误或加载状态。 */
export function useRankingResource<T>(load: (signal: AbortSignal, refresh: boolean) => Promise<T>, onAuthRequired?: () => void, enabled = true) {
  const current = useRef<AbortController | null>(null);
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ load: unknown; error: Error }>();
  // 失败保留到同一维度下一次成功；切换维度后不沿用旧错误。
  const error = failure?.load === load ? failure.error : undefined;
  const refresh = useCallback(async (force = false) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    try {
      const next = await load(controller.signal, force);
      if (!controller.signal.aborted) {
        setData(next);
        setFailure(undefined);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setData(undefined);
          if (err.status === 401) onAuthRequired?.();
        }
        setFailure({ load, error: err instanceof Error ? err : new Error('Ranking request failed') });
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [load, onAuthRequired]);
  useEffect(() => {
    if (enabled) void refresh();
    return () => current.current?.abort();
  }, [enabled, refresh]);
  return { data, loading, error, refresh };
}

export function useAvatarCatalog(onAuthRequired?: () => void) {
  const resource = useRankingResource(fetchCatalog, onAuthRequired);
  const paths = useMemo(() => new Map(resource.data?.avatars.map((item) => [String(item.avatar_id), item.path])), [resource.data]);
  const defaultPath = resource.data ? paths.get(String(resource.data.default_avatar_id)) : undefined;
  const pathFor = (id: string) => paths.get(id) ?? defaultPath;
  return { ...resource, defaultPath, pathFor };
}
export type CatalogResource = ReturnType<typeof useAvatarCatalog>;
