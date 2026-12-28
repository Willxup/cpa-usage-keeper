import type { UsageOverviewSeries, UsageRangeRequest } from '@/lib/types';
import { createZonedPartsReader, disambiguateTimeLabels, getIntlTimeZone } from '@/utils/usage/timeLabels';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN_PROJECTION_ELAPSED = 2 * HOUR;
const MIN_PROJECTION_ACTIVE_BUCKETS = 2;
const pad = (n: number) => String(n).padStart(2, '0');

export interface StatPoint {
  time: number;
  label: string;
  left: number;
  right: number;
  x: number;
  value: number;
  slotIndex?: number;
}

export function tokenStep(max: number) {
  const raw = Math.max(1, max / 4);
  const unit = 10 ** Math.floor(Math.log10(raw));
  return Math.ceil([1, 2, 2.5, 5, 10].find(n => n * unit >= raw)! * unit);
}

export function buildStatSeries(sparse: UsageOverviewSeries, range: UsageRangeRequest, receivedAt: number, timezone?: string) {
  const parts = createZonedPartsReader(getIntlTimeZone(timezone));
  const clock = (time: number) => {
    const { hour, minute } = parts(time);
    return `${pad(hour)}:${pad(minute)}`;
  };
  const date = (time: number) => {
    const { month, day } = parts(time);
    return `${pad(month)}/${pad(day)}`;
  };
  const calendarDay = (time: number) => {
    const { year, month, day } = parts(time);
    return Date.UTC(year, month - 1, day);
  };
  // 纯日期是项目日历上的日期。先按当地偏移定位，再以目标时刻的偏移修正夏令时切换。
  const offset = (time: number) => {
    const { year, month, day, hour, minute, second } = parts(time);
    return Date.UTC(year, month - 1, day, hour, minute, second) - time;
  };
  // 在零点拨快的时区，当天没有 00:00，取较晚的候选，即当天第一个有效时刻。
  const localTime = (wall: number) => {
    const time = wall - offset(wall - offset(wall));
    return Math.max(time, wall - offset(time));
  };
  const today = range.range === 'today';
  const calendar = today || range.range === 'yesterday';
  let start: number, end: number;
  if (calendar) {
    const day = calendarDay(receivedAt) - (today ? 0 : DAY);
    start = localTime(day);
    end = localTime(day + DAY);
  } else if (range.range === 'custom') {
    const from = Date.parse(range.start!), to = Date.parse(range.end!);
    start = range.unit === 'day' ? localTime(from) : from;
    end = range.unit === 'day' ? localTime(to + DAY) : to + HOUR;
  } else {
    end = receivedAt;
    start = end - parseInt(range.range, 10) * (range.range.endsWith('d') ? DAY : HOUR);
  }

  const span = end - start;
  const until = today ? receivedAt : end;
  const elapsed = until - start;
  const progress = elapsed / span;
  const daily = sparse.buckets.length > 0 && sparse.buckets[0].length === 10;
  // 接口只返回有用量的桶。按小时或项目自然日补齐到「现在」，空档也能读数：
  // 用量记 0，缓存率为空。两端取并集，接口给出的桶始终保留。
  const keys: string[] = [];
  if (sparse.buckets.length) {
    const first = Date.parse(sparse.buckets[0]), last = Date.parse(sparse.buckets[sparse.buckets.length - 1]);
    if (daily) {
      for (let day = Math.min(first, calendarDay(start)); day <= Math.max(last, calendarDay(until - 1)); day += DAY) {
        keys.push(new Date(day).toISOString().slice(0, 10));
      }
    } else {
      // 沿接口的整点网格向两端延伸，半小时时区也不会错位。
      const from = Math.min(first, first + Math.floor((start - first) / HOUR) * HOUR);
      const to = Math.max(last, first + (Math.ceil((until - first) / HOUR) - 1) * HOUR);
      for (let time = from; time <= to; time += HOUR) keys.push(new Date(time).toISOString());
    }
  }
  const position = new Map(sparse.buckets.map((key, i) => [Date.parse(key), i]));
  const fill = <T>(values: T[], empty: T) => keys.map(key => {
    const i = position.get(Date.parse(key));
    return i === undefined ? empty : values[i];
  });
  const series: UsageOverviewSeries = {
    buckets: keys, requests: fill(sparse.requests, 0), tokens: fill(sparse.tokens, 0), rpm: fill(sparse.rpm, 0),
    tpm: fill(sparse.tpm, 0), cost: fill(sparse.cost, 0), cache_read_rate: fill(sparse.cache_read_rate, null),
  };
  const crossDay = calendarDay(start) !== calendarDay(end - 1);
  const endsAtMidnight = !crossDay && calendarDay(end) !== calendarDay(start);
  const timeLabel = (time: number) => crossDay ? `${date(time)} ${clock(time)}`
    : endsAtMidnight && time === end ? '24:00' : clock(time);
  const labels = daily ? series.buckets.map(key => key.slice(5).replace('-', '/'))
    : disambiguateTimeLabels(series.buckets, timezone, key => timeLabel(Date.parse(key)));
  const plottedSpan = Math.max(1, elapsed);
  const slots = series.buckets.map(key => {
    const instant = Date.parse(key);
    const time = daily ? localTime(instant) : instant;
    const finish = Math.min(daily ? localTime(instant + DAY) : time + HOUR, until);
    const left = Math.max(0, time - start) / plottedSpan;
    const right = Math.max(0, finish - start) / plottedSpan;
    return { time, left, right, x: (left + right) / 2, finish };
  });
  const through = daily ? labels
    : disambiguateTimeLabels(slots.map(slot => new Date(slot.finish).toISOString()), timezone,
      (_, i) => timeLabel(slots[i].finish));

  let total = 0;
  let activeTokenBuckets = 0;
  const tokens = slots.map((slot, i) => {
    const right = slot.right * progress;
    if (series.tokens[i] > 0) activeTokenBuckets++;
    return { time: slot.time, label: through[i], left: slot.left * progress, right, x: right, value: total += series.tokens[i] };
  });
  // 当天仅过不足两小时或活跃桶不足两个时，线性外推会被少量突发请求放大失真，暂不展示预测。
  const projection = today && elapsed >= MIN_PROJECTION_ELAPSED && activeTokenBuckets >= MIN_PROJECTION_ACTIVE_BUCKETS && total > 0
    ? total / progress
    : null;
  const milestones = [];
  const step = tokenStep(total);
  let index = 0;
  for (let value = step; value < total; value += step) {
    while (tokens[index].value < value) index++;
    // 空档内累计量不变，只在跨过里程碑的桶内按增量插值。
    const previous = index === 0 ? 0 : tokens[index - 1].value;
    const { left, x: right } = tokens[index];
    const x = left + (right - left) * (value - previous) / series.tokens[index];
    const time = start + x * span;
    milestones.push({ x, value, label: today ? clock(time) : `${date(time)} ${clock(time)}` });
  }
  const ticks = [];
  if (calendar || (endsAtMidnight && clock(start) === '00:00')) {
    const day = calendarDay(start);
    for (let h = 0; h <= 24; h += 6) {
      ticks.push({ x: (localTime(day + h * HOUR) - start) / span, label: `${pad(h)}:00` });
    }
  } else if (span <= DAY) {
    for (let i = 0; i <= 4; i++) ticks.push({ x: i / 4, label: i === 4 && endsAtMidnight ? '24:00' : clock(start + span * i / 4) });
  } else {
    const stride = Math.ceil(span / (7 * DAY)) * DAY;
    for (let day = calendarDay(start); day < calendarDay(end) + DAY; day += stride) {
      const time = localTime(day);
      if (time >= start && time <= end) ticks.push({ x: (time - start) / span, label: date(time) });
    }
  }

  const columns = (values: number[]) => slots.map((slot, i) => ({ ...slot, label: labels[i], value: values[i] }));
  // 单桶沿用后端的整桶速率，多桶用原始总量除以画出的分钟数，包含组内空档。
  const groupColumns = (metric: 'requests' | 'rpm' | 'tpm') => {
    const values = series[metric];
    const counts = metric === 'tpm' ? series.tokens : series.requests;
    const limit = metric === 'requests' ? 48 : 22;
    if (slots.length <= limit) return columns(values);
    const groups: StatPoint[] = [];
    for (let i = 0; i < slots.length;) {
      const first = i;
      const { time, left, x } = slots[first];
      let sum = 0;
      do {
        sum += counts[i];
        i++;
      } while (i < slots.length && Math.floor(slots[i].x * limit) === Math.floor(x * limit));
      const last = i - 1;
      if (first === last) {
        groups.push({ ...slots[first], label: labels[first], value: values[first] });
        continue;
      }
      const { right, finish } = slots[last];
      const sameDate = crossDay && !daily && calendarDay(time) === calendarDay(finish);
      const label = `${labels[first]}–${sameDate ? through[last].slice(6) : through[last]}`;
      const minutes = (right - left) * plottedSpan / 60_000;
      groups.push({ time, left, right, x: (left + right) / 2, label, value: metric === 'requests' ? sum : sum / minutes });
    }
    return groups;
  };
  const cache = slots.flatMap((slot, i) => {
    const value = series.cache_read_rate[i];
    return value === null ? [] : [{ ...slot, label: labels[i], value, slotIndex: i }];
  });
  const peak = (values: number[]) => {
    if (!values.length) return;
    const value = Math.max(...values);
    const index = values.indexOf(value);
    return { ...slots[index], value, label: labels[index] };
  };
  return {
    isToday: today, tokens: total ? tokens : [], total, progress, projection, now: clock(receivedAt), ticks, milestones,
    requests: groupColumns('requests'), rpm: groupColumns('rpm'), tpm: groupColumns('tpm'),
    cost: columns(series.cost), cache,
    tokenPeak: peak(series.tokens), requestPeak: peak(series.requests), costPeak: peak(series.cost),
    rpmPeak: Math.max(...series.rpm), tpmPeak: Math.max(...series.tpm),
  };
}
