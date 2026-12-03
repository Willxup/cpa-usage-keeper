const units = ['', 'K', 'M', 'B'];
const currencyUnits = [
  { base: 100000000n, suffix: 'M' },
  { base: 100000000000n, suffix: 'B' },
] as const;

export function parseRankingCents(value: string | null | undefined): bigint | null {
  if (value == null || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [wholeRaw, fraction = ''] = value.split('.');
  return BigInt(wholeRaw) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}

export function formatRankingCurrency(value: string | null | undefined) {
  const cents = parseRankingCents(value);
  if (cents === null || value == null) return { text: '—', exact: '' };
  const [wholeRaw, fraction] = value.split('.');
  const whole = cents / 100n;
  const exactWhole = BigInt(wholeRaw).toLocaleString('en-US');
  const exactFraction = fraction !== undefined ? fraction : String(cents % 100n).padStart(2, '0');
  const exact = `$${exactWhole}.${exactFraction} USD`;
  if (whole < 1000000n) {
    return { text: `$${whole.toLocaleString('en-US')}.${String(cents % 100n).padStart(2, '0')}`, exact };
  }
  // 百万美元及以上在整数美分域四舍五入缩放，避免大数转 Number 丢失低位。
  let index = cents >= currencyUnits[1].base ? 1 : 0;
  let scaled = (cents * 100n + currencyUnits[index].base / 2n) / currencyUnits[index].base;
  if (scaled >= 100000n && index < currencyUnits.length - 1) {
    index++;
    scaled = (cents * 100n + currencyUnits[index].base / 2n) / currencyUnits[index].base;
  }
  return { text: `$${scaled / 100n}.${String(scaled % 100n).padStart(2, '0')} ${currencyUnits[index].suffix}`, exact };
}

export function formatRankingCount(value: string | null | undefined) {
  if (value == null || !/^\d+$/.test(value)) return { text: '—', exact: '' };
  const n = BigInt(value);
  const exact = n.toLocaleString('en-US');
  if (n < 1000n) return { text: n.toString(), exact };
  // 所有缩放和进位都在整数域完成，不损失 int64 的低位。
  let scale = 1000n;
  let unit = 1;
  let hundredths = (n * 100n + scale / 2n) / scale;
  while (hundredths >= 100000n && unit < units.length - 1) {
    scale *= 1000n;
    unit++;
    hundredths = (n * 100n + scale / 2n) / scale;
  }
  return { text: `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')} ${units[unit]}`, exact };
}

export function formatRankingDuration(value: string | null | undefined): string {
  if (value == null) return '—';
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (!ms) return '0 ms';
  if (ms < 1) return '<1 ms';
  if (ms < 999.5) return `${Math.round(ms)} ms`;
  if (ms < 59995) return `${(ms / 1000).toFixed(2)} s`;
  const seconds = Math.round(ms / 1000);
  const pair = (unit: number, suffix: string, subunit: number, subsuffix: string) =>
    `${Math.floor(seconds / unit)} ${suffix} ${String(Math.floor(seconds % unit / subunit)).padStart(2, '0')} ${subsuffix}`;
  if (seconds < 3600) return pair(60, 'm', 1, 's');
  if (seconds < 86400) return pair(3600, 'h', 60, 'm');
  return pair(86400, 'd', 3600, 'h');
}

function createTimeFormatter(timeZone?: string): Intl.DateTimeFormat {
  const baseOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  const normalizedZone = timeZone?.trim();
  if (normalizedZone) {
    try {
      return new Intl.DateTimeFormat('en-CA', { ...baseOptions, timeZone: normalizedZone });
    } catch {
      // 非法时区标识回退至运行环境默认时区，避免渲染抛错。
    }
  }
  return new Intl.DateTimeFormat('en-CA', baseOptions);
}

export function formatRankingTime(value?: string | null, timeZone?: string): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  const parts = createTimeFormatter(timeZone).formatToParts(new Date(timestamp));
  const lookup = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${lookup('year')}-${lookup('month')}-${lookup('day')} ${lookup('hour')}:${lookup('minute')}`;
}
