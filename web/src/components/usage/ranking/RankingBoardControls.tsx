import { useLayoutEffect, useRef, type JSX, type ReactNode } from 'react';
import { PillSwitcher } from '@/components/ui/PillSwitcher';
import type { Board, Period } from './rankingApi';
import styles from './RankingControls.module.scss';

export interface RankingHeaderControlsProps {
  period: Period;
  periodOptions: ReadonlyArray<{ value: Period; label: string }>;
  onPeriodChange: (period: Period) => void;
  periodAriaLabel: string;
  action?: ReactNode;
}

export interface RankingBoardLensBarProps {
  board: Board;
  boardOptions: ReadonlyArray<{ value: Board; label: string }>;
  onBoardChange: (board: Board) => void;
  boardAriaLabel: string;
}

const boardAccentClasses: Record<Board, string> = {
  overall: styles.lensOverall,
  usage: styles.lensUsage,
  cost: styles.lensCost,
  cache: styles.lensCache,
  success: styles.lensSuccess,
  ttft: styles.lensTtft,
};

function BoardLensIcon({ board }: { board: Board }): JSX.Element {
  switch (board) {
    case 'overall':
      return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.6 12.6h10.8" />
          <path d="M3.2 10.1 2.2 4.8l3.5 2.4L8 3.2l2.3 4 3.5-2.4-1 5.3H3.2Z" />
        </svg>
      );
    case 'usage':
      return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2.2 13.8 5.2 8 8.2 2.2 5.2 8 2.2Z" />
          <path d="M2.2 8.2 8 11.2 13.8 8.2" />
          <path d="M2.2 11.2 8 14.2 13.8 11.2" />
        </svg>
      );
    case 'cost':
      return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="6" />
          <path d="M8 4.4v7.2" />
          <path d="M9.7 6.65c0-.75-.76-1.25-1.7-1.25s-1.7.5-1.7 1.25.58 1.06 1.7 1.35 1.7.6 1.7 1.35-.76 1.25-1.7 1.25-1.7-.5-1.7-1.25" />
        </svg>
      );
    case 'cache':
      return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13.2 5.8A5.5 5.5 0 0 0 3.6 4.4L2.5 5.5" />
          <path d="M2.5 2.8v2.7h2.7" />
          <path d="M2.8 10.2a5.5 5.5 0 0 0 9.6 1.4l1.1-1.1" />
          <path d="M13.5 13.2v-2.7h-2.7" />
        </svg>
      );
    case 'success':
      return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 1.8 13 3.8v3.9c0 3.2-2.1 5.6-5 6.6-2.9-1-5-3.4-5-6.6V3.8L8 1.8Z" />
          <path d="m5.8 8.1 1.5 1.5 3-3.1" />
        </svg>
      );
    case 'ttft':
      return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8.8 1.8 3.6 8.8h4l-.6 5.4 5.4-7h-4l.4-5.4Z" />
        </svg>
      );
  }
}

/**
 * 同步测量激活按钮的像素位置与宽度驱动滑块胶囊；在 offsetWidth === 0 的测试 DOM 中自动降级为纯 CSS 激活样式。
 */
function useSlidingGlider<T extends string>(
  activeValue: T,
  optionsSignature: string,
  scrollActiveIntoView = false,
) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const gliderRef = useRef<HTMLSpanElement | null>(null);
  const hasMeasuredRef = useRef(false);

  useLayoutEffect(() => {
    const track = trackRef.current;
    const glider = gliderRef.current;
    if (!track || !glider) return;

    let rafId = 0;

    const syncGlider = (allowScroll: boolean) => {
      const activeBtn = track.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      const width = activeBtn?.offsetWidth ?? 0;
      const x = activeBtn?.offsetLeft ?? 0;

      if (!activeBtn || width <= 0) {
        delete track.dataset.gliderReady;
        glider.style.opacity = '0';
        glider.style.width = '0px';
        return;
      }

      const firstPaint = !hasMeasuredRef.current;
      track.dataset.gliderReady = 'true';
      glider.style.width = `${width}px`;
      glider.style.transform = `translate3d(${x}px, 0, 0)`;
      glider.style.opacity = '1';

      if (firstPaint) {
        hasMeasuredRef.current = true;
        // 首帧直接定格在初始选中项，下一帧再开启弹簧过渡避免初始飞入闪烁。
        rafId = window.requestAnimationFrame(() => {
          glider.dataset.animated = 'true';
        });
      } else {
        glider.dataset.animated = 'true';
      }

      // 窄屏横向溢出时仅滚动轨道自身的 scrollLeft，避免 scrollIntoView 牵动页面纵向跳动。
      if (allowScroll && scrollActiveIntoView && track.scrollWidth > track.clientWidth + 1) {
        const targetLeft = x - (track.clientWidth - width) / 2;
        const clampedLeft = Math.max(0, Math.min(targetLeft, track.scrollWidth - track.clientWidth));
        const prefersReduced = typeof window !== 'undefined'
          && typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (typeof track.scrollTo === 'function') {
          track.scrollTo({
            left: clampedLeft,
            behavior: !firstPaint && !prefersReduced ? 'smooth' : 'auto',
          });
        } else {
          track.scrollLeft = clampedLeft;
        }
      }
    };

    syncGlider(true);

    const handleResize = () => syncGlider(false);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(handleResize);
      observer.observe(track);
      track.querySelectorAll('button').forEach((btn) => observer?.observe(btn));
    } else {
      window.addEventListener('resize', handleResize);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', handleResize);
    };
  }, [activeValue, optionsSignature, scrollActiveIntoView]);

  return { trackRef, gliderRef };
}

export function RankingHeaderControls({
  period,
  periodOptions,
  onPeriodChange,
  periodAriaLabel,
  action,
}: RankingHeaderControlsProps): JSX.Element {
  return (
    <div className={styles.headerControls}>
      <PillSwitcher
        variant="toolbar"
        ariaLabel={periodAriaLabel}
        options={periodOptions}
        value={period}
        onChange={onPeriodChange}
        className={styles.periodSwitcher}
        optionClassName={styles.periodOption}
      />
      {action && <div className={styles.participationSlot}>{action}</div>}
    </div>
  );
}

export function RankingBoardLensBar({
  board,
  boardOptions,
  onBoardChange,
  boardAriaLabel,
}: RankingBoardLensBarProps): JSX.Element {
  const signature = boardOptions.map((opt) => `${opt.value}:${opt.label}`).join('|');
  const { trackRef, gliderRef } = useSlidingGlider(board, signature, true);

  return (
    <div className={styles.lensBarShell}>
      <div
        ref={trackRef}
        className={styles.lensTrack}
        role="group"
        aria-label={boardAriaLabel}
      >
        <span ref={gliderRef} className={styles.lensGlider} aria-hidden="true" />
        {boardOptions.map((opt) => {
          const isActive = board === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              className={`${styles.lensButton} ${boardAccentClasses[opt.value]}`}
              aria-pressed={isActive}
              onClick={() => onBoardChange(opt.value)}
            >
              <span className={styles.lensIcon} aria-hidden="true">
                <BoardLensIcon board={opt.value} />
              </span>
              <span className={styles.lensLabel}>{opt.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
