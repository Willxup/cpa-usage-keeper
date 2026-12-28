import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCompactNumber } from '@/utils/usage';
import { tokenStep, type buildStatSeries, type StatPoint } from './statCardSeries';
import styles from './StatCards.module.scss';

const short = (value: number) => formatCompactNumber(value).replace(/\.?0+([KMB])$/, '$1');

export function TokenTrajectory({ series, active, refreshRevision }: {
  series: ReturnType<typeof buildStatSeries>;
  active?: StatPoint;
  refreshRevision?: number;
}) {
  const { t } = useTranslation();
  const gradient = useId();
  const ref = useRef<SVGSVGElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    // 标签避让取决于仪表槽实际宽度，SVG 绝对定位，不会反向撑开卡片。
    const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  const { isToday, tokens, total, progress, projection, now, ticks, milestones } = series;
  const max = (projection ?? total) * 1.04;
  const step = tokenStep(max);
  const levels = Math.ceil(max / step);
  const y = (value: number) => height * (1 - value / (levels * step));
  const lastX = progress * width, lastY = y(total);
  const placeLeft = width - lastX < 140;
  // 水平延伸到每个桶的起点，再在桶内上升，末桶之后保持到快照时刻。
  const path = `M0,${height} ${tokens.map(p => `H${p.left * width} L${p.x * width},${y(p.value)}`).join(' ')} H${lastX}`;
  // 日期和时间标签约宽 28px，按对齐方式计算中心。末刻度与前一个冲突时保留末刻度。
  const shownTicks: { x: number; label: string; anchor: 'start' | 'middle' | 'end'; center: number }[] = [];
  for (const tick of ticks) {
    const x = tick.x * width;
    const anchor = tick.x < .05 ? 'start' : tick.x > .95 ? 'end' : 'middle';
    const center = x + (anchor === 'start' ? 14 : anchor === 'end' ? -14 : 0);
    const previous = shownTicks.at(-1);
    if (previous && center - previous.center < 44) {
      if (tick !== ticks.at(-1)) continue;
      shownTicks.pop();
    }
    shownTicks.push({ x, label: tick.label, anchor, center });
  }
  const shown: typeof milestones = [];
  for (const point of milestones) {
    const previous = shown.at(-1);
    const spacing = !isToday ? 108 : 84;
    if (lastX - point.x * width < spacing || (previous && (point.x - previous.x) * width < spacing)) continue;
    shown.push(point);
  }

  return (
    <svg ref={ref} className={styles.trajectory} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".26" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {Array.from({ length: levels + 1 }, (_, i) => (
        <g key={i} transform={`translate(0 ${y(i * step)})`}>
          <line x2={width} stroke="var(--border-color)" strokeDasharray={i ? '3 4' : undefined} />
          <text x={-8} dy={3.5} textAnchor="end">{short(i * step)}</text>
        </g>
      ))}
      {shownTicks.map(({ x, label, anchor }) => (
        <text key={x} x={x} y={height + 17} textAnchor={anchor}>{label}</text>
      ))}
      <g key={refreshRevision} className={styles.trace}>
        <path d={`${path} V${height} Z`} fill={`url(#${gradient})`} />
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" />
      </g>
      {isToday ? (
        <>
          <rect x={lastX} width={width - lastX} height={height} fill="var(--text-primary)" fillOpacity=".03" />
          {projection !== null && (
            <>
              <line x1={lastX} y1={lastY} x2={width} y2={y(projection)} stroke="currentColor" strokeWidth={1.6} strokeDasharray="4 4" opacity=".75" />
              <circle cx={width} cy={y(projection)} r={4} fill="var(--bg-primary)" stroke="currentColor" strokeWidth={1.6} />
              <text x={width - 8} y={y(projection) - 9} textAnchor="end" className={styles.projection}>
                {t('usage_stats.stats_projection_at', { value: formatCompactNumber(projection) })}
              </text>
              <text y={-10}>{t('usage_stats.stats_estimate')}</text>
            </>
          )}
        </>
      ) : (
        <>
          <line y1={height} x2={width} y2={lastY} stroke="var(--text-tertiary)" strokeDasharray="2 4" />
          <text x={width * .18} y={height + (lastY - height) * .18 + 14}>{t('usage_stats.stats_pace')}</text>
        </>
      )}
      {shown.map(({ x, value, label }) => (
        <g key={value} transform={`translate(${x * width} ${y(value)})`}>
          <circle r={3} fill="var(--bg-primary)" stroke="currentColor" strokeWidth={1.5} />
          <text x={x * width < 80 ? 6 : -6} y={-7} textAnchor={x * width < 80 ? 'start' : 'end'}>{short(value)} · {label}</text>
        </g>
      ))}
      <circle cx={lastX} cy={lastY} r={4.5} fill="currentColor" stroke="var(--bg-primary)" strokeWidth={2} />
      <text x={lastX + (placeLeft ? -8 : 10)} y={lastY + (isToday && height - lastY > 20 ? 16 : -10)}
        textAnchor={placeLeft ? 'end' : 'start'} className={styles.current}>
        {isToday && `${t('usage_stats.stats_now')} ${now} · `}{formatCompactNumber(total)}
      </text>
      {active && (
        <>
          <line x1={active.x * width} x2={active.x * width} y2={height} stroke="currentColor" opacity=".5" />
          <circle cx={active.x * width} cy={y(active.value)} r={4} fill="currentColor" stroke="var(--bg-primary)" strokeWidth={2} />
        </>
      )}
    </svg>
  );
}
