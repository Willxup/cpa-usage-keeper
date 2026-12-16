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

type ParsedClock = { year: string; month: string; day: string; hour: string; minute: string; second: string };

const parseStorageClock = (timestamp: string | undefined): ParsedClock | null => {
  if (!timestamp) return null;
  const match = timestamp.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return null;
  return { year: match[1], month: match[2], day: match[3], hour: match[4], minute: match[5], second: match[6] };
};

export const formatSessionActivityRange = (
  firstActivity: string | undefined,
  lastActivity: string,
): { compact: string; full: string } => {
  const end = parseStorageClock(lastActivity);
  if (!end) {
    return { compact: lastActivity || '-', full: lastActivity || '-' };
  }
  const start = parseStorageClock(firstActivity) ?? end;
  const fullStart = `${start.year}/${start.month}/${start.day} ${start.hour}:${start.minute}:${start.second}`;
  const fullEnd = `${end.year}/${end.month}/${end.day} ${end.hour}:${end.minute}:${end.second}`;
  const full = fullStart === fullEnd ? fullEnd : `${fullStart} – ${fullEnd}`;

  const endHM = `${end.hour}:${end.minute}`;
  const startHM = `${start.hour}:${start.minute}`;
  const endMD = `${end.month}/${end.day}`;
  const startMD = `${start.month}/${start.day}`;

  if (start.year === end.year && startMD === endMD) {
    return {
      compact: startHM === endHM ? `${endMD} ${endHM}` : `${endMD} ${startHM} – ${endHM}`,
      full,
    };
  }
  if (start.year === end.year) {
    return {
      compact: `${startMD} ${startHM} – ${endMD} ${endHM}`,
      full,
    };
  }
  return {
    compact: `${start.year.slice(-2)}/${startMD} ${startHM} – ${end.year.slice(-2)}/${endMD} ${endHM}`,
    full,
  };
};
