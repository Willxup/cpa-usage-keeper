import { calculateHealthActivityLevel } from '@/utils/usage/health';
import { createZonedPartsReader, getIntlTimeZone } from '@/utils/usage/timeLabels';
import type { ReceivedActivity } from './hooks/useUsageActivityData';

export type ActivityView = 'matrix' | 'timeline';
export const MATRIX_ROWS = 7;
const MATRIX_COLUMNS = 52;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const pad = (value: number) => String(value).padStart(2, '0');

export function buildRecentActivity(activity: ReceivedActivity, view: ActivityView, language: string) {
  const { blocks, window, receivedAt } = activity;
  const start = Date.parse(activity.window_start);
  const end = Date.parse(activity.window_end);
  const timeZone = getIntlTimeZone(activity.timezone);
  const parts = createZonedPartsReader(timeZone);
  const local = (time: number) => {
    const { year, month, day, hour, minute, second } = parts(time);
    const wall = Date.UTC(year, month - 1, day, hour, minute, second);
    const date = `${pad(month)}/${pad(day)}`;
    const clock = `${pad(hour)}:${pad(minute)}`;
    return { year, month, day, wall, date, clock, label: `${date} ${clock}` };
  };
  const from = local(start), to = local(end);
  const range = `${from.label} – ${to.label}`;

  // 两种视图均按连续的原始块合计，成功率和健康等级用合并后的样本数重算。
  const group = (size: number) => Array.from({ length: blocks.length / size }, (_, i) => {
    const first = i * size;
    const startTime = Date.parse(blocks[first].start_time);
    const endTime = Date.parse(blocks[first + size - 1].end_time);
    let success = 0, failure = 0, tokens = 0, cacheRead = 0;
    for (let j = first; j < first + size; j++) {
      success += blocks[j].success;
      failure += blocks[j].failure;
      tokens += blocks[j].total_tokens;
      cacheRead += blocks[j].cache_read_tokens;
    }
    const a = local(startTime), b = local(window === 'year' ? endTime - 1 : endTime);
    const label = window === 'year'
      ? (size === 1 ? `${a.year}/${a.date}` : `${a.year}/${a.date} – ${b.year}/${b.date}`)
      : `${a.label} – ${b.label}`;
    return {
      label, start: startTime, success, failure, tokens, cacheRead,
      level: calculateHealthActivityLevel(success, failure), future: startTime >= receivedAt,
    };
  });
  const matrix = view === 'matrix';
  const bars = group(matrix ? MATRIX_ROWS : 4);
  const cells = matrix ? group(1) : [];
  const ticks: { x: number; label: string }[] = [];
  const yearMonth = (time: number) => {
    const { year, month } = parts(time);
    return `${year}/${pad(month)}`;
  };
  const endLabel = window === 'year' ? yearMonth(end - 1)
    : window === 'day' ? (!matrix && to.clock === '00:00' ? '24:00' : to.clock) : to.date;
  if (matrix) {
    bars.slice(0, -1).forEach((bar, index) => {
      const at = local(bar.start);
      ticks.push({
        x: index === 0 ? 0 : (index + .5) / MATRIX_COLUMNS,
        label: window === 'year' ? yearMonth(bar.start) : window === 'day' ? at.clock : at.date,
      });
    });
  } else {
    // 以项目日历推进整点、午夜和月初，再按目标时刻的偏移定位，跨夏令时时不固定加 24 小时。
    const offset = (time: number) => local(time).wall - time;
    const formatter = new Intl.DateTimeFormat(language, {
      timeZone, ...(window === 'year' ? { month: 'short' } : { weekday: 'short' }),
    });
    let wall = Date.UTC(from.year, from.month - 1, window === 'year' ? 1 : from.day);
    if (window === 'month' && wall < from.wall) wall += DAY;
    for (let month = from.month; wall < to.wall;) {
      // 在零点拨快的时区，当天没有 00:00，取较晚的候选，即当天第一个有效时刻。
      const guess = wall - offset(wall - offset(wall));
      const time = Math.max(guess, wall - offset(guess));
      if (time >= start && time < end) {
        const at = local(time);
        const label = window === 'day' ? at.clock : window === 'week' ? `${formatter.format(time)} ${at.date}`
          : window === 'year' ? formatter.format(time) : at.date;
        ticks.push({ x: (time - start) / (end - start), label });
      }
      wall = window === 'year' ? Date.UTC(from.year, month++, 1)
        : wall + (window === 'month' ? 6 * DAY : window === 'week' ? DAY : 6 * HOUR);
    }
  }
  ticks.push({ x: 1, label: endLabel });

  return {
    range, bars, cells, ticks, peak: Math.max(...bars.map(bar => bar.tokens)),
    now: receivedAt < end ? { x: Math.max(0, (receivedAt - start) / (end - start)), label: local(receivedAt).clock } : null,
  };
}
