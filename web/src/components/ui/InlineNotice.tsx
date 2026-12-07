import type { HTMLAttributes, ReactNode } from 'react';
import styles from './InlineNotice.module.scss';

export type InlineNoticeVariant = 'info' | 'warning' | 'danger' | 'success';

export interface InlineNoticeProps extends HTMLAttributes<HTMLDivElement> {
  variant?: InlineNoticeVariant;
  action?: ReactNode;
}

export function InlineNotice({
  variant = 'info',
  action,
  role,
  className,
  children,
  ...rest
}: InlineNoticeProps) {
  const resolvedRole = role ?? (variant === 'danger' ? 'alert' : 'status');
  const classes = [styles.notice, styles[variant], className].filter(Boolean).join(' ');

  return (
    <div {...rest} role={resolvedRole} data-variant={variant} className={classes}>
      <div className={styles.content}>{children}</div>
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
