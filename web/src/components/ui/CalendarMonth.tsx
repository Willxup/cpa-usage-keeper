import { useMemo } from 'react';
import { IconChevronLeft } from './icons';
import styles from './CalendarMonth.module.scss';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 日期统一用 `YYYY-MM-DD`、月份用 `YYYY-MM`，按 UTC 日历计算，不受浏览器时区影响。 */
export type CalendarMonthSelection =
  | { mode: 'single'; value: string | null }
  | { mode: 'range'; start: string; end: string };

export interface CalendarMonthDayStateLabels {
  startEnd: string;
  start: string;
  end: string;
  inRange: string;
}

export interface CalendarMonthProps {
  month: string;
  onMonthChange: (month: string) => void;
  canGoPrevious: boolean;
  canGoNext: boolean;
  selection: CalendarMonthSelection;
  isDayAvailable: (day: string) => boolean;
  onSelectDay: (day: string) => void;
  locale?: string;
  /** compact 保持顶部时间范围浮层的紧凑尺寸；regular 用于表单。 */
  size?: 'compact' | 'regular';
  labels: {
    previousMonth: string;
    nextMonth: string;
    /** 区间模式下给读屏补充端点和区间状态。 */
    dayStates?: CalendarMonthDayStateLabels;
  };
}

interface CalendarCell {
  value: string;
  outsideMonth: boolean;
}

const parseDayKey = (value: string): Date => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};

export const calendarMonthKey = (value: string): string => value.slice(0, 7);

export const shiftCalendarMonth = (month: string, amount: number): string => {
  const date = parseDayKey(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 7);
};

export const buildCalendarWeekdayLabels = (locale?: string): string[] => {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const sunday = Date.UTC(2024, 0, 7);
  return Array.from({ length: 7 }, (_, index) => formatter.format(new Date(sunday + index * DAY_MS)));
};

const buildCalendarCells = (visibleMonth: string): CalendarCell[] => {
  const [year, month] = visibleMonth.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const gridStart = new Date(firstDay);
  gridStart.setUTCDate(firstDay.getUTCDate() - firstDay.getUTCDay());

  // 固定生成完整六周，让跨月范围在同一网格中连续显示。
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setUTCDate(gridStart.getUTCDate() + index);
    const value = date.toISOString().slice(0, 10);
    return { value, outsideMonth: calendarMonthKey(value) !== visibleMonth };
  });
};

const formatCalendarDay = (value: string, locale?: string): string => new Intl.DateTimeFormat(locale, {
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
}).format(parseDayKey(value));

export function CalendarMonth({
  month,
  onMonthChange,
  canGoPrevious,
  canGoNext,
  selection,
  isDayAvailable,
  onSelectDay,
  locale,
  size = 'compact',
  labels,
}: CalendarMonthProps) {
  const cells = useMemo(() => buildCalendarCells(month), [month]);
  const weekdayLabels = useMemo(() => buildCalendarWeekdayLabels(locale), [locale]);
  const rangeStart = selection.mode === 'range' ? selection.start : selection.value;
  const rangeEnd = selection.mode === 'range' ? selection.end : selection.value;
  const isInRange = (day: string | undefined) => (
    selection.mode === 'range'
    && day !== undefined
    && isDayAvailable(day)
    && day >= selection.start
    && day <= selection.end
  );

  return (
    <div className={size === 'regular' ? `${styles.calendar} ${styles.calendarRegular}` : styles.calendar} data-calendar-month={month}>
      <div className={styles.calendarHeader}>
        <button
          type="button"
          disabled={!canGoPrevious}
          onClick={() => onMonthChange(shiftCalendarMonth(month, -1))}
          aria-label={labels.previousMonth}
        ><IconChevronLeft size={14} /></button>
        <strong>{new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(parseDayKey(`${month}-01`))}</strong>
        <button
          type="button"
          disabled={!canGoNext}
          className={styles.calendarNextMonthButton}
          onClick={() => onMonthChange(shiftCalendarMonth(month, 1))}
          aria-label={labels.nextMonth}
        ><IconChevronLeft size={14} /></button>
      </div>
      <div className={styles.calendarWeekdays} aria-hidden="true">
        {weekdayLabels.map((day, index) => <span key={`${day}-${index}`}>{day}</span>)}
      </div>
      <div className={styles.calendarGrid}>
        {cells.map(({ value: day, outsideMonth }, index) => {
          const allowed = isDayAvailable(day);
          const selected = day === rangeStart || day === rangeEnd;
          const inRange = isInRange(day);
          // 色带只在真实区间端点或每周换行处收口，不在月份边界人为断开。
          const rangeRowStart = inRange && (index % 7 === 0 || !isInRange(cells[index - 1]?.value));
          const rangeRowEnd = inRange && (index % 7 === 6 || !isInRange(cells[index + 1]?.value));
          const dayStates = labels.dayStates;
          const rangeState = !dayStates || selection.mode !== 'range'
            ? ''
            : day === selection.start && day === selection.end
              ? dayStates.startEnd
              : day === selection.start
                ? dayStates.start
                : day === selection.end
                  ? dayStates.end
                  : inRange
                    ? dayStates.inRange
                    : '';
          const accessibleDate = formatCalendarDay(day, locale);
          return (
            <button
              key={day}
              type="button"
              data-calendar-cell={day}
              data-calendar-day={allowed ? day : undefined}
              data-calendar-outside-month={outsideMonth ? '' : undefined}
              data-calendar-in-range={inRange ? '' : undefined}
              data-calendar-range-row-start={rangeRowStart ? '' : undefined}
              data-calendar-range-row-end={rangeRowEnd ? '' : undefined}
              aria-label={rangeState ? `${accessibleDate}, ${rangeState}` : accessibleDate}
              aria-pressed={selected}
              className={`${styles.calendarDay} ${outsideMonth ? styles.calendarDayOutsideMonth : ''} ${inRange ? styles.calendarDayInRange : ''} ${rangeRowStart ? styles.calendarRangeRowStart : ''} ${rangeRowEnd ? styles.calendarRangeRowEnd : ''} ${selected ? styles.calendarDaySelected : ''}`.trim()}
              disabled={!allowed}
              onClick={() => onSelectDay(day)}
            ><span>{Number(day.slice(-2))}</span></button>
          );
        })}
      </div>
    </div>
  );
}
