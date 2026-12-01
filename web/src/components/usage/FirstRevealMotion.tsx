import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export interface FirstRevealRegistry {
  completed: ReadonlySet<string>;
  markCompleted: (scopeKey: string) => void;
  reset: () => void;
}

export function useFirstRevealRegistry(): FirstRevealRegistry {
  const [completed, setCompleted] = useState<ReadonlySet<string>>(() => new Set());

  const markCompleted = useCallback((scopeKey: string) => {
    setCompleted((previous) => {
      if (previous.has(scopeKey)) {
        return previous;
      }
      const next = new Set(previous);
      next.add(scopeKey);
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setCompleted((previous) => (previous.size === 0 ? previous : new Set()));
  }, []);

  return useMemo(
    () => ({ completed, markCompleted, reset }),
    [completed, markCompleted, reset],
  );
}

export interface UseFirstRevealGateOptions {
  registry: FirstRevealRegistry;
  scopeKey: string;
  enabled: boolean;
  ready: boolean;
  lockSignature?: string;
  holdMs?: number;
}

export function useFirstRevealGate({
  registry,
  scopeKey,
  enabled,
  ready,
  lockSignature = '',
  holdMs = 680,
}: UseFirstRevealGateOptions): boolean {
  const { completed, markCompleted } = registry;
  const isCompleted = completed.has(scopeKey);
  const startedRef = useRef<{ startedAt: number; signature: string } | null>(null);
  const unmountArchiveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (unmountArchiveTimerRef.current !== null) {
      window.clearTimeout(unmountArchiveTimerRef.current);
      unmountArchiveTimerRef.current = null;
    }

    if (isCompleted) {
      startedRef.current = null;
      return undefined;
    }

    if (enabled && ready) {
      if (startedRef.current === null) {
        startedRef.current = { startedAt: performance.now(), signature: lockSignature };
      } else if (startedRef.current.signature !== lockSignature) {
        // 首次展示窗口内用户主动切换筛选、分页或时间范围时立即收口，避免新查询结果重播首屏动画。
        startedRef.current = null;
        const immediateTimer = window.setTimeout(() => {
          markCompleted(scopeKey);
        }, 0);
        return () => window.clearTimeout(immediateTimer);
      }

      const elapsed = Math.max(0, performance.now() - startedRef.current.startedAt);
      const remaining = Math.max(0, holdMs - elapsed);
      const completeTimer = window.setTimeout(() => {
        startedRef.current = null;
        markCompleted(scopeKey);
      }, remaining);

      return () => {
        window.clearTimeout(completeTimer);
      };
    }

    if (!enabled && startedRef.current !== null) {
      startedRef.current = null;
      const archiveTimer = window.setTimeout(() => {
        markCompleted(scopeKey);
      }, 0);
      return () => window.clearTimeout(archiveTimer);
    }

    return undefined;
  }, [enabled, holdMs, isCompleted, lockSignature, markCompleted, ready, scopeKey]);

  // 组件真实卸载（如 KeyViewer 跨路由切换）且已触发过首次展示时，在下一宏任务归档，兼容 StrictMode 同步重挂载。
  useEffect(() => {
    return () => {
      if (startedRef.current !== null) {
        unmountArchiveTimerRef.current = window.setTimeout(() => {
          unmountArchiveTimerRef.current = null;
          markCompleted(scopeKey);
        }, 0);
      }
    };
  }, [markCompleted, scopeKey]);

  return enabled && ready && !isCompleted;
}

export function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface CountUpTextProps {
  value: number;
  format: (value: number) => string;
  active?: boolean;
  integer?: boolean;
  durationMs?: number;
}

const DEFAULT_COUNT_UP_DURATION_MS = 520;

const easeOutQuart = (progress: number): number => 1 - Math.pow(1 - progress, 4);

export function CountUpText({
  value,
  format,
  active = false,
  integer = false,
  durationMs = DEFAULT_COUNT_UP_DURATION_MS,
}: CountUpTextProps) {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const formatRef = useRef(format);
  const animationStateRef = useRef<{
    startTime: number;
    targetValue: number;
    settled: boolean;
  } | null>(null);

  const shouldAnimate = (
    active
    && typeof window !== 'undefined'
    && !isReducedMotionPreferred()
    && Number.isFinite(value)
    && value > 0
    && durationMs > 0
  );

  useLayoutEffect(() => {
    formatRef.current = format;
    const node = spanRef.current;
    if (!shouldAnimate || !node) {
      animationStateRef.current = null;
      return;
    }

    const current = animationStateRef.current;
    if (current === null) {
      // 首帧绘制前写入零值起点，避免目标值先闪一帧再回跳到 0。
      node.textContent = format(0);
      return;
    }

    if (current.settled || current.targetValue !== value) {
      current.settled = true;
      current.targetValue = value;
      node.textContent = format(value);
    }
  }, [format, shouldAnimate, value]);

  useEffect(() => {
    const node = spanRef.current;
    if (!shouldAnimate || !node) {
      return undefined;
    }

    if (animationStateRef.current === null) {
      animationStateRef.current = {
        startTime: performance.now(),
        targetValue: value,
        settled: false,
      };
    } else if (animationStateRef.current.settled || animationStateRef.current.targetValue !== value) {
      animationStateRef.current.settled = true;
      animationStateRef.current.targetValue = value;
      node.textContent = formatRef.current(value);
      return undefined;
    }

    let frameId = 0;
    const step = (now: number) => {
      const state = animationStateRef.current;
      const targetNode = spanRef.current;
      if (!state || !targetNode || state.settled) {
        return;
      }

      const progress = Math.min(1, Math.max(0, (now - state.startTime) / durationMs));
      if (progress >= 1) {
        state.settled = true;
        targetNode.textContent = formatRef.current(state.targetValue);
        return;
      }

      const rawCurrent = state.targetValue * easeOutQuart(progress);
      const interpolated = integer ? Math.round(rawCurrent) : rawCurrent;
      targetNode.textContent = formatRef.current(interpolated);
      frameId = window.requestAnimationFrame(step);
    };

    frameId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [durationMs, integer, shouldAnimate, value]);

  if (!shouldAnimate) {
    return <>{format(value)}</>;
  }

  return <span ref={spanRef} data-count-up="active" />;
}

export interface CredentialFirstRevealState {
  healthFirstReveal: boolean;
  quotaFirstReveal: boolean;
}

const DEFAULT_CREDENTIAL_FIRST_REVEAL_STATE: CredentialFirstRevealState = {
  healthFirstReveal: false,
  quotaFirstReveal: false,
};

export const CredentialFirstRevealContext = createContext<CredentialFirstRevealState>(
  DEFAULT_CREDENTIAL_FIRST_REVEAL_STATE,
);

export function useCredentialFirstReveal(): CredentialFirstRevealState {
  return useContext(CredentialFirstRevealContext);
}
