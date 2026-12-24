// 排行榜上报客户端的纯图标标记；客户端名称、别名与图标登记在品牌注册表（图片来源与许可见 assets/icons/README.md）。
import { useTranslation } from 'react-i18next';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { resolveRankingClientBrand, type Brand } from '@/lib/brands';
import styles from './RankingSection.module.scss';

export interface RankingTooltipController {
  readonly tooltipId: string;
  readonly activeKey: string | null;
  showOnMouseEnter: (targetKey: string, lines: string[], anchor: HTMLElement) => void;
  hideOnMouseLeave: (anchor: HTMLElement) => void;
  showOnFocus: (targetKey: string, lines: string[], anchor: HTMLElement) => void;
  hideOnBlur: (anchor: HTMLElement) => void;
  dismiss: () => void;
}

// 按服务端数组顺序解析白名单客户端并按实体去重，未知值与非法元素静默忽略。
export function resolveRankingClients(clients?: readonly unknown[] | null): Brand[] {
  if (!Array.isArray(clients) || clients.length === 0) return [];
  const resolved = new Map<string, Brand>();
  for (const raw of clients) {
    const client = typeof raw === 'string' ? resolveRankingClientBrand(raw) : undefined;
    if (client && !resolved.has(client.id)) resolved.set(client.id, client);
  }
  return [...resolved.values()];
}

export interface RankingClientBadgesProps {
  clients?: readonly unknown[] | null;
  resolvedClients?: readonly Brand[];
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
              <ProviderBrandIcon brand={client} size={12} />
            </span>
          </span>
        );
      })}
    </span>
  );
}
