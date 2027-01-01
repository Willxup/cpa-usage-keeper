import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { isCPAMCEmbed } from '@/embed/cpamcEmbed';
import { useNotificationStore, type Toast, type ToastKind } from '@/stores/useNotificationStore';
import { IconCheck, IconCircleAlert, IconInfo, IconTriangleAlert, IconX } from './icons';
import styles from './ToastViewport.module.scss';

const TOAST_DURATION_MS: Record<ToastKind, number> = { success: 4000, info: 4000, warning: 6000, error: 8000 };
// 暂停结束后至少再停留一秒，避免指针刚移开提示就消失。
const MIN_RESUME_MS = 1000;

const TOAST_ICONS = { success: IconCheck, info: IconInfo, warning: IconTriangleAlert, error: IconCircleAlert };

interface ToastCardProps {
  toast: Toast;
  paused: boolean;
  onDismiss: (id: number) => void;
  onHoverChange: (id: number | null) => void;
  onFocusChange: (id: number | null) => void;
}

function ToastCard({ toast, paused, onDismiss, onHoverChange, onFocusChange }: ToastCardProps) {
  const { t } = useTranslation();
  const messageId = useId();
  const remainingRef = useRef(TOAST_DURATION_MS[toast.kind]);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const Icon = TOAST_ICONS[toast.kind];

  useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => onDismiss(toast.id), remainingRef.current);
    return () => {
      clearTimeout(timer);
      remainingRef.current = Math.max(MIN_RESUME_MS, remainingRef.current - (Date.now() - startedAt));
    };
  }, [onDismiss, paused, toast.id]);

  // 键盘关闭会卸载当前焦点元素，先把焦点还给进入提示之前的位置；鼠标操作不搬动焦点。
  const close = (fromKeyboard: boolean) => {
    onDismiss(toast.id);
    if (fromKeyboard && returnFocusRef.current?.isConnected) returnFocusRef.current.focus({ preventScroll: true });
  };

  const handleFocus = (event: FocusEvent<HTMLLIElement>) => {
    onFocusChange(toast.id);
    const previous = event.relatedTarget;
    if (previous instanceof HTMLElement && !previous.closest('[data-toast-viewport]')) returnFocusRef.current = previous;
  };

  const handleBlur = (event: FocusEvent<HTMLLIElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.key !== 'Escape') return;
    // 焦点在提示内时 Escape 只关提示，不能继续冒泡关掉后面的弹窗。
    event.preventDefault();
    event.stopPropagation();
    close(true);
  };

  return (
    <li
      className={styles.toast}
      data-kind={toast.kind}
      onMouseEnter={() => onHoverChange(toast.id)}
      onMouseLeave={() => onHoverChange(null)}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      <Icon size={16} className={styles.icon} />
      <span id={messageId} className={styles.message}>{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          className={styles.action}
          data-toast-action
          aria-describedby={messageId}
          onClick={(event: MouseEvent) => {
            toast.action?.onClick();
            close(event.detail === 0);
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" className={styles.close} aria-label={t('common.close')} onClick={(event) => close(event.detail === 0)}>
        <IconX size={14} />
      </button>
    </li>
  );
}

// 全局唯一的操作结果提示区；与应用根并列挂载，登录页、Key Viewer 和嵌入页共用。
export function ToastViewport() {
  const toasts = useNotificationStore((state) => state.toasts);
  const dismiss = useNotificationStore((state) => state.dismiss);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [pageHidden, setPageHidden] = useState(() => document.visibilityState === 'hidden');

  useEffect(() => {
    const syncVisibility = () => setPageHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);

  // 被关闭的提示不会再触发离开事件，按仍在列表中的 id 判断，避免其余提示一直暂停。
  const paused = pageHidden || toasts.some(({ id }) => id === hoveredId || id === focusedId);

  return (
    <div className={styles.viewport} data-toast-viewport data-embed={isCPAMCEmbed() ? 'cpamc' : undefined}>
      {/* 播报区常驻且只播报新增内容；可见卡片不再重复声明角色。 */}
      <div className={styles.srOnly} role="status" aria-atomic="false">
        {toasts.filter(({ kind }) => kind !== 'error').map(({ id, message }) => <p key={id}>{message}</p>)}
      </div>
      <div className={styles.srOnly} role="alert" aria-atomic="false">
        {toasts.filter(({ kind }) => kind === 'error').map(({ id, message }) => <p key={id}>{message}</p>)}
      </div>
      <ol className={styles.list}>
        {toasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            paused={paused}
            onDismiss={dismiss}
            onHoverChange={setHoveredId}
            onFocusChange={setFocusedId}
          />
        ))}
      </ol>
    </div>
  );
}
