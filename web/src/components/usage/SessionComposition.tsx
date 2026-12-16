import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { MenuScrollArea } from '@/components/ui/MenuScrollArea';
import { modelProvider } from '@/components/usage/models/modelCatalogUtils';
import { useAnchorPosition } from '@/hooks/useAnchorPosition';
import type { UsageSessionModel, UsageSessionSource } from '@/lib/types';
import { formatCompactTokenValue } from '@/utils/usage';
import { getUsageModelDisplay } from '@/utils/usage/modelDisplay';
import styles from './SessionComposition.module.scss';

type Props = { totalTokens: number } & (
  { kind: 'source'; items: UsageSessionSource[] } |
  { kind: 'model'; items: UsageSessionModel[] }
);

export function SessionComposition(props: Props) {
  const { t } = useTranslation();
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const label = t(props.kind === 'source' ? 'usage_stats.request_events_source' : 'usage_stats.request_sessions_models');
  const title = t('usage_stats.request_sessions_composition_title', { label, count: props.items.length });
  const close = useCallback((restore = false) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus({ preventScroll: true });
  }, []);
  const updatePosition = useCallback((rect: DOMRect) => {
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const left = (viewport?.offsetLeft ?? 0) + 8;
    const top = (viewport?.offsetTop ?? 0) + 8;
    const panelWidth = Math.min(300, width - 16);
    const below = top + height - 16 - rect.bottom - 8;
    const above = rect.top - top - 8;
    const down = below >= 200 || below >= above;
    setPosition({
      position: 'absolute',
      left: window.scrollX + Math.max(left, Math.min(rect.left, left + width - 16 - panelWidth)),
      top: window.scrollY + (down ? rect.bottom + 6 : rect.top - 6),
      width: panelWidth,
      maxHeight: Math.max(0, Math.min(340, down ? below : above)),
      transform: down ? undefined : 'translateY(-100%)',
    });
  }, []);
  useAnchorPosition(open, triggerRef, updatePosition);
  const positioned = open && position !== null;
  useEffect(() => {
    if (!positioned) return;
    // 成分列表是只读内容，焦点放在滚动区，键盘可直接用方向键、PageDown 或 End 浏览。
    panelRef.current?.querySelector<HTMLElement>('[data-menu-scroll-viewport]')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) close();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
      // 浮层在 body 末尾，Tab 会移出页面；先关闭并回到触发按钮，默认 Tab 顺序从触发按钮继续。
      else if (event.key === 'Tab' && panelRef.current?.contains(document.activeElement)) close(true);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keydown); };
  }, [close, positioned]);

  const itemTitle = (item: UsageSessionSource | UsageSessionModel) => ('source' in item ? item.source || '-' : item.model || '-');
  const identity = (item: UsageSessionSource | UsageSessionModel, inPopover = false) => {
    if ('source' in item) {
      return (
        <>
          <ProviderBrandIcon providerType={item.source_type} size={22} className={styles.brandIcon} />
          <span className={`${inPopover ? styles.popoverName : styles.name} ${styles.sourcePrimary}`}>{item.source || '-'}</span>
        </>
      );
    }
    const display = getUsageModelDisplay(item.model, '', item.model_alias);
    const icon = modelProvider(item.model).icon;
    return (
      <>
        {icon ? <ProviderBrandIcon providerType={icon} size={20} className={styles.brandIcon} /> : null}
        <span className={styles.modelName}>
          <span className={`${inPopover ? styles.popoverName : styles.name} ${styles.modelPrimary}`}>{display.model}</span>
          {display.modelAlias && <small className={styles.modelAlias}>{display.modelAlias}</small>}
        </span>
      </>
    );
  };
  const top = props.items[0];
  if (!top) return <span>-</span>;
  const primary = <span className={styles.identity} title={itemTitle(top)}>{identity(top)}</span>;
  if (props.items.length === 1) return primary;

  return <>
    <button ref={triggerRef} type="button" className={styles.trigger} title={itemTitle(top)} aria-label={title} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((value) => !value)}>
      {primary}<span className={styles.more}>+{props.items.length - 1}</span>
    </button>
    {open && position && createPortal(
      <div ref={panelRef} id={id} role="dialog" aria-modal="false" aria-label={title} tabIndex={-1}
        className={styles.panel} style={position} data-session-composition={props.kind}
        onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== triggerRef.current) close(); }}>
        <MenuScrollArea focusable>
          <ul className={styles.list}>
            {props.items.map((item) => {
              const ratio = props.totalTokens > 0 ? Math.min(100, Math.max(0, (item.total_tokens / props.totalTokens) * 100)) : null;
              return (
                <li key={'id' in item ? item.id : item.model} className={styles.item}>
                  <div className={styles.itemTop}>
                    <span className={styles.popoverIdentity}>{identity(item, true)}</span>
                    <span className={styles.tokenCount} title={item.total_tokens.toLocaleString()}>{formatCompactTokenValue(item.total_tokens)}</span>
                  </div>
                  <div className={styles.itemSub}>
                    {ratio !== null && (
                      <span className={styles.barTrack} aria-hidden="true">
                        <span className={styles.barFill} style={{ width: `${Math.max(ratio, ratio > 0 ? 3 : 0)}%` }} />
                      </span>
                    )}
                    <span className={styles.shareMeta}>{ratio === null ? '-' : `${ratio.toFixed(2)}%`} · {t('usage_stats.request_sessions_records_count', { count: item.record_count })}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </MenuScrollArea>
      </div>, document.body,
    )}
  </>;
}
