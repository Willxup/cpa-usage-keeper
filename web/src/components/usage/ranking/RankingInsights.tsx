import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { IconChevronLeft, IconChevronRight, IconSearch, IconX } from '@/components/ui/icons';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { PillSwitcher } from '@/components/ui/PillSwitcher';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { modelProvider } from '../models/modelCatalogUtils';
import { additive, dateRange, formatInsight, sortedModels, valueOf, type Granularity, type Insights, type Metric, type Series, type Totals } from './insights';
import { InsightTrend, seriesColor, Sparkline } from './InsightTrend';
import { startModelFlight } from './modelFlight';
import { useSlidingGlider } from './RankingBoardControls';
import { ListFooter, scrollBehavior } from './RankingOverview';
import type { Board } from './rankingApi';
import type { useRankingResource } from './useRankingResource';
import styles from './RankingInsights.module.scss';

type Resource = ReturnType<typeof useRankingResource<Insights>>;
interface Props {
  board: Board;
  panel: RefObject<HTMLElement | null>;
  day: Resource;
  week: Resource;
  requestWeek: () => void;
}
interface Detail { board: Board; model: string; granularity: Granularity; metric: Metric }
const detailMetrics: Metric[] = ['usage', 'cost', 'cache', 'requests', 'success', 'ttft', 'latency'];
const intervals: Granularity[] = ['day', 'week'];

// 根据实际可滚动宽度显示两端提示，横滑时不触发图表重绘。
function syncMetricEdges(track: HTMLElement) {
  track.toggleAttribute('data-more-left', track.scrollLeft > 1);
  track.toggleAttribute('data-more-right', track.scrollWidth - track.clientWidth - track.scrollLeft > 1);
}

// 两组短标签共用排行的滑块和横向定位，保留完整的指标名称供悬停和读屏使用。
function DetailSwitcher<T extends Metric | Granularity>({ options, value, onChange, label }: {
  options: T[]; value: T; onChange: (value: T) => void; label: 'metrics' | 'granularity';
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: 'ranking.insights' });
  const metrics = label === 'metrics';
  const { trackRef, gliderRef } = useSlidingGlider(value, i18n.language, metrics, metrics ? syncMetricEdges : undefined);
  function scroll(direction: number) {
    const track = trackRef.current;
    if (track) track.scrollBy({ left: direction * track.clientWidth * .7, behavior: scrollBehavior() });
  }
  return <div className={styles.detailSwitch} lang={i18n.resolvedLanguage}>
    <div ref={trackRef} className={styles.detailTrack} role="group" aria-label={t(label)}
      onScroll={event => syncMetricEdges(event.currentTarget)}>
      <span ref={gliderRef} className={styles.detailGlider} aria-hidden="true" />
      {options.map((option, i) => {
        const name = option === 'day' || option === 'week' ? t(option) : t(`metricName.${option}`);
        return <button type="button" key={option} data-option={option} aria-label={name} title={name} aria-pressed={value === option}
          onClick={() => onChange(option)} onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const next = (i + (event.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length;
            trackRef.current?.querySelectorAll('button')[next].focus({ preventScroll: true });
            onChange(options[next]);
          }}>{t(`tabs.${option}`)}</button>;
      })}
    </div>
    {metrics && <>
      <button type="button" className={styles.moreLeft} aria-label={t('scrollLeft')} onClick={() => scroll(-1)}><IconChevronLeft size={13} /></button>
      <button type="button" className={styles.moreRight} aria-label={t('scrollRight')} onClick={() => scroll(1)}><IconChevronRight size={13} /></button>
    </>}
  </div>;
}

// 只移动页面，不让 scrollIntoView 同时移动嵌套的模型列表。用户开始操作时立即让出滚动权。
function movePage(section: HTMLElement, restoreY?: number) {
  const from = window.scrollY;
  let to = restoreY;
  if (to === undefined) {
    const inset = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
    const { top } = section.getBoundingClientRect();
    if (top >= inset && top <= window.innerHeight / 2) return;
    to = Math.max(0, from + top - inset);
  }
  // 返回时列表可能比当前详情更高，不要按淡出前的文档高度截断目标位置。
  if (Math.abs(to - from) < 2) return;
  if (scrollBehavior() === 'instant') {
    window.scrollTo({ top: to, behavior: 'instant' });
    return;
  }
  let lastFrame = performance.now();
  let elapsed = 0;
  const controller = new AbortController();
  let frame: number;
  const stop = () => { cancelAnimationFrame(frame); controller.abort(); };
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, stop, { capture: true, passive: true, signal: controller.signal });
  }
  const tick = (now: number) => {
    // 首次绘制图表可能占用一帧以上，不把主线程停顿直接折算成一次大幅跳动。
    elapsed += Math.max(0, Math.min(50, now - lastFrame));
    lastFrame = now;
    const progress = Math.min(1, elapsed / 275);
    const eased = progress * progress * (3 - 2 * progress);
    window.scrollTo({ top: from + (to - from) * eased, behavior: 'instant' });
    if (progress < 1) frame = requestAnimationFrame(tick);
    else controller.abort();
  };
  frame = requestAnimationFrame(tick);
  return stop;
}

function ModelName({ name }: { name: string }) {
  // Ranking 目录将 gpt-chat-latest 归一为 chat-latest，不把通用的 chat 别名推广到本地模型目录。
  const { icon } = modelProvider(name, name === 'chat-latest' ? 'openai' : undefined);
  return <span className={styles.modelName} title={name}>
    {icon && <ProviderBrandIcon providerType={icon} size={16} />}<b>{name}</b>
  </span>;
}

function share(value: number | null, sum: number | null) {
  return value !== null && sum ? `${(value / sum * 100).toFixed(1)}%` : '—';
}

function TokenMix({ sum }: { sum: Totals }) {
  const { t } = useTranslation(undefined, { keyPrefix: 'ranking.insights' });
  if (!sum.total_tokens) return null;
  // 缓存读写已计入输入，推理已计入输出；上报总量可能还包含未归类的 Token。
  const pieces = [
    ['read', sum.cache_read_tokens, 1],
    ['input', sum.input_tokens - sum.cache_read_tokens - sum.cache_write_tokens, 0],
    ['write', sum.cache_write_tokens, 3],
    ['output', sum.output_tokens - sum.reasoning_tokens, 2],
    ['reasoning', sum.reasoning_tokens, 4],
    ['unclassified', sum.total_tokens - sum.input_tokens - sum.output_tokens, 6],
  ] as const;
  const parts = pieces.filter(([label, n]) => label !== 'unclassified' || n !== 0n)
    .map(([label, n, color]) => ({ label, color: seriesColor(color), value: Number(n) / Number(sum.total_tokens) * 100 }));
  if (parts.some(p => p.value < 0)) return null;
  return <div className={styles.mix}>
    <b>{t('tokenMix')}</b>
    <div aria-hidden="true">{parts.map(p => <i key={p.label} style={{ width: `${p.value}%`, background: p.color }} />)}</div>
    {parts.map(p => <span key={p.label}><i style={{ background: p.color }} />{t(p.label)} <b>{p.value > 0 && p.value < 0.1 ? '<0.1%' : `${p.value.toFixed(1)}%`}</b></span>)}
  </div>;
}

function Comparison({ row, metric }: { row: Series; metric: Metric }) {
  const { t } = useTranslation(undefined, { keyPrefix: 'ranking.insights' });
  // previous 没有上期费用；本期剔除 UTC 今天，避免拿进行中数据比较完整日。
  const previous = valueOf(row.previous, metric);
  const current = valueOf(row.complete, metric);
  if (previous === null || current === null || (additive(metric) && !previous)) return null;
  const delta = current - previous, absolute = Math.abs(delta);
  const text = additive(metric) ? `${(absolute / previous * 100).toFixed(1)}%`
    : metric === 'cache' || metric === 'success' ? `${absolute.toFixed(2)} ${t('points')}` : formatInsight(absolute, metric);
  return <span>{t('change')} {delta > 0 ? '↑' : delta < 0 ? '↓' : ''} {text}</span>;
}

// 高亮只需重绘图表，不随鼠标跨行重复生成全量模型微图。
const ModelList = memo(function ModelList({ rows, total, board, open }: {
  rows: Series[]; total: number | null; board: Board; open: (name: string, source: HTMLElement) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: 'ranking.insights' });
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const search = useRef<HTMLButtonElement>(null);
  const text = query?.trim().toLowerCase();
  const visible = rows.map((row, index) => ({ row, index })).filter(({ row }) => !text || row.model.toLowerCase().includes(text));
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query, board]);
  const close = () => { setQuery(null); requestAnimationFrame(() => search.current?.focus({ preventScroll: true })); };
  return <>
    <div className={`${styles.modelRow} ${styles.labels}`}>
      {query === null ? <button ref={search} type="button" aria-label={t('search')} onClick={() => setQuery('')}>{t('model')} <IconSearch size={13} /></button> :
        <div className={styles.search}>
          <IconSearch size={14} /><input autoFocus type="search" placeholder={t('search')} aria-label={t('search')} value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') close(); }} />
          <button type="button" aria-label={t('clear')} onClick={close}><IconX size={14} /></button>
        </div>}
      <span className={styles.sparkCell}>{t('trend')}</span><span>{t(board)}</span><span>{t(additive(board) ? 'share' : board === 'ttft' ? 'samples' : 'requests')}</span>
    </div>
    <div className={styles.modelScroll} ref={list} tabIndex={0} role="region" aria-label={t('models')}>
      {visible.map(({row, index}) => {
        const value = valueOf(row.sum, board), color = seriesColor(index);
        const count = row.sum?.[board === 'ttft' ? 'ttft_samples' : 'request_count'];
        return <button type="button" key={row.model} className={styles.modelRow} aria-label={t('detail', { model: row.model })}
          onClick={e => open(row.model, e.currentTarget)} data-series={row.model}>
          <span className={styles.identity}><i style={{ background: color }} /><ModelName name={row.model} /></span>
          <span className={styles.sparkCell}><Sparkline color={color} values={row.buckets.map(b => valueOf(b, board))} /></span>
          <b>{formatInsight(value, board)}</b>
          <span>{additive(board) ? share(value, total) : formatInsight(count == null ? null : Number(count), 'requests')}</span>
          <IconChevronRight size={13} />
        </button>;
      })}
      {!visible.length && <p className={styles.message}>{t('noMatch')}</p>}
    </div>
    <ListFooter list={list} count={visible.length} />
  </>;
});

export function RankingInsights({ board, day, week, panel, requestWeek }: Props) {
  const { t } = useTranslation(undefined, { keyPrefix: 'ranking.insights' });
  const { t: global } = useTranslation();
  const [listGrain, setListGrain] = useState<Granularity>('day');
  const [detail, setDetail] = useState<Detail>();
  const [highlight, setHighlight] = useState<string>();
  const returnPoint = useRef<{ node: HTMLElement; y: number; legendIndex: number; hasBars: boolean } | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const fadeOut = useRef<Animation | null>(null);
  const flight = useRef<ReturnType<typeof startModelFlight>>(undefined);
  const stopScroll = useRef<ReturnType<typeof movePage>>(undefined);
  const listData = (listGrain === 'day' ? day : week).data;
  const rows = useMemo(() => listData ? sortedModels(listData, board) : [], [listData, board]);
  const grain = detail?.granularity ?? listGrain;
  const resource = grain === 'day' ? day : week;
  const data = resource.data, metric = detail?.metric ?? board;
  const selected = data?.models.find(s => s.model === detail?.model);
  const index = rows.findIndex(s => s.model === detail?.model);
  const site = data && valueOf(data.total.sum, metric);
  const date = data && <span className={styles.date}>{dateRange(data.starts[0], data.today)}</span>;
  const live = t(grain === 'day' ? 'dayLive' : 'weekLive');

  // 页面滚动与淡出同时开始。等旧内容完全消失再换视图，避免两份文字重叠。
  const navigate = useCallback((subject: Detail, opening: boolean) => {
    const section = panel.current;
    if (!section || fadeOut.current) return;
    const next = opening ? subject : undefined;
    stopScroll.current?.();
    flight.current?.cancel();
    flight.current = undefined;
    const outgoing = section.querySelector<HTMLElement>(next ? `.${styles.listView}` : `.${styles.detail}`);
    if (!outgoing?.offsetWidth || scrollBehavior() === 'instant' || typeof outgoing.animate !== 'function') {
      setDetail(next);
      return;
    }
    // 图例、切换后的其他模型仍回到原触发点，但不把当前模型飞向错误的行。
    const point = returnPoint.current;
    if (point?.node.dataset.series === subject.model) {
      const withBars = subject.metric === 'usage' && subject.granularity === listGrain && (opening || point.hasBars);
      flight.current = startModelFlight(section, opening ? point.node : outgoing, subject.model, withBars);
      if (opening) point.hasBars = !!flight.current?.hasBars;
    }
    stopScroll.current = movePage(section, next ? undefined : returnPoint.current?.y);
    const fade = outgoing.animate([{ opacity: getComputedStyle(outgoing).opacity }, { opacity: 0 }],
      { duration: 150, easing: 'ease-in', fill: 'forwards' });
    fadeOut.current = fade;
    fade.onfinish = () => {
      if (fadeOut.current === fade) setDetail(next);
    };
  }, [panel, listGrain]);

  // 只在打开时继承榜种和列表粒度。详情指标不参与后台列表的排序或上一／下一模型的顺序。
  const open = useCallback((model: string, node: HTMLElement) => {
    if (fadeOut.current) return;
    const legendIndex = Array.from(panel.current?.querySelectorAll(`.${styles.legend} button`) ?? []).indexOf(node);
    returnPoint.current = { node, y: window.scrollY, legendIndex, hasBars: false };
    setHighlight(undefined);
    navigate({ board, model, granularity: listGrain, metric: board }, true);
  }, [board, listGrain, panel, navigate]);
  function changeGrain(next: Granularity) {
    if (next === 'week') requestWeek();
    if (detail) setDetail({ ...detail, granularity: next });
    else setListGrain(next);
  }
  const close = () => { if (detail) navigate(detail, false); };
  const viewing = !!detail;
  if (detail && detail.board !== board) setDetail(undefined);
  useLayoutEffect(() => () => {
    returnPoint.current = null;
    stopScroll.current?.();
    flight.current?.cancel();
    flight.current = undefined;
    fadeOut.current?.cancel();
    fadeOut.current = null;
  }, [board]);
  useLayoutEffect(() => {
    const section = panel.current;
    if (!section || !returnPoint.current) return;
    // 无淡出时等新视图完成布局再定位，避免在较短的手机详情页提前滚动。
    if (!fadeOut.current) stopScroll.current = movePage(section, viewing ? undefined : returnPoint.current.y);
    fadeOut.current?.cancel();
    fadeOut.current = null;
    // 仅本次进出使用静态图表；切换榜种、模型或粒度会挂载新图表，保留正常绘入。
    section.querySelector(`.${styles.chart}`)?.setAttribute('data-static', '');
    if (viewing) {
      flight.current?.land(section.querySelector<HTMLElement>(`.${styles.detailHead}`) ?? undefined);
      backButton.current?.focus({ preventScroll: true });
    } else {
      const { node, y, legendIndex } = returnPoint.current;
      flight.current?.land(node, y);
      returnPoint.current = null;
      const trigger = node.isConnected ? node : section.querySelectorAll<HTMLButtonElement>(`.${styles.legend} button`)[legendIndex];
      trigger?.focus({ preventScroll: true });
    }
  }, [viewing, panel]);
  const status = resource.error ? <div className={styles.message} role="status">
    {t(data ? 'stale' : 'unavailable')} <button type="button" onClick={() => void resource.refresh(true)}>{global('common.retry')}</button>
  </div> : !data && <div className={styles.message}><LoadingSpinner size={20} /></div>;
  const coverage = data && <>
    {data.since > data.starts[0] && <span>{t('since', { date: data.since })}</span>}
    {metric === 'cost' && data.models.some(s => s.sum?.cost === null) && <span>{t('unpriced')}</span>}
  </>;
  function step(direction: number) {
    if (detail && rows.length) setDetail({ ...detail, model: rows[(index + direction + rows.length) % rows.length].model });
  }
  return <section ref={panel} className={styles.panel} aria-label={t('title')} aria-busy={resource.loading}
    onKeyDown={e => {
      if (!detail) return;
      if (e.key === 'Escape') close();
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(e.target as Element).closest('[role=group]')) {
        e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1);
      }
    }}>
    <div className={styles.listView} hidden={viewing} onMouseLeave={() => setHighlight(undefined)}
      onMouseOver={e => setHighlight((e.target as Element).closest<HTMLElement>('[data-series]')?.dataset.series)}
      onFocus={e => setHighlight(e.target.closest<HTMLElement>('[data-series]')?.dataset.series)} onBlur={() => setHighlight(undefined)}>
      {!viewing && <>
        <div className={styles.head}>
          <div><h2>{t('title')}</h2><QuestionMarkHelp label={t('help')} description={t('description')}>{t('description')}</QuestionMarkHelp>{date}</div>
          <PillSwitcher variant="toolbar" ariaLabel={t('granularity')} value={grain} onChange={changeGrain}
            options={[{ value: 'day', label: t('day') }, { value: 'week', label: t('week') }]} />
        </div>
        {status}
        {data && <>
          <div className={styles.readout}><strong>{formatInsight(site ?? null, board)}</strong> {t(board)}
            <span>{t(grain === 'day' ? 'dayLabel' : 'weekLabel')} · <em>{live}</em></span>
          </div>
          <div className={styles.coverage}>{coverage}</div>
          {rows.length ? <InsightTrend key={`${board}/${grain}`} data={data} metric={board} rows={rows} highlight={highlight} onOpen={open} /> : <p className={styles.message}>{t('empty')}</p>}
        </>}
      </>}
      {listData && rows.length > 0 && <ModelList key={listGrain} board={board} rows={rows} total={valueOf(listData.total.sum, board)} open={open} />}
    </div>
    {detail && <div className={styles.detail}>
      <div className={styles.detailHead}>
        <button type="button" aria-label={t('back')} ref={backButton} onClick={close}><IconChevronLeft size={18} /></button>
        <div><ModelName name={detail.model} />{date}</div>
        <button type="button" aria-label={t('previous')} disabled={rows.length < 2} onClick={() => step(-1)}><IconChevronLeft size={16} /></button>
        <button type="button" aria-label={t('next')} disabled={rows.length < 2} onClick={() => step(1)}><IconChevronRight size={16} /></button>
      </div>
      <div className={styles.summary}>
        <DetailSwitcher options={detailMetrics} label="metrics" value={metric} onChange={value => setDetail({ ...detail, metric: value })} />
        <DetailSwitcher options={intervals} label="granularity" value={grain} onChange={changeGrain} />
        <span>{t(`metricName.${metric}`)} · {t(grain === 'day' ? 'dayLabel' : 'weekLabel')}</span>
        {selected && <>
          <strong>{formatInsight(valueOf(selected.sum, metric), metric)}</strong>
          <div className={styles.community}>{t(additive(metric) ? 'communityShare' : 'site')} <b>{additive(metric) ? share(valueOf(selected.sum, metric), site ?? null) : formatInsight(site ?? null, metric)}</b>
            <div>{t(grain === 'day' ? 'today' : 'thisWeek')} <b>{formatInsight(valueOf(selected.buckets[selected.buckets.length - 1], metric), metric)}</b></div></div>
        </>}
      </div>
      {status}
      {data && (!selected ? <p className={styles.message}>{t('empty')}</p> : <>
        <div className={styles.coverage}>{coverage}</div>
        <InsightTrend key={`${detail.model}/${metric}/${grain}`} data={data} metric={metric} rows={rows} focus={selected} />
        <div className={styles.note}>
          {additive(metric) ? <span>{live}</span> : <span><i className={styles.dash} /> {t('site')} · {live}</span>}
          {grain === 'day' && <Comparison row={selected} metric={metric} />}
        </div>
        {selected.sum && <TokenMix sum={selected.sum} />}
      </>)}
      <div className={styles.footer}><button type="button" onClick={close}><IconChevronLeft size={15} />{t('back')}</button>
        {index >= 0 && <span>{index + 1} / {rows.length}</span>}</div>
    </div>}
  </section>;
}
