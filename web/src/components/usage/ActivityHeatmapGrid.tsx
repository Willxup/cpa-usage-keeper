import { disambiguateTimeLabels } from '@/utils/usage/timeLabels';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { UsageActivityBlock } from '@/lib/types';
import styles from './OverviewActivity.module.scss';

const TOOLTIP_OFFSET = 8;
const TOOLTIP_SAFE_WIDTH = 220;
const TOOLTIP_SAFE_HEIGHT = 120;
const ACTIVITY_GRID_ROWS = 7;
const ACTIVITY_GRID_COLUMNS = 52;

type TooltipHorizontalPosition = 'center' | 'left' | 'right';
type TooltipVerticalPosition = 'above' | 'below';
type TooltipInteraction = 'mouse' | 'focus' | 'touch';

interface ActiveTooltipState {
  index: number;
  requestIdentity: string;
  anchorEl: HTMLDivElement;
  interaction: TooltipInteraction;
  horizontal: TooltipHorizontalPosition;
  vertical: TooltipVerticalPosition;
  left: number;
  top: number;
  transform: string;
}

export function parseActivityTime(value?: string): number {
  if (!value) return 0;
  const nanosecondBoundary = value.match(/^(.*T\d{2}:\d{2}:\d{2})\.9{4,}(Z|[+-]\d{2}:\d{2})$/);
  if (nanosecondBoundary) {
    const rounded = Date.parse(`${nanosecondBoundary[1]}${nanosecondBoundary[2]}`) + 1000;
    return Number.isFinite(rounded) ? rounded : 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function createActivityDateTimeFormatter(timeZone?: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  };
  try {
    return new Intl.DateTimeFormat('en-US', options);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: undefined });
  }
}

export function formatActivityDateTime(timestamp: number, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.month}/${values.day} ${values.hour}:${values.minute}`;
}

export interface ActivityHeatmapGridProps {
  blocks: UsageActivityBlock[];
  timeZone?: string;
  requestIdentity: string;
  ariaLabel: string;
  isIdle: (block: UsageActivityBlock, index: number) => boolean;
  getColor: (block: UsageActivityBlock, index: number) => string | undefined;
  getSummary: (block: UsageActivityBlock, index: number) => string;
  renderTooltipStats: (block: UsageActivityBlock, index: number) => ReactNode;
}

export function ActivityHeatmapGrid({
  blocks,
  timeZone,
  requestIdentity,
  ariaLabel,
  isIdle,
  getColor,
  getSummary,
  renderTooltipStats,
}: ActivityHeatmapGridProps) {
  const [activeTooltip, setActiveTooltip] = useState<ActiveTooltipState | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dateTimeFormatter = useMemo(() => createActivityDateTimeFormatter(timeZone), [timeZone]);
  const timeLabels = useMemo(() => {
    const values = blocks.flatMap((block) => [block.start_time, block.end_time].map((value) => new Date(parseActivityTime(value)).toISOString()));
    return disambiguateTimeLabels(values, timeZone, (value) => formatActivityDateTime(parseActivityTime(value), dateTimeFormatter));
  }, [blocks, timeZone, dateTimeFormatter]);
  // render 阶段只对 identity 不一致的旧 tooltip 做一次幂等清理，避免 A→B→A 恢复陈旧状态。
  if (activeTooltip && activeTooltip.requestIdentity !== requestIdentity) {
    setActiveTooltip(null);
  }
  const visibleTooltip = activeTooltip?.requestIdentity === requestIdentity ? activeTooltip : null;

  useEffect(() => {
    if (!visibleTooltip) return;
    const handler = (event: PointerEvent) => {
      if (gridRef.current && !gridRef.current.contains(event.target as Node)) {
        setActiveTooltip(null);
      }
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setActiveTooltip(null); };
    document.addEventListener('pointerdown', handler);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', handler); document.removeEventListener('keydown', escape); };
  }, [visibleTooltip]);

  const buildTooltipState = useCallback((
    index: number,
    anchorEl: HTMLDivElement | null,
    identity: string,
    interaction: TooltipInteraction,
  ) => {
    if (!anchorEl || !anchorEl.isConnected) return null;
    const rect = anchorEl.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    let horizontal: TooltipHorizontalPosition = 'center';
    let left = centerX;
    if (centerX <= TOOLTIP_SAFE_WIDTH / 2) {
      horizontal = 'left';
      left = rect.left;
    } else if (centerX >= window.innerWidth - TOOLTIP_SAFE_WIDTH / 2) {
      horizontal = 'right';
      left = rect.right;
    }
    const vertical: TooltipVerticalPosition = rect.top <= TOOLTIP_SAFE_HEIGHT ? 'below' : 'above';
    const top = vertical === 'below' ? rect.bottom + TOOLTIP_OFFSET : rect.top - TOOLTIP_OFFSET;
    const translateX = horizontal === 'center' ? '-50%' : horizontal === 'right' ? '-100%' : '0';
    const translateY = vertical === 'below' ? '0' : '-100%';
    return {
      index,
      requestIdentity: identity,
      anchorEl,
      interaction,
      horizontal,
      vertical,
      left: Math.round(left),
      top: Math.round(top),
      transform: `translate(${translateX}, ${translateY})`,
    } satisfies ActiveTooltipState;
  }, []);

  useEffect(() => {
    if (!visibleTooltip) return;
    const updateTooltipPosition = () => {
      if (!document.body.contains(visibleTooltip.anchorEl)) {
        setActiveTooltip(null);
        return;
      }
      setActiveTooltip(buildTooltipState(
        visibleTooltip.index,
        visibleTooltip.anchorEl,
        visibleTooltip.requestIdentity,
        visibleTooltip.interaction,
      ));
    };
    const handleScroll = (event: Event) => {
      if (!document.body.contains(visibleTooltip.anchorEl)) {
        setActiveTooltip(null);
        return;
      }
      const target = event.target;
      const isRelevantScroll =
        target === window
        || target === document
        || Boolean((target as { window?: unknown } | null)?.window === target)
        || (target instanceof Node && target.contains(visibleTooltip.anchorEl));
      if (!isRelevantScroll) return;

      // 鼠标悬停状态不会因为页面滚动触发 pointerleave，滚动时主动清理避免 tooltip 脱离方块后残留。
      if (visibleTooltip.interaction === 'mouse') {
        setActiveTooltip(null);
        return;
      }
      updateTooltipPosition();
    };
    window.addEventListener('resize', updateTooltipPosition);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('resize', updateTooltipPosition);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [buildTooltipState, visibleTooltip]);

  const openTooltip = useCallback((index: number, anchorEl: HTMLDivElement, interaction: TooltipInteraction) => {
    setActiveTooltip(buildTooltipState(index, anchorEl, requestIdentity, interaction));
  }, [buildTooltipState, requestIdentity]);

  const handleCellKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>, index: number) => {
    const row = index % ACTIVITY_GRID_ROWS;
    let nextIndex = index;
    switch (event.key) {
    case 'ArrowUp':
      if (row > 0) nextIndex = index - 1;
      break;
    case 'ArrowDown':
      if (row < ACTIVITY_GRID_ROWS - 1 && index + 1 < blocks.length) nextIndex = index + 1;
      break;
    case 'ArrowLeft':
      if (index >= ACTIVITY_GRID_ROWS) nextIndex = index - ACTIVITY_GRID_ROWS;
      break;
    case 'ArrowRight':
      if (index + ACTIVITY_GRID_ROWS < blocks.length) nextIndex = index + ACTIVITY_GRID_ROWS;
      break;
    case 'Home':
      nextIndex = 0;
      break;
    case 'End':
      nextIndex = Math.max(0, blocks.length - 1);
      break;
    default:
      return;
    }
    // 方向键只在当前固定网格内移动焦点，避免浏览器同时滚动页面。
    event.preventDefault();
    setFocusedIndex(nextIndex);
    cellRefs.current[nextIndex]?.focus();
  }, [blocks.length]);

  const rovingIndex = Math.min(focusedIndex, Math.max(0, blocks.length - 1));

  const renderTooltip = (block: UsageActivityBlock, tooltipState: ActiveTooltipState) => {
    const timeRange = `${timeLabels[tooltipState.index * 2]} – ${timeLabels[tooltipState.index * 2 + 1]}`;
    const horizontalClass = tooltipState.horizontal === 'left'
      ? styles.activityTooltipLeft
      : tooltipState.horizontal === 'right'
        ? styles.activityTooltipRight
        : '';
    const verticalClass = tooltipState.vertical === 'below' ? styles.activityTooltipBelow : '';
    const tooltip = (
      <div
        role="tooltip"
        className={`${styles.activityTooltip} ${horizontalClass} ${verticalClass}`.trim()}
        style={{
          position: 'fixed',
          left: `${tooltipState.left}px`,
          top: `${tooltipState.top}px`,
          bottom: 'auto',
          right: 'auto',
          transform: tooltipState.transform,
        }}
      >
        <span className={styles.activityTooltipTime}>{timeRange}</span>
        {renderTooltipStats(block, tooltipState.index)}
      </div>
    );
    return typeof document === 'undefined' ? tooltip : createPortal(tooltip, document.body);
  };

  return (
    <div className={styles.activityHeatmapScroller}>
      <div
        ref={gridRef}
        className={styles.activityHeatmapGrid}
        role="grid"
        aria-label={ariaLabel}
        aria-rowcount={ACTIVITY_GRID_ROWS}
        aria-colcount={ACTIVITY_GRID_COLUMNS}
      >
        {blocks.map((block, index) => {
          const idle = isIdle(block, index);
          const active = visibleTooltip?.index === index;
          const timeRange = `${timeLabels[index * 2]} – ${timeLabels[index * 2 + 1]}`;
          return (
            <div
              // 网格固定为 364 个位置槽，窗口变化只更新槽内数据，不替换全部 DOM 节点。
              key={index}
              ref={(element) => {
                cellRefs.current[index] = element;
              }}
              className={`${styles.activityHeatmapCell} ${active ? styles.activityHeatmapCellActive : ''}`.trim()}
              role="gridcell"
              tabIndex={index === rovingIndex ? 0 : -1}
              aria-rowindex={(index % ACTIVITY_GRID_ROWS) + 1}
              aria-colindex={Math.floor(index / ACTIVITY_GRID_ROWS) + 1}
              aria-label={`${timeRange}: ${getSummary(block, index)}`}
              data-activity-index={index}
              data-activity-start={block.start_time}
              data-activity-end={block.end_time}
              onFocus={(event) => {
                setFocusedIndex(index);
                openTooltip(index, event.currentTarget, 'focus');
              }}
              onBlur={() => setActiveTooltip(null)}
              onKeyDown={(event) => handleCellKeyDown(event, index)}
              onPointerEnter={(event) => {
                if (event.pointerType !== 'mouse') return;
                if (document.activeElement === event.currentTarget) {
                  if (visibleTooltip?.index !== index || visibleTooltip.interaction !== 'focus') {
                    openTooltip(index, event.currentTarget, 'focus');
                  }
                  return;
                }
                openTooltip(index, event.currentTarget, 'mouse');
              }}
              onPointerLeave={(event) => {
                if (
                  event.pointerType === 'mouse'
                  && visibleTooltip?.index === index
                  && visibleTooltip.interaction === 'mouse'
                ) {
                  setActiveTooltip(null);
                }
              }}
              onPointerDown={(event) => {
                if (event.pointerType !== 'touch') return;
                event.preventDefault();
                const anchorEl = event.currentTarget;
                setActiveTooltip((previous) => (
                  previous?.index === index && previous.requestIdentity === requestIdentity
                    ? null
                    : buildTooltipState(index, anchorEl, requestIdentity, 'touch')
                ));
              }}
            >
              <div
                className={`${styles.activityHeatmapBlock} ${idle ? styles.activityHeatmapBlockIdle : ''}`.trim()}
                style={idle ? undefined : { backgroundColor: getColor(block, index) }}
              />
              {active && visibleTooltip && renderTooltip(block, visibleTooltip)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
