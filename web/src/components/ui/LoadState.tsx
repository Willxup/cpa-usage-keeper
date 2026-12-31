import { useTranslation } from 'react-i18next';
import { IconCircleAlert } from './icons';
import { LoadingSpinner } from './LoadingSpinner';
import styles from './LoadState.module.scss';

export interface LoadStateProps {
  failure?: string | false;
  loadingLabel?: string;
  className?: string;
  compact?: boolean;
}

// 只在内容暂时无法展示时使用。已知失败优先于重试中的等待，错误由工具栏统一播报。
export function LoadState({ failure, loadingLabel, className, compact }: LoadStateProps) {
  const { t } = useTranslation();
  return (
    <div
      className={[styles.root, !compact && styles.block, className].filter(Boolean).join(' ')}
      data-load-failure={failure ? '' : undefined}
      data-load-pending={failure ? undefined : ''}
    >
      <div className={styles.row} role={failure ? undefined : 'status'}>
        {failure
          ? <IconCircleAlert className={styles.errorIcon} size={18} />
          : <LoadingSpinner className={styles.spinner} size={16} decorative />}
        <strong>{failure || (loadingLabel ?? t('common.loading'))}</strong>
      </div>
    </div>
  );
}
