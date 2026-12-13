import type { HTMLAttributes, ReactNode } from 'react';
import { IconInbox } from './icons';
import styles from './EmptyState.module.scss';

export type EmptyStateVariant = 'card' | 'plain';

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  variant?: EmptyStateVariant;
  compact?: boolean;
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  variant = 'card',
  compact = false,
  className,
  ...rest
}: EmptyStateProps) {
  const isCard = variant === 'card';
  const resolvedIcon = icon === undefined ? (isCard ? <IconInbox size={20} /> : null) : icon;

  const rootClasses = [
    isCard ? 'empty-state' : '',
    styles.root,
    isCard ? styles.card : styles.plain,
    compact ? styles.compact : '',
    action ? styles.withAction : '',
    description ? styles.hasDescription : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div {...rest} data-variant={variant} className={rootClasses}>
      <div className={[isCard ? 'empty-content' : '', styles.content].filter(Boolean).join(' ')}>
        {resolvedIcon ? (
          <div className={[isCard ? 'empty-icon' : '', styles.icon].filter(Boolean).join(' ')} aria-hidden="true">
            {resolvedIcon}
          </div>
        ) : null}
        <div className={styles.textGroup}>
          <div className={[isCard ? 'empty-title' : '', styles.title].filter(Boolean).join(' ')}>{title}</div>
          {description ? (
            <div className={[isCard ? 'empty-desc' : '', styles.desc].filter(Boolean).join(' ')}>{description}</div>
          ) : null}
        </div>
      </div>
      {action ? (
        <div className={[isCard ? 'empty-action' : '', styles.action].filter(Boolean).join(' ')}>{action}</div>
      ) : null}
    </div>
  );
}
