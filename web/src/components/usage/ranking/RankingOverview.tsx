import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronDown, IconChevronUp } from '@/components/ui/icons';
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment';
import { boards, type Board } from './rankingApi';
import { BoardLensIcon, RankingBoardLensBar } from './RankingBoardControls';
import { formatInsight, sumBuckets, valueOf, type Insights } from './insights';
import { Sparkline } from './InsightTrend';
import styles from './RankingInsights.module.scss';

export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

export function ListFooter({ list, count, ranks = false, children }: {
  list: RefObject<HTMLElement | null>; count: number; ranks?: boolean; children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  useScrollBoundaryContainment(list, count > 0);
  const [range, setRange] = useState('');
  const [scrolled, setScrolled] = useState(false);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node || !count) return;
    const sync = () => {
      const height = node.firstElementChild?.getBoundingClientRect().height;
      if (!height) return;
      const start = 1 + Math.floor((node.scrollTop + .5) / height);
      const end = Math.min(count, Math.ceil((node.scrollTop + node.clientHeight - .5) / height));
      setRange(`${start}–${end}`);
      setScrolled(node.scrollTop >= 1);
    };
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(node);
    // 保留原生滚动条的拖动能力和占位，只在滚动过程中临时显色。
    let idle: number;
    const onScroll = () => {
      sync();
      node.dataset.scrolling = 'true';
      window.clearTimeout(idle);
      idle = window.setTimeout(() => { delete node.dataset.scrolling; }, 800);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer?.disconnect();
      node.removeEventListener('scroll', onScroll);
      window.clearTimeout(idle);
      delete node.dataset.scrolling;
    };
  }, [list, count]);
  return <div className={styles.footer}>
    {children}
    {scrolled && !!count && <button type="button" onClick={() => {
      list.current?.focus({ preventScroll: true });
      list.current?.scrollTo({ top: 0, behavior: scrollBehavior() });
      list.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    }}><IconChevronUp size={14} />{t('ranking.insights.top')}</button>}
    {count > 0 && range && <span>{t(ranks ? 'ranking.insights.rankRange' : 'ranking.insights.modelRange', { count, range })}</span>}
  </div>;
}

export function RankingOverview({ data, loading, board, onChange, leader, insights }: {
  data?: Insights; loading: boolean; board: Board; onChange: (next: Board) => void;
  leader: RefObject<HTMLElement | null>; insights: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const cards = useRef<HTMLDivElement>(null);
  const [showBar, setShowBar] = useState(false);
  const [atRanks, setAtRanks] = useState(false);
  useEffect(() => {
    const node = cards.current, ranking = leader.current;
    if (!node || !ranking || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setShowBar(entry.boundingClientRect.bottom <= 0));
    const target = new IntersectionObserver(([entry]) => setAtRanks(entry.isIntersecting), { rootMargin: '0px 0px -50% 0px' });
    observer.observe(node); target.observe(ranking);
    return () => { observer.disconnect(); target.disconnect(); };
  }, [leader]);
  useLayoutEffect(() => {
    const strip = cards.current;
    const selected = strip?.querySelector<HTMLElement>('button[aria-pressed=true]');
    if (strip && selected && strip.scrollWidth > strip.clientWidth) {
      strip.scrollTo({ left: selected.offsetLeft - (strip.clientWidth - selected.offsetWidth) / 2, behavior: scrollBehavior() });
    }
  }, [board]);
  const total = data?.total;
  const points = total && Array.from({ length: 10 }, (_, i) => sumBuckets(total.buckets.slice(i * 3, i * 3 + 3)));
  return <>
    <div className={styles.cards} ref={cards} role="group" aria-label={t('ranking.board')} aria-busy={loading}>
      {boards.map(key => <button type="button" key={key} data-metric={key} aria-pressed={key === board}
        onClick={() => onChange(key)}>
        <span><i><BoardLensIcon board={key} /></i>{t(`ranking.board_${key}`)}</span>
        {total && points && <>
          <strong>{formatInsight(valueOf(total.sum, key), key)}{key === 'usage' && <small>Token</small>}</strong>
          <small>{t('ranking.today')} <b>{formatInsight(valueOf(total.buckets[total.buckets.length - 1], key), key)}</b></small>
          <Sparkline values={points.map(p => valueOf(p, key))} color="var(--accent)" />
        </>}
      </button>)}
    </div>
    {showBar && <div className={styles.shortcuts}>
      <RankingBoardLensBar board={board} boardOptions={boards.map(value => ({ value, label: t(`ranking.insights.short.${value}`) }))}
        onBoardChange={onChange} boardAriaLabel={t('ranking.board')} />
      <button type="button" onClick={() => (atRanks ? insights : leader).current?.scrollIntoView({ behavior: scrollBehavior() })}>
        {atRanks ? <>{t('ranking.insights.title')}<IconChevronUp size={12} /></> : <>{t('ranking.insights.jump')}<IconChevronDown size={12} /></>}
      </button>
    </div>}
  </>;
}
