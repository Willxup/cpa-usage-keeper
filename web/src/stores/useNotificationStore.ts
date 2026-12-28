import { create } from 'zustand';

export type ToastKind = 'success' | 'info' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  // 同一个 key 只保留最新一条；默认按类型和文案识别重复。
  key?: string;
  action?: ToastAction;
}

export interface Toast extends ToastOptions {
  id: number;
  key: string;
  kind: ToastKind;
  message: string;
}

export const MAX_TOASTS = 3;

interface NotificationState {
  // 最新的在最前面。
  toasts: Toast[];
  show: (kind: ToastKind, message: string, options?: ToastOptions) => number | undefined;
  dismiss: (id: number) => void;
  clear: () => void;
}

let nextToastId = 1;

export const useNotificationStore = create<NotificationState>((set) => ({
  toasts: [],
  show: (kind, message, options) => {
    if (!message) return;
    const key = options?.key ?? `${kind}:${message}`;
    // 重复提示换用新 id 重新挂载，计时和读屏播报都从头开始。
    const toast: Toast = { ...options, id: nextToastId++, key, kind, message };
    set(({ toasts }) => ({ toasts: [toast, ...toasts.filter((item) => item.key !== key)].slice(0, MAX_TOASTS) }));
    return toast.id;
  },
  dismiss: (id) => set(({ toasts }) => ({ toasts: toasts.filter((item) => item.id !== id) })),
  clear: () => set({ toasts: [] }),
}));

const showAs = (kind: ToastKind) => (message: string, options?: ToastOptions) => {
  useNotificationStore.getState().show(kind, message, options);
};

// 操作结果的唯一入口；组件、Hook 和普通函数都可以直接调用，不需要逐层传回调。
export const notify = {
  success: showAs('success'),
  info: showAs('info'),
  warning: showAs('warning'),
  error: showAs('error'),
  show: (kind: ToastKind, message: string, options?: ToastOptions) => {
    useNotificationStore.getState().show(kind, message, options);
  },
  // 重新执行同一操作时，先撤下上次的结果。成功后没有提示的操作也不会留下旧错误。
  dismiss: (key: string) => {
    useNotificationStore.setState(({ toasts }) => ({ toasts: toasts.filter((item) => item.key !== key) }));
  },
};
