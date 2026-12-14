import { IconArrowDownToLine, IconArrowUpFromLine, IconBrain, IconDatabaseArrowDown, IconDatabaseArrowUp } from '@/components/ui/icons';
import styles from './RequestEvents.module.scss';

type MetricProps = { label: string; value: string; fullValue: string };

// 明细和会话共用相同的复合单元格标记、方向与语义色。
export function RequestEventsTokenMetric({ direction, label, value, fullValue }: MetricProps & { direction: 'input' | 'output' }) {
  const Icon = direction === 'input' ? IconArrowUpFromLine : IconArrowDownToLine;
  return <span className={`${styles.requestEventsTokenMetric} ${direction === 'input' ? styles.requestEventsTokenMetricInput : styles.requestEventsTokenMetricOutput}`}
    role="img" aria-label={`${label}: ${fullValue}`} data-token-direction={direction} data-token-flow={direction === 'input' ? 'upload' : 'download'}>
    <span className={styles.requestEventsMetricIconSlot} aria-hidden="true"><Icon size={14} aria-hidden="true" /></span><span>{value}</span>
  </span>;
}

export function RequestEventsReasoningMetric({ label, value, fullValue }: MetricProps) {
  return <span className={`${styles.requestEventsTokenMetric} ${styles.requestEventsTokenMetricReasoning}`} role="img" aria-label={`${label}: ${fullValue}`} data-token-direction="reasoning">
    <span className={styles.requestEventsMetricIconSlot} aria-hidden="true"><IconBrain size={12} aria-hidden="true" /></span><span>{value}</span>
  </span>;
}

export function RequestEventsCacheMetric({ operation, label, value, fullValue }: MetricProps & { operation: 'read' | 'write' }) {
  const Icon = operation === 'read' ? IconDatabaseArrowUp : IconDatabaseArrowDown;
  return <span className={`${styles.requestEventsCacheMetric} ${operation === 'read' ? styles.requestEventsCacheMetricRead : styles.requestEventsCacheMetricWrite}`}
    role="img" aria-label={`${label}: ${fullValue}`} data-cache-operation={operation} data-cache-flow={operation === 'read' ? 'upload' : 'download'}>
    <span className={styles.requestEventsMetricIconSlot} aria-hidden="true"><Icon className={styles.requestEventsCacheIcon} size={14} aria-hidden="true" /></span><span>{value}</span>
  </span>;
}

export const formatRequestEventTimestamp = (timestamp: string): { time: string; date: string } => {
  const match = timestamp.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return { time: timestamp || '-', date: '' };
  return { time: `${match[4]}:${match[5]}:${match[6]}`, date: `${match[1]}/${match[2]}/${match[3]}` };
};
