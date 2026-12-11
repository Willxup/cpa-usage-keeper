// 排行榜上报客户端纯图标标记与白名单映射。
// 图标来源与许可：
// - EasyCLIProxyAPI（@/assets/ecpa-mark.webp）：源自 router-for-me/EasyCLIProxyAPI 应用图标（MIT License, Copyright (c) 2026 Router-For.ME）
// - Oh-My-CPA 内联 SVG：源自 WizisCool/oh-my-cpa 的 web/public/favicon.svg（MIT License, Copyright (c) 2026 JUNZE）
import { useTranslation } from 'react-i18next';
import ecpaMarkUrl from '@/assets/ecpa-mark.webp';
import styles from './RankingSection.module.scss';

export type RankingClientId = 'keeper' | 'easy-cliproxyapi' | 'oh-my-cpa';

export interface RankingClientMeta {
  readonly id: RankingClientId;
  readonly name: string;
}

export interface RankingTooltipController {
  readonly tooltipId: string;
  readonly activeKey: string | null;
  showOnMouseEnter: (targetKey: string, lines: string[], anchor: HTMLElement) => void;
  hideOnMouseLeave: (anchor: HTMLElement) => void;
  showOnFocus: (targetKey: string, lines: string[], anchor: HTMLElement) => void;
  hideOnBlur: (anchor: HTMLElement) => void;
  dismiss: () => void;
}

const CLIENT_CATALOG: Readonly<Record<RankingClientId, RankingClientMeta>> = {
  keeper: { id: 'keeper', name: 'Keeper' },
  'easy-cliproxyapi': { id: 'easy-cliproxyapi', name: 'EasyCLIProxyAPI' },
  'oh-my-cpa': { id: 'oh-my-cpa', name: 'Oh-My-CPA' },
};

const CLIENT_ALIAS_MAP = new Map<string, RankingClientId>([
  ['keeper', 'keeper'],
  ['cpa-usage-keeper', 'keeper'],
  ['easy-cliproxyapi', 'easy-cliproxyapi'],
  ['ecpa', 'easy-cliproxyapi'],
  ['oh-my-cpa', 'oh-my-cpa'],
]);

// 按服务端数组顺序解析白名单客户端并按实体去重，未知值与非法元素静默忽略。
export function resolveRankingClients(clients?: readonly unknown[] | null): RankingClientMeta[] {
  if (!Array.isArray(clients) || clients.length === 0) return [];
  const seen = new Set<RankingClientId>();
  const resolved: RankingClientMeta[] = [];
  for (const raw of clients) {
    if (typeof raw !== 'string') continue;
    const canonicalId = CLIENT_ALIAS_MAP.get(raw.trim().toLowerCase());
    if (!canonicalId || seen.has(canonicalId)) continue;
    seen.add(canonicalId);
    resolved.push(CLIENT_CATALOG[canonicalId]);
  }
  return resolved;
}

function RankingClientMarkIcon({ id }: { id: RankingClientId }) {
  if (id === 'keeper') {
    return (
      <svg
        className={styles.clientMarkSvg}
        viewBox="13.5 -3.2 168 168"
        width={12}
        height={12}
        aria-hidden="true"
        focusable="false"
      >
        <g transform="translate(12 20)">
          <rect x="12" y="52" width="52" height="60" rx="10" fill="#2563eb" fillOpacity=".9" transform="rotate(-38 38 82)" />
          <rect x="29" y="27" width="48" height="64" rx="10" fill="#06b6d4" fillOpacity=".82" transform="rotate(-13 53 59)" />
          <rect x="61" y="8" width="50" height="68" rx="10" fill="#10b981" fillOpacity=".78" transform="rotate(24 86 42)" />
          <rect x="96" y="26" width="48" height="64" rx="10" fill="#fbbf24" fillOpacity=".82" transform="rotate(41 120 58)" />
          <rect x="116" y="51" width="47" height="61" rx="10" fill="#fb5a5a" fillOpacity=".82" transform="rotate(15 139.5 81.5)" />
          <rect x="94" y="70" width="58" height="40" rx="10" fill="#db2777" fillOpacity=".82" transform="rotate(2 123 90)" />
        </g>
      </svg>
    );
  }

  if (id === 'easy-cliproxyapi') {
    return (
      <img
        className={styles.clientMarkRaster}
        src={ecpaMarkUrl}
        width={11}
        height={11}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
    );
  }

  return (
    <svg
      className={styles.clientMarkSvg}
      viewBox="2 2 60 60"
      width={12}
      height={12}
      aria-hidden="true"
      focusable="false"
    >
      <path
        className={styles.clientMarkOmcInk}
        d="M 13 2 H 51 A 11 11 0 0 1 62 13 V 30 H 47 V 19 A 2 2 0 0 0 45 17 H 19 A 2 2 0 0 0 17 19 V 45 A 2 2 0 0 0 19 47 H 26 V 62 H 13 A 11 11 0 0 1 2 51 V 13 A 11 11 0 0 1 13 2 Z"
      />
      <path
        className={styles.clientMarkOmcAccent}
        d="M 47 36 H 62 V 51 A 11 11 0 0 1 51 62 H 32 V 47 H 45 A 2 2 0 0 0 47 45 Z"
      />
    </svg>
  );
}

export interface RankingClientBadgesProps {
  clients?: readonly unknown[] | null;
  resolvedClients?: readonly RankingClientMeta[];
  tooltip?: RankingTooltipController;
  scopeKey?: string;
  className?: string;
}

export function RankingClientBadges({
  clients,
  resolvedClients,
  tooltip,
  scopeKey = 'clients',
  className,
}: RankingClientBadgesProps) {
  const { t } = useTranslation();
  const resolved = resolvedClients ?? resolveRankingClients(clients);
  if (resolved.length === 0) return null;

  return (
    <span
      role="list"
      aria-label={t('ranking.reporting_clients')}
      data-ranking-clients=""
      className={className ? `${styles.clientBadges} ${className}` : styles.clientBadges}
    >
      {resolved.map((client) => {
        const tip = t('ranking.reported_via_client', { client: client.name });
        const targetKey = `${scopeKey}:${client.id}`;
        const isTipOpen = tooltip?.activeKey === targetKey;

        return (
          <span key={client.id} role="listitem" className={styles.clientMarkItem}>
            <span
              role="img"
              data-ranking-client={client.id}
              tabIndex={0}
              aria-label={client.name}
              aria-describedby={isTipOpen ? tooltip.tooltipId : undefined}
              className={styles.clientMark}
              onMouseEnter={(e) => tooltip?.showOnMouseEnter(targetKey, [tip], e.currentTarget)}
              onMouseLeave={(e) => tooltip?.hideOnMouseLeave(e.currentTarget)}
              onFocus={(e) => tooltip?.showOnFocus(targetKey, [tip], e.currentTarget)}
              onBlur={(e) => tooltip?.hideOnBlur(e.currentTarget)}
              onPointerDown={(e) => {
                if (e.pointerType === 'touch') e.preventDefault();
              }}
              // 轻点在抬起时切换提示；从图标起手滑动会被浏览器 pointercancel，不会触发 pointerup。
              onPointerUp={(e) => {
                if (e.pointerType !== 'touch' || !tooltip) return;
                if (isTipOpen) {
                  tooltip.dismiss();
                } else {
                  tooltip.showOnMouseEnter(targetKey, [tip], e.currentTarget);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') tooltip?.dismiss();
              }}
            >
              <RankingClientMarkIcon id={client.id} />
            </span>
          </span>
        );
      })}
    </span>
  );
}
