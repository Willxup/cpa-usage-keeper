import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRankingCount, formatRankingDuration } from './formatRankingMetrics';
import { RankingAvatar } from './RankingAvatar';
import { RankingClientBadges, resolveRankingClients, type RankingTooltipController } from './RankingClientBadges';
import type { Board, Entry } from './rankingApi';
import type { CatalogResource } from './useRankingResource';
import styles from './RankingSection.module.scss';

export type TtftZone = 'fast' | 'moderate' | 'slow';

export interface TtftScale {
  t0: number;
  t1: number;
  t2: number;
  t3: number;
  labels: readonly [string, string, string, string];
}

const NICE_MS_TICKS = [
  5, 10, 20, 50, 100, 150, 200, 250, 300, 400, 500, 600, 800,
  1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10000,
  15000, 20000, 30000, 60000,
] as const;

function nextNiceTickAfter(val: number): number {
  for (const tick of NICE_MS_TICKS) {
    if (tick > val) return tick;
  }
  const step = val < 300000 ? 30000 : 60000;
  return (Math.floor(val / step) + 1) * step;
}

function smallestNiceTickAtLeast(val: number): number {
  for (const tick of NICE_MS_TICKS) {
    if (tick >= val) return tick;
  }
  const step = val <= 300000 ? 30000 : 60000;
  return Math.ceil(val / step) * step;
}

function largestNiceTickAtMost(limit: number): number {
  if (limit >= 60000) {
    const step = limit <= 300000 ? 30000 : 60000;
    return Math.floor(limit / step) * step;
  }
  for (let i = NICE_MS_TICKS.length - 1; i >= 0; i--) {
    const tick = NICE_MS_TICKS[i]!;
    if (tick <= limit) return tick;
  }
  return 0;
}

function closestNiceTickGreaterThan(target: number, lowerBound: number): number {
  const candidates = NICE_MS_TICKS.filter((tick) => tick > lowerBound);
  if (!candidates.length || target > 60000) {
    return Math.max(nextNiceTickAfter(lowerBound), smallestNiceTickAtLeast(target));
  }
  let best = candidates[0]!;
  let bestDist = Math.abs(best - target);
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i]!;
    const dist = Math.abs(candidate - target);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

function quantile(sorted: ReadonlyArray<number>, q: number): number {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function formatTtftTick(ms: number, isCap = false): string {
  const suffix = isCap ? '+' : '';
  if (ms <= 0) return `0ms${suffix}`;
  if (ms < 1000) return `${Math.round(ms)}ms${suffix}`;
  if (ms < 60000) return `${Number((ms / 1000).toFixed(1))}s${suffix}`;
  return `${Number((ms / 60000).toFixed(1))}m${suffix}`;
}

// 根据当前榜单实际延迟分布动态生成三段整洁刻度（t0 < t1 < t2 < t3），兼顾亚秒级快榜与多秒级慢榜。
export function buildTtftScale(entries: ReadonlyArray<Entry>): TtftScale {
  const values = entries
    .map((e) => Number(e.metric))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (!values.length) {
    return { t0: 0, t1: 300, t2: 1000, t3: 2000, labels: ['0ms', '300ms', '1s', '2s+'] };
  }

  const minMs = values[0]!;
  const maxMs = values[values.length - 1]!;
  const t0 = minMs < 250 || minMs < maxMs * 0.2
    ? 0
    : largestNiceTickAtMost(minMs * 0.85);

  const p35 = quantile(values, 0.35);
  const p70 = quantile(values, 0.70);
  const span = Math.max(maxMs - t0, 50);
  const rawT1 = Math.max(minMs * 1.05, 0.5 * (p35 + (t0 + span * 0.33)));
  const t1 = Math.max(
    closestNiceTickGreaterThan(rawT1, t0),
    minMs > 0 ? smallestNiceTickAtLeast(minMs) : nextNiceTickAfter(t0),
  );

  const rawT2 = Math.max(t1 * 1.35, 0.5 * (p70 + (t0 + span * 0.67)));
  const t2 = closestNiceTickGreaterThan(rawT2, t1);

  const rawT3 = Math.max(maxMs * 1.15, t2 * 1.4, nextNiceTickAfter(t2));
  const t3 = smallestNiceTickAtLeast(rawT3);

  return {
    t0,
    t1,
    t2,
    t3,
    labels: [
      formatTtftTick(t0),
      formatTtftTick(t1),
      formatTtftTick(t2),
      formatTtftTick(t3, true),
    ],
  };
}

const DEFAULT_TTFT_SCALE: TtftScale = {
  t0: 0,
  t1: 300,
  t2: 1000,
  t3: 2000,
  labels: ['0ms', '300ms', '1s', '2s+'],
};

// 将首字响应延迟按动态刻度分段映射至 [0%, 100%] 时间轴（左快右慢），避开 33.33% 与 66.67% 缝隙。
export function computeTtftRuler(
  metric: string,
  scale: TtftScale = DEFAULT_TTFT_SCALE,
): { zone: TtftZone; posPct: number } {
  const raw = Number(metric);
  const ms = Number.isFinite(raw) && raw >= 0 ? raw : scale.t0;
  if (ms <= scale.t1) {
    const ratio = Math.min(1, Math.max(0, (ms - scale.t0) / Math.max(1e-6, scale.t1 - scale.t0)));
    return { zone: 'fast', posPct: 3 + ratio * 28.5 };
  }
  if (ms <= scale.t2) {
    const ratio = Math.min(1, Math.max(0, (ms - scale.t1) / Math.max(1e-6, scale.t2 - scale.t1)));
    return { zone: 'moderate', posPct: 35 + ratio * 29.5 };
  }
  const logRatio = Math.min(
    1,
    Math.max(0, Math.log1p(ms - scale.t2) / Math.log1p(Math.max(50, scale.t3 - scale.t2))),
  );
  return { zone: 'slow', posPct: 68.5 + logRatio * 28.5 };
}

export function RankingTtftRuler({
  metric,
  scale,
  compact = false,
}: {
  metric: string;
  scale?: TtftScale;
  compact?: boolean;
}) {
  const { zone, posPct } = computeTtftRuler(metric, scale);
  return (
    <div
      className={`${styles.ttftRuler} ${compact ? styles.ttftRulerCompact : ''}`.trim()}
      data-ranking-ttft-ruler=""
      data-zone={zone}
      style={{ '--ttft-pos': `${posPct.toFixed(2)}%` } as CSSProperties}
      aria-hidden="true"
    >
      <span className={`${styles.ttftSeg} ${styles.ttftSegFast}`} />
      <span className={`${styles.ttftSeg} ${styles.ttftSegModerate}`} />
      <span className={`${styles.ttftSeg} ${styles.ttftSegSlow}`} />
      <span className={styles.ttftPin} />
    </div>
  );
}

export interface RankingPodiumStageProps {
  board: Board;
  entries: ReadonlyArray<Entry>;
  ratios: ReadonlyArray<number>;
  ttftScale?: TtftScale;
  catalog: CatalogResource;
  highlightClientId?: string;
  tooltip?: RankingTooltipController;
  formatPrimaryText: (value: string) => string;
}

function PodiumEmblem({ rank }: { rank: number }) {
  if (rank === 1) {
    return (
      <svg className={styles.podiumEmblemIcon} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.2 12.2h11.6M2.8 10.2 1.9 4.8l3.5 2.4L8 3.1l2.6 4.1 3.5-2.4-.9 5.4H2.8Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (rank === 2) {
    return (
      <svg className={styles.podiumEmblemIcon} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 2.1 12.8 5v6L8 13.9 3.2 11V5L8 2.1Z"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="8" r="2" fill="currentColor" fillOpacity="0.34" stroke="currentColor" strokeWidth="1.15" />
      </svg>
    );
  }
  return (
    <svg className={styles.podiumEmblemIcon} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.2 9.7 5.8l3.9.5-2.8 2.7.7 3.9L8 11l-3.5 1.9.7-3.9L2.4 6.3l3.9-.5L8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function RankingPodiumStage({
  board,
  entries,
  ratios,
  ttftScale,
  catalog,
  highlightClientId,
  tooltip,
  formatPrimaryText,
}: RankingPodiumStageProps) {
  const { t } = useTranslation();
  const podium = entries.slice(0, 3);
  const activeTtftScale = ttftScale ?? (board === 'ttft' ? buildTtftScale(entries) : DEFAULT_TTFT_SCALE);
  const bestTtftMs = board === 'ttft' ? Number(podium[0]?.metric) : Number.NaN;

  return (
    <section
      className={styles.podiumStage}
      aria-label={`${t('ranking.rank')} 1-${podium.length}`}
    >
      <div className={styles.podiumGrid} data-count={podium.length}>
        {podium.map((entry, idx) => {
          const slot = idx + 1;
          const actualRank = Number.isInteger(entry.rank) && entry.rank > 0 ? entry.rank : slot;
          const medalRank = Math.min(actualRank, 3);
          const isCenterSlot = slot === 1;
          const local = entry.client_id === highlightClientId;
          const resolvedClients = resolveRankingClients(entry.reporting_clients);
          const showMetaRow = resolvedClients.length > 0 || local;
          const ratio = ratios[idx] ?? 0;
          const rawText = formatPrimaryText(entry.metric);
          const sizeClass = rawText.length >= 12
            ? styles.podiumValueCompact
            : rawText.length >= 9
              ? styles.podiumValueMedium
              : '';
          const slotClass = slot === 1
            ? styles.podiumCard1
            : slot === 2
              ? styles.podiumCard2
              : styles.podiumCard3;
          const toneClass = medalRank === 1
            ? styles.podiumTone1
            : medalRank === 2
              ? styles.podiumTone2
              : styles.podiumTone3;
          const avatarSize = isCenterSlot ? 54 : 48;
          // 居中主位率先入场，左右次位按阶梯延迟升起；动画采用 backwards 以释放完成后的 hover transform。
          const stageOrder = slot - 1;
          const details = board === 'overall' ? entry.details : undefined;
          const currentMs = board === 'ttft' ? Number(entry.metric) : Number.NaN;
          const isFastestTtft = board === 'ttft' && (
            actualRank === 1
            || !Number.isFinite(bestTtftMs)
            || !Number.isFinite(currentMs)
            || currentMs <= bestTtftMs
          );
          const ttftDeltaMs = board === 'ttft' && !isFastestTtft ? Math.max(0, currentMs - bestTtftMs) : 0;

          return (
            <article
              key={entry.client_id}
              className={`${styles.podiumCard} ${slotClass} ${toneClass}`.trim()}
              style={{
                '--podium-step': stageOrder,
                ...(board !== 'ttft' && { '--podium-ratio': ratio.toFixed(4) }),
              } as CSSProperties}
              data-ranking-podium-slot={slot}
              data-ranking-podium-rank={actualRank}
            >
              <header className={styles.podiumHeader}>
                <div className={styles.podiumIdentitySide}>
                  <div className={styles.podiumAvatarStage}>
                    <div className={styles.podiumAvatarOrbit}>
                      <div className={styles.podiumAvatarInner}>
                        <RankingAvatar url={entry.avatar_url} path={catalog.pathFor(entry.avatar_id)} defaultPath={catalog.defaultPath} size={avatarSize} />
                      </div>
                    </div>
                  </div>

                  <div className={styles.podiumTitleStack}>
                    <strong className={styles.podiumName} title={entry.display_name}>
                      {entry.display_name}
                    </strong>
                    {showMetaRow && (
                      <div className={styles.podiumMetaRow} data-ranking-podium-meta="">
                        <RankingClientBadges
                          resolvedClients={resolvedClients}
                          tooltip={tooltip}
                          scopeKey={`podium:${entry.client_id}`}
                        />
                        {local && (
                          <span className={styles.instanceBadge}>
                            <span className={styles.liveDot} aria-hidden="true" />
                            {t('ranking.this_instance')}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <span className={styles.podiumCrest}>
                  <span className={styles.podiumEmblemBox} aria-hidden="true">
                    <PodiumEmblem rank={medalRank} />
                  </span>
                  <span className={styles.podiumRankLabel}>
                    <span className={styles.podiumRankPrefix}>NO.</span>
                    <strong className={styles.podiumRankNum}>{actualRank}</strong>
                  </span>
                </span>
              </header>

              <div className={styles.podiumHeroZone}>
                <div className={styles.podiumHeroRow}>
                  <span className={`${styles.podiumValue} ${sizeClass}`.trim()}>
                    {rawText}
                  </span>
                  {board === 'ttft' && (
                    isFastestTtft ? (
                      <span className={styles.ttftDeltaFastest} data-ranking-ttft-delta="fastest">
                        {t('ranking.ttft_fastest')}
                      </span>
                    ) : (
                      <span className={styles.ttftDeltaDiff} data-ranking-ttft-delta="diff">
                        +{formatRankingDuration(String(ttftDeltaMs))}
                      </span>
                    )
                  )}
                </div>

                {board === 'ttft' ? (
                  <div className={styles.ttftPodiumRulerWrap}>
                    <RankingTtftRuler metric={entry.metric} scale={activeTtftScale} />
                    <div className={styles.ttftScaleTicks} data-ranking-ttft-ticks="" aria-hidden="true">
                      <span>{activeTtftScale.labels[0]}</span>
                      <span>{activeTtftScale.labels[1]}</span>
                      <span>{activeTtftScale.labels[2]}</span>
                      <span>{activeTtftScale.labels[3]}</span>
                    </div>
                  </div>
                ) : (
                  <div className={styles.podiumGaugeTrack} data-ranking-podium-gauge="" aria-hidden="true">
                    <span className={styles.podiumGaugeFill} />
                  </div>
                )}
              </div>

              {details && (
                <div className={styles.telemetryStrip} data-ranking-podium-telemetry="">
                  <div className={styles.telemetryPill} title={t('ranking.total_tokens')}>
                    <span className={styles.telemetryHead}>
                      <span className={`${styles.telemetryDot} ${styles.dotViolet}`} aria-hidden="true" />
                      <span className={styles.telemetryLabel}>{t('ranking.total_tokens')}</span>
                    </span>
                    <strong className={styles.telemetryVal}>{formatRankingCount(details.total_tokens)}</strong>
                  </div>
                  <div className={styles.telemetryPill} title={t('ranking.success_rate')}>
                    <span className={styles.telemetryHead}>
                      <span className={`${styles.telemetryDot} ${styles.dotEmerald}`} aria-hidden="true" />
                      <span className={styles.telemetryLabel}>{t('ranking.success_rate')}</span>
                    </span>
                    <strong className={styles.telemetryVal}>
                      {details.success_rate == null ? '—' : `${details.success_rate}%`}
                    </strong>
                  </div>
                  <div className={styles.telemetryPill} title={t('ranking.metric_ttft')}>
                    <span className={styles.telemetryHead}>
                      <span className={`${styles.telemetryDot} ${styles.dotCyan}`} aria-hidden="true" />
                      <span className={styles.telemetryLabel}>{t('ranking.metric_ttft')}</span>
                    </span>
                    <strong className={styles.telemetryVal}>{formatRankingDuration(details.ttft_mean_ms)}</strong>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
