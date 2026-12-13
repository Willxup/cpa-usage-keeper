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
  epoch: number;
  markCompleted: (scopeKey: string, expectedEpoch?: number) => void;
  reset: () => void;
}

export function useFirstRevealRegistry(): FirstRevealRegistry {
  const [completed, setCompleted] = useState<ReadonlySet<string>>(() => new Set());
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(0);

  const markCompleted = useCallback((scopeKey: string, expectedEpoch?: number) => {
    if (expectedEpoch !== undefined && expectedEpoch !== epochRef.current) {
      return;
    }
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
    epochRef.current += 1;
    setEpoch(epochRef.current);
    setCompleted((previous) => (previous.size === 0 ? previous : new Set()));
  }, []);

  return useMemo(
    () => ({ completed, epoch, markCompleted, reset }),
    [completed, epoch, markCompleted, reset],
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

interface FirstRevealGateSession {
  signature: string;
  epoch: number;
  sealed: boolean;
}

export function useFirstRevealGate({
  registry,
  scopeKey,
  enabled,
  ready,
  lockSignature = '',
  holdMs = 680,
}: UseFirstRevealGateOptions): boolean {
  const { completed, epoch, markCompleted } = registry;
  const isCompleted = completed.has(scopeKey);
  const [session, setSession] = useState<FirstRevealGateSession | null>(null);
  const startedRef = useRef<{ startedAt: number; epoch: number } | null>(null);
  const unmountArchiveTimerRef = useRef<number | null>(null);

  const currentSession = session !== null && session.epoch === epoch ? session : null;
  let nextSession: FirstRevealGateSession | null = currentSession;

  if (isCompleted) {
    nextSession = null;
  } else if (currentSession !== null) {
    if (
      currentSession.sealed
      || !enabled
      || !ready
      || currentSession.signature !== lockSignature
    ) {
      // 首次展示窗口内若视图失活、数据回落加载或查询条件变化，在渲染阶段立即封口，避免首帧闪 0 或重播。
      nextSession = currentSession.sealed
        ? currentSession
        : { ...currentSession, sealed: true };
    }
  } else if (enabled && ready) {
    nextSession = { signature: lockSignature, epoch, sealed: false };
  }

  if (
    nextSession !== session
    && (
      nextSession === null
      || session === null
      || nextSession.epoch !== session.epoch
      || nextSession.signature !== session.signature
      || nextSession.sealed !== session.sealed
    )
  ) {
    setSession(nextSession);
  }

  const sealedEpoch = nextSession?.sealed ? nextSession.epoch : null;
  const active = !isCompleted && nextSession !== null && !nextSession.sealed && enabled && ready;

  useEffect(() => {
    if (unmountArchiveTimerRef.current !== null) {
      window.clearTimeout(unmountArchiveTimerRef.current);
      unmountArchiveTimerRef.current = null;
    }

    if (startedRef.current !== null && startedRef.current.epoch !== epoch) {
      startedRef.current = null;
    }

    if (isCompleted) {
      startedRef.current = null;
      return undefined;
    }

    if (sealedEpoch !== null) {
      startedRef.current = null;
      markCompleted(scopeKey, sealedEpoch);
      return undefined;
    }

    if (!active) {
      return undefined;
    }

    if (startedRef.current === null) {
      startedRef.current = { startedAt: performance.now(), epoch };
    }

    const elapsed = Math.max(0, performance.now() - startedRef.current.startedAt);
    const remaining = Math.max(0, holdMs - elapsed);
    const startedEpoch = startedRef.current.epoch;
    const completeTimer = window.setTimeout(() => {
      if (startedRef.current?.epoch === startedEpoch) {
        startedRef.current = null;
      }
      markCompleted(scopeKey, startedEpoch);
    }, remaining);

    return () => {
      window.clearTimeout(completeTimer);
    };
  }, [active, epoch, holdMs, isCompleted, markCompleted, scopeKey, sealedEpoch]);

  // 组件真实卸载（如 KeyViewer 跨路由切换）且已触发过首次展示时，在下一宏任务按 epoch 归档，兼容 StrictMode 同步重挂载并阻止跨 reset 误写。
  useEffect(() => {
    return () => {
      const started = startedRef.current;
      if (started !== null) {
        const startedEpoch = started.epoch;
        unmountArchiveTimerRef.current = window.setTimeout(() => {
          unmountArchiveTimerRef.current = null;
          markCompleted(scopeKey, startedEpoch);
        }, 0);
      }
    };
  }, [markCompleted, scopeKey]);

  return active;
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
