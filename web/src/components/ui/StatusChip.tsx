import { useId, useRef } from 'react';
import { IconCircleAlert, IconInfo, IconTriangleAlert } from './icons';
import { PortalTooltip, usePortalTooltip, useTooltipDismiss } from './PortalTooltip';
import styles from './StatusChip.module.scss';

export type StatusChipTone = 'info' | 'warning' | 'error';

export interface StatusChipProps {
  tone: StatusChipTone;
  label: string;
  // 完整原因；悬停、聚焦或点按标签时显示。
  detail?: string;
  className?: string;
}

const TONE_ICONS = { info: IconInfo, warning: IconTriangleAlert, error: IconCircleAlert };

// 已有内容仍可用时的轻量状态，例如刷新失败后继续显示旧数据。
export function StatusChip({ tone, label, detail, className }: StatusChipProps) {
  const tooltipId = useId();
  const detailRef = useRef<HTMLButtonElement>(null);
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = usePortalTooltip();
  useTooltipDismiss({ open: tooltip !== null, dismiss, outsidePointer: { anchorRef: detailRef, capture: true } });
  const Icon = TONE_ICONS[tone];
  const content = <><Icon size={14} className={styles.icon} /><span>{label}</span></>;

  return (
    <span className={[styles.chip, className].filter(Boolean).join(' ')} role="status" data-tone={tone}>
      {detail ? (
        <button
          ref={detailRef}
          type="button"
          className={styles.detail}
          aria-describedby={tooltip ? tooltipId : undefined}
          onMouseEnter={(event) => showOnMouseEnter([detail], event.currentTarget)}
          onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
          onFocus={(event) => showOnFocus([detail], event.currentTarget)}
          onBlur={(event) => hideOnBlur(event.currentTarget)}
          // iOS 点按按钮不会聚焦，需要由点击打开。
          onClick={(event) => showOnFocus([detail], event.currentTarget)}
        >
          {content}
        </button>
      ) : content}
      <PortalTooltip tooltip={tooltip} id={tooltipId} />
    </span>
  );
}
