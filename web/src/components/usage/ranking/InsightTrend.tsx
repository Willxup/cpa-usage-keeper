import { useCallback, useId, useMemo, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useTooltipDismiss } from '@/components/ui/PortalTooltip';
import { additive, formatInsight, inclusiveEnd, valueOf, type Insights, type Metric, type Series } from './insights';
import styles from './RankingInsights.module.scss';

const colors = ['#397cf5', '#11b48d', '#9265ed', '#f2a023', '#f35a7c', '#119db2', '#8895ac', '#d98238'];
export const seriesColor = (index: number) => colors[index % colors.length];
const pointX = (i: number, length: number) => 100 * i / (length - 1);

// 按缺失桶切断路径。孤立的一天也要能看到点，不把未知值连到零。
function line(values: (number | null)[], y: (v: number) => number) {
  return values.map((v, i) => v === null ? '' : `${i && values[i - 1] !== null ? 'L' : 'M'}${pointX(i, values.length)} ${y(v)}h0.01`).join('');
}
export function Sparkline({ values, color }: { values: (number | null)[]; color: string }) {
  const present = values.filter((v): v is number => v !== null);
  if (!present.length) return null;
  const min = Math.min(...present), max = Math.max(...present);
  const y = (v: number) => min === max ? 50 : 88 - (v - min) / (max - min) * 76;
  const last = values[values.length - 1];
  return <svg aria-hidden="true" className={styles.spark} viewBox="0 0 100 100" preserveAspectRatio="none" style={{ color }}>
    <path d={line(values, y)} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    {last !== null && <path d={`M100 ${y(last)}h0.01`} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />}
  </svg>;
}

interface Trace {
  name: string;
  color: string;
  values: (number | null)[];
  model?: string;
  benchmark?: boolean;
}
interface Props {
  data: Insights;
  rows: Series[];
  metric: Metric;
  focus?: Series;
  highlight?: string;
  onOpen?: (name: string, source: HTMLElement) => void;
}

export function InsightTrend({ data, rows, metric, focus, highlight, onOpen }: Props) {
  const { t } = useTranslation(undefined, { keyPrefix: 'ranking.insights' });
  const [index, setIndex] = useState<number>();
  const [hover, setHover] = useState<string>();
  const inspecting = index !== undefined;
  const dismiss = useCallback(() => {
    if (!inspecting) return false;
    setIndex(undefined);
    return true;
  }, [inspecting]);
  useTooltipDismiss({ open: inspecting, dismiss });
  const id = useId();
  const count = data.starts.length, week = data.granularity === 'week';
  const stacked = additive(metric), bars = metric === 'usage' || metric === 'requests';
  const { traces, total, low, high } = useMemo(() => {
    const values = (s: Series) => s.buckets.map(b => valueOf(b, metric));
    const total = values(data.total);
    const chosen = focus ? [focus] : rows.slice(0, stacked ? 5 : 3);
    const traces: Trace[] = chosen.map(s => ({ name: s.model, model: s.model, color: seriesColor(Math.max(0, rows.findIndex(r => r.model === s.model))), values: values(s) }));
    if (stacked && !focus && rows.length > chosen.length) {
      // 服务端总额独立舍入，不能把分项舍入误差画成负面积。
      const rest = total.map((v, i) => v === null ? null : Math.max(0, v - traces.reduce((sum, trace) => sum + (trace.values[i] ?? 0), 0)));
      traces.push({ name: t('other'), color: '#9da9ba', values: rest });
    } else if (!stacked) {
      traces.push({ name: t('site'), color: 'var(--text-secondary)', values: total, benchmark: true });
    }
    const points = traces.flatMap(s => s.values).filter((v): v is number => v !== null);
    const max = Math.max(0, ...points, ...(stacked && !focus ? total.map(v => v ?? 0) : []));
    const min = stacked ? 0 : Math.min(max, ...points);
    const pad = Math.max((max - min) / 10, max * 0.005, max === 0 ? 1 : 0);
    const high = metric === 'cache' || metric === 'success' ? Math.min(100, max + pad) : max + pad;
    return { traces, total, high, low: Math.max(0, min - pad) };
  }, [data, focus, metric, rows, stacked, t]);
  const y = (v: number) => 100 - (v - low) * 100 / (high - low);
  const x = (i: number) => bars ? (i + .5) * 100 / count : pointX(i, count);
  function inspectAt(event: MouseEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const position = (event.clientX - left) / width;
    const bucket = bars ? Math.floor(position * count) : Math.round(position * (count - 1));
    setIndex(Math.max(0, Math.min(count - 1, bucket)));
  }
  const active = hover ?? highlight, dim = active && traces.some(s => s.model === active);
  const opacity = (s: Trace) => dim && s.model !== active && !s.benchmark ? .2 : 1;
  const base = Array<number>(count).fill(0);
  const ongoing = t(week ? 'thisWeek' : 'today');
  const short = (s: string) => s.slice(5).replace('-', '/');
  const heading = (i: number) => week ? `${short(data.starts[i])}–${short(i === count - 1 ? data.today : inclusiveEnd(data.starts[i + 1]))}` : data.starts[i];
  return <div className={styles.chart}>
    <div className={styles.plot} role="group" tabIndex={0} aria-label={t('chart', { metric: focus ? t(`metricName.${metric}`) : t(metric) })}
      onPointerMove={e => { if (e.pointerType !== 'touch') inspectAt(e); }}
      onClick={inspectAt}
      onFocus={() => setIndex(current => current ?? 0)} onBlur={() => setIndex(undefined)}
      onPointerLeave={e => { if (e.pointerType !== 'touch') setIndex(undefined); }}
      onKeyDown={e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault(); e.stopPropagation();
          setIndex(Math.max(0, Math.min(count - 1, (index ?? 0) + (e.key === 'ArrowRight' ? 1 : -1))));
        }
      }}>
      {[0, 1, 2, 3, 4].map(i => <span key={i} className={styles.rule} style={{ bottom: `${25 * i}%` }}>
        <span>{formatInsight(low + (high - low) * i / 4, metric)}</span></span>)}
      {[0, 1, 2, 3, 4].map(i => {
        const n = Math.round((count - 1) * i / 4);
        return <span key={i} className={styles.tick} data-current={i === 4} style={{ left: `${x(n)}%` }}>{i === 4 ? ongoing : short(data.starts[n])}</span>;
      })}
      {bars ? <div className={styles.columns}>{data.starts.map((day, i) => <div key={day} data-bucket={day} style={{ animationDelay: `${i * 65 / count}ms` }}>
        {traces.map((s, j) => <i key={j} data-model={s.model} style={{ height: `${100 * (s.values[i] ?? 0) / high}%`, backgroundColor: s.color, opacity: opacity(s) }} />)}
      </div>)}</div> : <svg aria-hidden="true" className={styles.curves} viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs><clipPath id={id}><rect width={x(count - 2)} height="100" /></clipPath></defs>
        {traces.map((s, j) => {
          const top = s.values.map((v, i) => v === null ? null : base[i] + v);
          const d = line(top, y);
          const fill = stacked ? top.map((v, i) => {
            const prev = top[i - 1];
            if (v == null || prev == null) return '';
            return `M${x(i - 1)} ${y(base[i - 1])}L${x(i - 1)} ${y(prev)}L${x(i)} ${y(v)}L${x(i)} ${y(base[i])}Z`;
          }).join('') : '';
          if (stacked) top.forEach((v, i) => { if (v !== null) base[i] = v; });
          return <g key={j} opacity={opacity(s)}>
            {stacked && <path d={fill} fill={s.color} fillOpacity=".42" />}
            <path d={d} fill="none" stroke={s.color} strokeWidth="1.6" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
            {!s.benchmark && <path d={d} clipPath={`url(#${id})`} fill="none" stroke={s.color} strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
            {/* 孤立值无法连线或填充面积，单独画圆点，不受进行中区间的裁剪和虚线间隔影响。 */}
            {top.map((v, i) => v !== null && top[i - 1] == null && top[i + 1] == null &&
              <path key={i} d={`M${x(i)} ${y(v)}h0.01`} stroke={s.color} strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
          </g>;
        })}
      </svg>}
      {inspecting && <>
        <i className={styles.probe} style={{ left: `${x(index)}%` }} />
        <div className={styles.tip} role="status" style={index > count / 2 ? { left: 0 } : { right: 0 }}>
          <b>{heading(index)}{!data.final[index] && ` · ${t(index === count - 1 ? 'partial' : 'revisable')}`}</b>
          {traces.map((s, j) => <div key={j}><i style={{ background: s.color }} /><span>{s.name}</span><b>{formatInsight(s.values[index], metric)}</b></div>)}
          {stacked && !focus && <div><span>{t('site')}</span><b>{formatInsight(total[index], metric)}</b></div>}
        </div>
      </>}
    </div>
    {!focus && <div className={styles.legend}>{traces.map((s, j) => s.model ?
      <button key={j} type="button" title={s.name} onMouseEnter={() => setHover(s.model)} onMouseLeave={() => setHover(undefined)} onClick={e => onOpen?.(s.name, e.currentTarget)}>
        <i style={{ background: s.color }} /><span>{s.name}</span>
      </button> : <span key={j}><i className={s.benchmark ? styles.dash : ''} style={{ background: s.color }} />{s.name}</span>)}</div>}
  </div>;
}
