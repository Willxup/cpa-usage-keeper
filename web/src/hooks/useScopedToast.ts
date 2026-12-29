import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { type ToastKind, useNotificationStore } from '@/stores/useNotificationStore';

interface ScopedToastOptions {
  kind?: ToastKind;
  retry?: () => void | Promise<unknown>;
  source?: unknown;
}

// 弹窗和抽屉的读取反馈只在当前内容有效时保留。换页、关闭或读取成功时一并撤掉旧的重试入口。
export function useScopedToast(message: string | false | null | undefined, { kind = 'error', retry, source }: ScopedToastOptions = {}) {
  const { t } = useTranslation();
  const retryRef = useRef(retry);
  const [attempt, finishRetry] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => { retryRef.current = retry; }, [retry]);
  const retryLabel = retry ? t('common.retry') : '';

  useEffect(() => {
    if (!message) return;
    const { show, dismiss } = useNotificationStore.getState();
    let active = true;
    const onClick = () => {
      // 轮询期间同一错误只出现一次。用户主动重读后仍是同一错误时，再给一次反馈。
      const pending = retryRef.current?.();
      if (pending) void pending.then(() => { if (active) finishRetry(); });
    };
    const id = show(kind, message, {
      action: retryLabel ? { label: retryLabel, onClick } : undefined,
    });
    return () => {
      active = false;
      if (id !== undefined) dismiss(id);
    };
  }, [kind, message, retryLabel, source, attempt]);
}
