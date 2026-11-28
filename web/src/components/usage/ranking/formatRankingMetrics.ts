const units = ['', 'K', 'M', 'B'];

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

export const formatRankingUTC = (value?: string | null) => value && Number.isFinite(Date.parse(value))
  ? `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '—';
