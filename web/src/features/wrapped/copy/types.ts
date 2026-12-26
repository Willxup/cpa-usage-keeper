export type PageId =
  | 'total' | 'days' | 'hours' | 'lead' | 'models' | 'tools' | 'reading' | 'cache' | 'cost' | 'quota'
  | 'parallel' | 'wait' | 'session' | 'rings' | 'title' | 'summary';

export type HonorId =
  | 'perpetual' | 'rookie' | 'night' | 'early' | 'weekend' | 'office' | 'devoted' | 'balanced' | 'volcano' | 'rocket' | 'octopus' | 'crusher'
  | 'marathon' | 'patient' | 'throttle' | 'recycler' | 'thrifty' | 'bookworm' | 'chatterbox' | 'toolsmith' | 'collector' | 'patron' | 'whale' | 'chronicler';

/** why 的 value 已按称号含义换算：占比为百分数，其余为次数、天数、倍数、分钟或金额。 */
export interface HonorCopy {
  name: string;
  why: (value: number, detail: string) => string;
}

export interface CompactNumber {
  value: string;
  unit: string;
}

/** 一种语言的全部文案。返回值都是纯文本，由模板统一转义。 */
export interface ReviewCopy {
  /** 标题字体的语言分支，只影响汉字字形。 */
  script: 'hans' | 'hant';
  separator: string;
  compact: (value: number) => CompactNumber;
  date: (iso: string) => string;
  month: (month: string) => string;
  pages: Record<PageId, string>;
  honors: Record<HonorId, HonorCopy>;
  controls: {
    open: string; close: string; loading: string; failed: string; retry: string; empty: string;
    start: string; startWithSound: string; previous: string; next: string; play: string; pause: string; soundOn: string; soundOff: string;
    fullscreen: string; pages: string; page: (index: number, name: string) => string;
    save: string; listen: string; replay: string; landscape: string; portrait: string; showCost: string; download: string; back: string;
  };
  cover: (from: string, to: string) => string;
  total: (requests: number) => string;
  days: { caption: (days: number) => string; everyDay: string; streak: (days: number) => string };
  hours: { unit: string; caption: string; night: (percent: number) => string; quiet: string };
  lead: { caption: (changes: number) => string; line: (model: string, percent: number) => string };
  models: { caption: (count: number) => string; newest: (model: string) => string; line: string };
  tools: { caption: (tool: string) => string; since: (date: string) => string };
  reading: { caption: string; line: (tokens: string) => string; read: string; written: string };
  cache: { caption: string; line: (parts: number) => string; saved: (amount: string) => string };
  cost: { line: string; topMonth: (month: string, amount: string) => string; unpriced: (requests: number) => string; other: string };
  quota: { caption: (count: number) => string; pearl: string; fastest: (minutes: number) => string };
  parallel: { caption: (count: number) => string; since: (since: string, at: string) => string };
  wait: { minutes: string; seconds: string; minutesOnly: string; caption: string; line: (date: string, model: string) => string; wrote: (tokens: string) => string; since: (date: string) => string };
  session: { caption: (requests: number) => string; line: (days: number) => string };
  rings: { title: (year: number) => string; line: string };
  title: { yours: (year: number) => string; also: string; collected: (total: number, count: number) => string };
  summary: {
    poster: (year: number) => string; days: (days: number) => string; requests: (requests: number) => string;
    active: (days: number) => string; streak: (days: number) => string; hour: (hour: number) => string; busiest: string;
    lead: string; cost: string; cache: string; tool: (name: string) => string; quota: (count: number) => string;
  };
}

export const integer = (value: number) => Math.round(value).toLocaleString('en-US');
export const dollars = (value: number) => `$${integer(value)}`;

const trimmed = (value: number, digits: number) => value.toFixed(digits).replace(/\.0+$/, '');

/** 亿、万：七百亿写整数，几十亿留一位小数。 */
export const compactHan = (hundredMillion: string, tenThousand: string) => (value: number): CompactNumber => {
  if (value >= 1e8) return { value: trimmed(value / 1e8, value >= 1e10 ? 0 : 1), unit: hundredMillion };
  if (value >= 1e4) return { value: trimmed(value / 1e4, value >= 1e6 ? 0 : 1), unit: tenThousand };
  return { value: integer(value), unit: '' };
};

export function compactLatin(value: number): CompactNumber {
  for (const [size, unit] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (value >= size) return { value: trimmed(value / size, value >= size * 100 ? 0 : 1), unit };
  }
  return { value: integer(value), unit: '' };
}

/** 称号由几个词组成时从中间断成两行，字才能放大。 */
export function titleLines(name: string): string[] {
  const breaks = [...name.matchAll(/ /g)].map(({ index }) => index);
  if (!breaks.length) return [name];
  const middle = breaks.reduce((best, index) => (Math.abs(index - name.length / 2) < Math.abs(best - name.length / 2) ? index : best));
  return [name.slice(0, middle), name.slice(middle + 1)];
}

/** 日期只按年月日排版，不受浏览器时区影响。 */
export const dateIn = (locale: string, options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  return (iso: string) => format.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
};
