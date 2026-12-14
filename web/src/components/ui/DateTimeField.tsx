import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CalendarMonth, calendarMonthKey } from './CalendarMonth';
import { FormField } from './FormField';
import { Select, type SelectOption } from './Select';
import { IconChevronDown } from './icons';
import styles from './DateTimeField.module.scss';

const HOUR_OPTIONS: SelectOption[] = Array.from({ length: 24 }, (_, hour) => {
  const value = String(hour).padStart(2, '0');
  return { value, label: value };
});
// 分和秒共用 00–59 的选项。
const SIXTY_OPTIONS: SelectOption[] = Array.from({ length: 60 }, (_, index) => {
  const value = String(index).padStart(2, '0');
  return { value, label: value };
});
const VALUE_PATTERN = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

export interface DateTimeFieldLabels {
  previousMonth: string;
  nextMonth: string;
  hour: string;
  minute: string;
  second: string;
}

export interface DateTimeFieldProps {
  label: ReactNode;
  /** 墙钟时间 `YYYY-MM-DD HH:mm:ss`；时区由调用方说明，组件不做换算。 */
  value: string | null;
  onChange: (value: string) => void;
  placeholder: string;
  /** 没有值时展开显示的月份 `YYYY-MM`。 */
  initialMonth: string;
  /** 最早可选日期 `YYYY-MM-DD`。 */
  minDate?: string;
  /** 首次选日期时使用的时刻 `HH:mm:ss`。 */
  defaultTime?: string;
  locale?: string;
  disabled?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  /** 放在字段按钮右侧的附加操作，例如按周期顺延。 */
  trailing?: ReactNode;
  labels: DateTimeFieldLabels;
}

export function parseDateTimeFieldValue(value: string | null): { date: string; hour: string; minute: string; second: string } | null {
  const match = value?.match(VALUE_PATTERN);
  return match ? { date: match[1], hour: match[2], minute: match[3], second: match[4] } : null;
}

export function DateTimeField({
  label,
  value,
  onChange,
  placeholder,
  initialMonth,
  minDate,
  defaultTime = '00:00:00',
  locale,
  disabled = false,
  hint,
  error,
  trailing,
  labels,
}: DateTimeFieldProps) {
  const panelId = useId();
  const valueId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const parsed = parseDateTimeFieldValue(value);
  const [open, setOpen] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => (parsed ? calendarMonthKey(parsed.date) : initialMonth));
  const [trackedValue, setTrackedValue] = useState(value);

  // 外部改值（例如顺延一个周期）后，展开的月历跟到新日期所在月份。
  if (trackedValue !== value) {
    setTrackedValue(value);
    if (parsed) setVisibleMonth(calendarMonthKey(parsed.date));
  }

  // 展开后把整个面板滚进可视区域：字段常在弹框底部，用户不必再手动下拉。
  useEffect(() => {
    if (!open) return;
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panelRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [open]);

  const [defaultHour, defaultMinute, defaultSecond] = defaultTime.split(':');
  const time = { hour: parsed?.hour ?? defaultHour, minute: parsed?.minute ?? defaultMinute, second: parsed?.second ?? defaultSecond };
  const emit = (date: string, next: typeof time) => onChange(`${date} ${next.hour}:${next.minute}:${next.second}`);
  const collapse = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !open) return;
    // 在弹框里时，Esc 先收起面板，下一次才交给弹框关闭。
    event.preventDefault();
    event.stopPropagation();
    collapse();
  };

  return (
    <FormField as="div" label={label} hint={hint} error={error}>
      {({ labelId, describedBy, invalid }) => (
        <div className={styles.field} onKeyDown={handleKeyDown}>
          <div className={styles.triggerRow}>
            <button
              ref={triggerRef}
              type="button"
              className={styles.trigger}
              disabled={disabled}
              aria-expanded={open}
              aria-controls={panelId}
              // 读屏名称包含标签和当前值（或占位文案），聚焦即可听到已选时间。
              aria-labelledby={`${labelId} ${valueId}`}
              aria-describedby={describedBy}
              aria-invalid={invalid || undefined}
              data-date-time-field-trigger=""
              onClick={() => setOpen((current) => !current)}
            >
              <span id={valueId} className={value ? styles.triggerValue : styles.triggerPlaceholder}>{value ?? placeholder}</span>
              <IconChevronDown size={14} className={styles.triggerChevron} aria-hidden="true" />
            </button>
            {trailing}
          </div>
          {open && !disabled && (
            <div id={panelId} ref={panelRef} className={styles.panel} data-date-time-field-panel="">
              <CalendarMonth
                size="regular"
                month={visibleMonth}
                onMonthChange={setVisibleMonth}
                canGoPrevious={!minDate || visibleMonth > calendarMonthKey(minDate)}
                canGoNext
                selection={{ mode: 'single', value: parsed?.date ?? null }}
                isDayAvailable={(day) => !minDate || day >= minDate}
                onSelectDay={(day) => emit(day, time)}
                locale={locale}
                labels={{ previousMonth: labels.previousMonth, nextMonth: labels.nextMonth }}
              />
              <div className={styles.timeRow}>
                {/* 三个下拉框直接作为行内弹性项平分整行宽度，展开的选项列表与触发器同宽。 */}
                {(['hour', 'minute', 'second'] as const).map((unit, index) => (
                  <Fragment key={unit}>
                    {index > 0 && <span aria-hidden="true">:</span>}
                    <Select
                      value={time[unit]}
                      options={unit === 'hour' ? HOUR_OPTIONS : SIXTY_OPTIONS}
                      onChange={(next) => parsed && emit(parsed.date, { ...time, [unit]: next })}
                      disabled={!parsed}
                      ariaLabel={labels[unit]}
                      size="sm"
                      dataAttributes={{ [`data-date-time-field-${unit}`]: true }}
                    />
                  </Fragment>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </FormField>
  );
}
